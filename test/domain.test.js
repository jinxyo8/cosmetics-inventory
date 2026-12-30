import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, test } from 'node:test';
import { snapshot } from '../src/backup.js';
import { createProduct, deleteProduct, updateProduct } from '../src/catalog.js';
import { all, get, openDb, tx } from '../src/db.js';
import { adjust, inventoryTotals, listInventory, productStock, transfer } from '../src/inventory.js';
import { createPurchase, deletePurchase, getPurchase, receive, updatePurchase } from '../src/purchases.js';
import { createRepayment, listPayables, owedByPayer, voidRepayment } from '../src/repayments.js';
import { report, summary } from '../src/reports.js';
import { confirmRestock, createPurchaseReturn, createSalesReturn, voidReturn } from '../src/returns.js';
import { createSale, getSale, listSales, planSale, voidSale } from '../src/sales.js';
import { apportion, dayRange, taipeiDate } from '../src/util.js';

let db; let a; let b;
beforeEach(() => {
  db = openDb(':memory:');
  a = createProduct(db, { name: '精華', spec: '50ml', estimate_price_cents: 20000, low_stock_threshold: 3 }).product_id;
  b = createProduct(db, { name: '口紅', spec: '21', estimate_price_cents: 10000 }).product_id;
});
const buy = (lines, extra = {}) => createPurchase(db, { order_date: '2026-01-05', platform: '淘寶', account: 'A', payer: 'P', lines, ...extra });
const line = (product_id, quantity, line_total_cents, extra) => ({ product_id, quantity, line_total_cents, ...extra });
const sell = (lines, extra = {}) => createSale(db, { pay_method: 'wechat', report_flag: false, lines, ...extra });
const item = (product_id, quantity, unit_price_cents, extra) => ({ product_id, quantity, unit_price_cents, ...extra });
const edit = (p, change = {}, lineChange = () => ({})) => updatePurchase(db, p.purchase_id, {
  ...p, lines: p.items.map((i) => ({ item_id: i.item_id, product_id: i.product_id, quantity: i.quantity, line_total_cents: i.line_total_cents, freight_cents: i.allocated_freight_cents, ...lineChange(i) })), ...change });

function invariants() {
  for (const r of all(db, 'SELECT b.batch_id, b.quantity, (SELECT COALESCE(SUM(quantity),0) FROM stock_log l WHERE l.batch_id = b.batch_id) AS logged FROM stock_batch b')) {
    assert.equal(r.quantity, r.logged, `batch ${r.batch_id} matches its log`);
  }
  const s = summary(db);
  for (const v of ['product', 'order', 'date']) {
    const rows = report(db, v);
    for (const k of ['units', 'revenue_cents', 'cost_cents', 'profit_cents']) assert.equal(rows.reduce((x, r) => x + r[k], 0), s[k], `${v} ${k}`);
  }
  for (const o of all(db, 'SELECT o.freight_cents f, SUM(i.allocated_freight_cents) s FROM purchase_order o JOIN purchase_item i USING (purchase_id) GROUP BY purchase_id')) assert.equal(o.f, o.s);
}

test('apportion always sums exactly and is never negative', () => {
  assert.deepEqual(apportion(100, [1, 1, 1]), [34, 33, 33]);
  assert.deepEqual(apportion(3, [1, 1, 1, 1, 1]), [3, 0, 0, 0, 0]);
  assert.deepEqual(apportion(4, [1, 1, 1, 1, 1], { caps: [1, 1, 1, 1, 1] }), [1, 1, 1, 1, 0]);
  assert.deepEqual(apportion(10, [0, 0], { fallback: [3, 1] }), [8, 2]);
});

test('freight is allocated pro-rata into unit cost', () => {
  const p = buy([line(a, 10, 100000), line(b, 10, 50000)], { freight_cents: 1500 });
  assert.equal(p.total_cents, 151500);
  assert.deepEqual(p.items.map((i) => i.allocated_freight_cents), [1000, 500]);
  assert.deepEqual(p.items.map((i) => i.unit_cost_micro), [1010000, 505000]);
  assert.equal(p.items[0].est_profit_cents, 200000 - 101000);
  const q = buy([line(a, 1, 1000, { freight_cents: 7 }), line(b, 1, 1000, { freight_cents: 3 })], { freight_mode: 'line' });
  assert.deepEqual(q.items.map((i) => i.allocated_freight_cents), [7, 3]);
  assert.equal(q.freight_cents, 10);
  invariants();
});

test('FIFO spans batches; value uses remaining quantity; profit is snapshotted', () => {
  buy([line(a, 2, 20000)], { order_date: '2026-01-10' });
  buy([line(a, 5, 40000)], { order_date: '2026-01-02' });
  const s = sell([item(a, 6, 20000)], { freight_cents: 800, discount_cents: 1000 });
  assert.deepEqual(s.items.map((i) => [i.quantity, i.unit_cost_micro]), [[5, 800000], [1, 1000000]]);
  assert.equal(s.total_revenue_cents, 119000);
  assert.equal(s.total_cost_cents, 50000 + 800);
  assert.equal(s.gross_profit_cents, 68200);
  const t = inventoryTotals(db);
  assert.deepEqual([t.normal, t.value_cents, t.est_profit_cents, t.low_stock_count], [1, 10000, 10000, 1]);
  updateProduct(db, a, { name: '改名', spec: '', estimate_price_cents: 1 });
  assert.equal(getSale(db, s.sale_id).gross_profit_cents, 68200);
  invariants();
});

test('manual batch is reserved before FIFO lines; oversell is blocked atomically', () => {
  buy([line(a, 2, 20000)], { order_date: '2026-01-02' });
  buy([line(a, 2, 30000)], { order_date: '2026-01-03' });
  const [first] = productStock(db, a);
  const plan = planSale(db, { lines: [item(a, 2, 100), item(a, 2, 100, { batch_id: first.batch_id })] });
  assert.deepEqual(plan.rows.map((r) => r.unit_cost_micro), [1500000, 1000000]);
  assert.throws(() => tx(db, () => sell([item(a, 5, 100)])), /庫存不足/);
  assert.throws(() => sell([item(a, 3, 100, { batch_id: first.batch_id })]), /只剩 2/);
  assert.equal(inventoryTotals(db).normal, 4);
  assert.equal(all(db, 'SELECT * FROM sale_order').length, 0);
  assert.throws(() => sell([item(a, 1, 100)], { discount_cents: 101 }), /折扣/);
});

test('cost can be edited before a sale and is locked after', () => {
  let p = buy([line(a, 10, 100000), line(b, 10, 100000)], { freight_cents: 1000 });
  p = edit(p, { freight_cents: 3000 }, (i) => (i.product_id === a ? { line_total_cents: 200000 } : {}));
  assert.deepEqual(p.items.map((i) => i.unit_cost_micro), [2020000, 1010000]);
  assert.equal(inventoryTotals(db).value_cents, 303000);
  const s = sell([item(a, 1, 30000)]);
  p = getPurchase(db, p.purchase_id);
  assert.throws(() => edit(p, { freight_cents: 0 }), /成本已鎖定/);
  assert.throws(() => edit(p, {}, (i) => (i.product_id === a ? { line_total_cents: 1 } : {})), /成本已鎖定/);
  p = edit(p, { platform: '線下' }, (i) => (i.product_id === a ? { quantity: 12 } : { line_total_cents: 50000 }));
  assert.deepEqual(p.items.map((i) => i.unit_cost_micro), [2020000, 510000]);
  assert.equal(productStock(db, a)[0].quantity, 11);
  assert.equal(getSale(db, s.sale_id).total_cost_cents, 20200);
  assert.throws(() => tx(db, () => edit(p, {}, (i) => (i.product_id === a ? { quantity: 0 } : {}))));
  p = edit(p, {}, (i) => (i.product_id === a ? { quantity: 1 } : {}));
  assert.equal(productStock(db, a)[0].quantity, 0);
  assert.throws(() => deletePurchase(db, p.purchase_id), /不能刪除/);
  invariants();
});

test('partial inbound creates one batch per arrival and drives status', () => {
  let p = buy([line(a, 10, 100000, { received_quantity: 4 })]);
  assert.equal(p.status, 'inbound_pending');
  assert.throws(() => receive(db, p.purchase_id, { lines: [{ item_id: p.items[0].item_id, quantity: 7 }] }), /超過/);
  assert.throws(() => tx(db, () => edit(p, {}, () => ({ quantity: 3 }))), /已到貨 4/);
  p = receive(db, p.purchase_id, { lines: [{ item_id: p.items[0].item_id, quantity: 6 }] });
  assert.equal(p.status, 'completed');
  assert.deepEqual(p.items[0].batches.map((x) => [x.quantity, x.unit_cost_micro]), [[4, 1000000], [6, 1000000]]);
  assert.notEqual(p.items[0].batches[0].batch_no, p.items[0].batches[1].batch_no);
  invariants();
});

test('transfers split a batch, leave value, and damage needs a reason to undo', () => {
  buy([line(a, 10, 100000)]);
  const id = productStock(db, a)[0].batch_id;
  transfer(db, { batch_id: id, to_category: 'gift', quantity: 2 });
  transfer(db, { batch_id: id, to_category: 'gift', quantity: 1 });
  const { batch_id: bad } = transfer(db, { batch_id: id, to_category: 'damaged', quantity: 1 });
  let r = listInventory(db)[1];
  assert.deepEqual([r.normal, r.gift, r.damaged, r.value_cents], [6, 3, 1, 60000]);
  assert.throws(() => sell([item(a, 7, 1)]), /庫存不足/);
  assert.throws(() => transfer(db, { batch_id: bad, to_category: 'normal', quantity: 1 }), /原因/);
  transfer(db, { batch_id: bad, to_category: 'normal', quantity: 1, reason: '點錯' });
  adjust(db, { batch_id: id, delta: -2, reason: '盤點少了' });
  assert.throws(() => adjust(db, { batch_id: id, delta: 1 }), /原因/);
  assert.throws(() => tx(db, () => adjust(db, { batch_id: id, delta: -6, reason: 'x' })), /不足/);
  r = listInventory(db)[1];
  assert.deepEqual([r.normal, r.damaged], [5, 0]);
  invariants();
});

test('sales returns: revenue and cost reversal follow the PRD', () => {
  buy([line(a, 3, 10000)]);
  const s = sell([item(a, 3, 20000)], { freight_cents: 500 });
  const ret = (quantity, amount_cents, restock_confirmed) => createSalesReturn(db, { sale_id: s.sale_id, sale_item_id: s.items[0].sale_item_id, quantity, amount_cents, restock_confirmed });
  const r1 = ret(1, 20000, false);
  let t = summary(db);
  assert.deepEqual([t.units, t.revenue_cents, t.cost_cents], [2, 40000, 10500]);
  assert.equal(inventoryTotals(db).normal, 0);
  ret(1, 15000, true);
  t = summary(db);
  assert.deepEqual([t.units, t.revenue_cents, t.cost_cents], [1, 25000, 10500 - 3333]);
  confirmRestock(db, r1.return_id);
  ret(1, 20000, true);
  t = summary(db);
  assert.deepEqual([t.units, t.revenue_cents, t.cost_cents], [0, 5000, 500], 'full restock reverses the exact cost');
  assert.throws(() => ret(1, 1, true), /最多只能退 0/);
  assert.throws(() => voidSale(db, s.sale_id), /先取消退貨/);
  invariants();
});

test('returns count in their own period; margin is blank without revenue', () => {
  buy([line(a, 5, 50000)]);
  const s = sell([item(a, 1, 20000)], { sale_time: '2026-02-28T23:30:00+08:00' });
  createSalesReturn(db, { sale_id: s.sale_id, sale_item_id: s.items[0].sale_item_id, quantity: 1, amount_cents: 20000, restock_confirmed: true, operated_at: '2026-03-01T00:30:00+08:00' });
  const feb = summary(db, { from: '2026-02-01', to: '2026-02-28' });
  const mar = summary(db, { from: '2026-03-01', to: '2026-03-31' });
  assert.deepEqual([feb.revenue_cents, feb.profit_cents, feb.margin], [20000, 10000, 0.5]);
  assert.deepEqual([mar.revenue_cents, mar.cost_cents, mar.margin], [-20000, -10000, null]);
  assert.deepEqual(report(db, 'date').map((r) => r.day), ['2026-03-01', '2026-02-28']);
  assert.deepEqual(dayRange('2026-02-28', '2026-02-28'), ['2026-02-27T16:00:00.000Z', '2026-02-28T16:00:00.000Z']);
  invariants();
});

test('purchase returns show gain/loss apart from gross profit', () => {
  const p = buy([line(a, 4, 40000)]);
  const id = p.items[0].batches[0].batch_id;
  const back = (quantity, amount_cents, batch_id = id) => createPurchaseReturn(db, { purchase_id: p.purchase_id, batch_id, quantity, amount_cents });
  const r = back(1, 9000);
  assert.equal(r.gain_loss_cents, -1000);
  let t = summary(db);
  assert.deepEqual([t.purchase_return_gain_cents, t.profit_cents, t.inventory.value_cents], [-1000, 0, 30000]);
  const { batch_id: bad } = transfer(db, { batch_id: id, to_category: 'damaged', quantity: 1 });
  assert.throws(() => back(4, 1), /最多只能退 3/);
  assert.throws(() => tx(db, () => back(3, 1)), /庫存不足/);
  back(1, 10000, bad);
  back(2, 20000);
  assert.equal(getPurchase(db, p.purchase_id).status, 'returned');
  voidReturn(db, r.return_id);
  assert.equal(getPurchase(db, p.purchase_id).status, 'completed');
  t = summary(db);
  assert.deepEqual([t.purchase_return_gain_cents, t.inventory.normal], [0, 1]);
  invariants();
});

test('voiding a sale restores stock and unlocks cost; products with history stay', () => {
  const p = buy([line(a, 2, 20000)]);
  const s = sell([item(a, 2, 20000)]);
  voidSale(db, s.sale_id);
  assert.deepEqual([summary(db).revenue_cents, inventoryTotals(db).normal], [0, 2]);
  assert.throws(() => voidSale(db, s.sale_id), /已作廢/);
  assert.equal(edit(p, {}, () => ({ line_total_cents: 30000 })).items[0].unit_cost_micro, 1500000);
  assert.throws(() => deleteProduct(db, a), /不能刪除/);
  deleteProduct(db, b);
  assert.throws(() => createProduct(db, { name: '精華', spec: '50ml', estimate_price_cents: 1 }), /相同/);
  invariants();
});

test('random activity keeps every ledger consistent', () => {
  let seed = 7;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
  const attempt = (fn) => { try { tx(db, fn); return 1; } catch (e) { if (!e.status) throw e; return 0; } };
  let ok = 0;
  for (let i = 0; i < 600; i++) {
    const p = rnd(2) ? a : b;
    const k = rnd(7);
    const batch = get(db, 'SELECT batch_id FROM stock_batch ORDER BY random() LIMIT 1')?.batch_id ?? 1;
    if (k === 0) ok += attempt(() => buy([line(a, 1 + rnd(9), rnd(99999)), line(b, 1 + rnd(9), rnd(99999))], { freight_cents: rnd(2000) }));
    else if (k < 3) ok += attempt(() => sell([item(p, 1 + rnd(4), rnd(30000)), item(a, 1 + rnd(3), rnd(30000))], { freight_cents: rnd(999), discount_cents: rnd(3000) }));
    else if (k === 3) ok += attempt(() => transfer(db, { batch_id: batch, to_category: ['normal', 'gift', 'damaged'][rnd(3)], quantity: 1 + rnd(3), reason: 'r' }));
    else if (k === 4) {
      const s = get(db, 'SELECT sale_item_id, sale_id FROM sale_item ORDER BY random() LIMIT 1');
      if (s) ok += attempt(() => createSalesReturn(db, { ...s, quantity: 1 + rnd(2), amount_cents: rnd(9999), restock_confirmed: !!rnd(2) }));
    } else if (k === 5) {
      const o = get(db, 'SELECT i.purchase_id FROM stock_batch b JOIN purchase_item i ON i.item_id = b.purchase_item_id WHERE batch_id = ?', batch);
      if (o) ok += attempt(() => createPurchaseReturn(db, { purchase_id: o.purchase_id, batch_id: batch, quantity: 1 + rnd(2), amount_cents: rnd(9999) }));
    } else {
      const o = get(db, 'SELECT purchase_id FROM purchase_order ORDER BY random() LIMIT 1');
      if (o) ok += attempt(() => edit(getPurchase(db, o.purchase_id), {}, (x) => ({ quantity: Math.max(1, x.quantity + rnd(3) - 1) })));
    }
  }
  assert.ok(ok > 200, `${ok} operations succeeded`);
  assert.equal(get(db, `SELECT COUNT(*) AS n FROM sale_order s WHERE total_cost_cents <> (SELECT SUM(cost_cents + allocated_freight_cents) FROM sale_item i WHERE i.sale_id = s.sale_id)`).n, 0);
  invariants();
});

test('a backup restores to an identical database', () => {
  buy([line(a, 3, 10000)]);
  sell([item(a, 1, 20000)]);
  const file = snapshot(db, join(mkdtempSync(join(tmpdir(), 'goods-')), 'copy.db'));
  const copy = openDb(file);
  assert.deepEqual(summary(copy), summary(db));
  assert.deepEqual(all(copy, 'SELECT * FROM stock_log'), all(db, 'SELECT * FROM stock_log'));
  assert.equal(taipeiDate().length, 10);
});

test('repayments follow who paid for the batch and what was sold', () => {
  buy([line(a, 2, 20000)], { payer: '阿明' });
  buy([line(a, 5, 60000)], { payer: '小美', order_date: '2026-01-06', freight_cents: 500 });
  const s = sell([item(a, 3, 20000), item(a, 1, 19000)], { freight_cents: 900 });
  assert.deepEqual(owedByPayer(db).map((r) => [r.payer, r.owed_cents]), [['小美', 24000], ['阿明', 20000]], 'purchase freight is left out');
  assert.equal(s.total_cost_cents, 20000 + 24200 + 900, 'but stays in the cost of the sale');
  edit(getPurchase(db, 2), {}, () => ({ quantity: 7 }));
  assert.equal(owedByPayer(db)[0].owed_cents, 24000, 'a later quantity edit does not change what is owed');
  const owed = listPayables(db, { payer: '小美' });
  const profit = summary(db).profit_cents;
  const pay = (rows, total_cents, payer = '小美') => createRepayment(db, { payer, sale_item_ids: rows.map((r) => r.sale_item_id), total_cents });
  assert.throws(() => pay(owed, 1), /有變動/);
  assert.throws(() => pay(owed, 24000, '阿明'), /有變動/);
  const r = pay(owed, 24000);
  assert.equal(r.amount_cents, 24000);
  assert.throws(() => pay(owed, 24000), /有變動/, 'cannot repay twice');
  assert.deepEqual(owedByPayer(db).map((x) => x.payer), ['阿明']);
  assert.equal(summary(db).profit_cents, profit, 'profit is untouched');
  assert.throws(() => voidSale(db, s.sale_id), /貨款已經還了/);
  createSalesReturn(db, { sale_id: s.sale_id, sale_item_id: owed[0].sale_item_id, quantity: 1, amount_cents: 0, restock_confirmed: false });
  assert.equal(owedByPayer(db).length, 1, 'goods that never came back are still owed');
  createSalesReturn(db, { sale_id: s.sale_id, sale_item_id: owed[1].sale_item_id, quantity: 1, amount_cents: 0, restock_confirmed: true });
  assert.equal(owedByPayer(db).find((x) => x.payer === '小美').owed_cents, -12000, 'restocked after repayment: overpaid');
  voidRepayment(db, r.repayment_id);
  assert.equal(owedByPayer(db).find((x) => x.payer === '小美').owed_cents, 12000);
  const [sale] = listSales(db);
  assert.equal(sale.items.length, 3);
  assert.equal(sale.items.reduce((x, i) => x + i.quantity, 0), 4);
  invariants();
});

test('a database from the first version is upgraded in place', () => {
  buy([line(a, 2, 20000)], { payer: '阿明' });
  sell([item(a, 1, 20000)]);
  const file = join(mkdtempSync(join(tmpdir(), 'goods-')), 'old.db');
  db.exec('DROP VIEW payable; DROP TABLE repayment_item; DROP TABLE repayment; DROP INDEX return_sale_item; PRAGMA user_version = 1');
  snapshot(db, file);
  const up = openDb(file);
  assert.equal(owedByPayer(up)[0].owed_cents, 10000);
  assert.equal(owedByPayer(openDb(file)).length, 1, 'opening again changes nothing');
});
