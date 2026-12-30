import { all, get, insert, run } from './db.js';
import { getBatch, move } from './inventory.js';
import { getPurchase, refreshStatus } from './purchases.js';
import { getSale } from './sales.js';
import { AppError, dayRange, int, microToCents, nowIso, qty, taipeiDate, timestamp } from './util.js';

function getReturn(db, id) {
  const r = get(db, 'SELECT * FROM return_order WHERE return_id = ?', id);
  if (!r) throw new AppError('找不到這筆退貨', 404);
  if (r.voided_at) throw new AppError('這筆退貨已取消');
  return r;
}

/**
 * Cost to reverse for n more restocked units. Cumulative rounding makes a fully
 * restocked line reverse exactly the cost that was charged on the sale.
 */
function reversal(db, saleItemId, n) {
  const i = get(db, 'SELECT * FROM sale_item WHERE sale_item_id = ?', saleItemId);
  const done = get(db, `SELECT COALESCE(SUM(quantity), 0) AS q, COALESCE(SUM(cost_reversed_cents), 0) AS c FROM return_order
    WHERE sale_item_id = ? AND restock_confirmed = 1 AND voided_at IS NULL`, saleItemId);
  return Math.round((i.cost_cents * (done.q + n)) / i.quantity) - done.c;
}

export function createSalesReturn(db, body) {
  const sale = getSale(db, int(body.sale_id, '銷售單', { min: 1 }));
  if (sale.voided_at) throw new AppError('這張銷售單已作廢');
  const item = sale.items.find((i) => i.sale_item_id === body.sale_item_id);
  if (!item) throw new AppError('請選擇要退的商品');
  const n = qty(body.quantity, '退貨數量');
  const left = item.quantity - item.returned_quantity;
  if (n > left) throw new AppError(`最多只能退 ${left} 件`);
  if (typeof body.restock_confirmed !== 'boolean') throw new AppError('請選擇貨品是否放回庫存');
  const at = timestamp(body.operated_at, '退貨時間');
  if (taipeiDate(at) < taipeiDate(sale.sale_time)) throw new AppError('退貨時間不可早於銷售日期');
  const amount = int(body.amount_cents, '退款金額');
  const restock = body.restock_confirmed;
  const reversed = restock ? reversal(db, item.sale_item_id, n) : 0;
  const id = insert(db, 'return_order', {
    return_type: 'sales_return', ref_id: sale.sale_id, sale_item_id: item.sale_item_id, product_id: item.product_id, batch_id: item.batch_id,
    quantity: n, amount_cents: amount, unit_cost_micro: item.unit_cost_micro, restock_confirmed: restock ? 1 : 0,
    restocked_at: restock ? at : null, cost_reversed_cents: reversed, operated_at: at, created_at: nowIso(),
  });
  if (restock) move(db, item.batch_id, n, 'sales_return', { refType: 'sales_return', refId: id, at });
  return getReturn(db, id);
}

/** Goods came back later: stock and cost are reversed now, not on the return date. */
export function confirmRestock(db, id) {
  const r = getReturn(db, id);
  if (r.return_type !== 'sales_return' || r.restock_confirmed) throw new AppError('這筆退貨不需要放回庫存');
  const at = nowIso();
  const reversed = reversal(db, r.sale_item_id, r.quantity);
  run(db, 'UPDATE return_order SET restock_confirmed = 1, restocked_at = ?, cost_reversed_cents = ? WHERE return_id = ?', at, reversed, id);
  move(db, r.batch_id, r.quantity, 'sales_return', { refType: 'sales_return', refId: id, at });
  return getReturn(db, id);
}

export function createPurchaseReturn(db, body) {
  const p = getPurchase(db, int(body.purchase_id, '進貨單', { min: 1 }));
  const b = getBatch(db, int(body.batch_id, '批次', { min: 1 }));
  const batches = p.items.flatMap((i) => i.batches);
  if (!batches.some((x) => x.batch_id === b.batch_id)) throw new AppError('這個批次不屬於這張進貨單');
  const n = qty(body.quantity, '退貨數量');
  const { returnable } = batches.find((x) => x.batch_id === (b.origin_batch_id ?? b.batch_id));
  if (n > returnable) throw new AppError(`最多只能退 ${returnable} 件`);
  const at = timestamp(body.operated_at, '退貨時間');
  if (taipeiDate(at) < p.order_date) throw new AppError('退貨時間不可早於訂單日期');
  const amount = int(body.amount_cents, '供應商退款');
  const id = insert(db, 'return_order', {
    return_type: 'purchase_return', ref_id: p.purchase_id, product_id: b.product_id, batch_id: b.batch_id, quantity: n,
    amount_cents: amount, unit_cost_micro: b.unit_cost_micro, gain_loss_cents: amount - microToCents(n * b.unit_cost_micro),
    operated_at: at, created_at: nowIso(),
  });
  move(db, b.batch_id, -n, 'purchase_return', { refType: 'purchase_return', refId: id, at });
  refreshStatus(db, p.purchase_id);
  return getReturn(db, id);
}

export function voidReturn(db, id) {
  const r = getReturn(db, id);
  const opts = { refType: r.return_type, refId: id, reason: `取消退貨 #${id}` };
  if (r.return_type === 'purchase_return') move(db, r.batch_id, r.quantity, 'adjustment', opts);
  else if (r.restock_confirmed) move(db, r.batch_id, -r.quantity, 'adjustment', opts);
  run(db, 'UPDATE return_order SET voided_at = ? WHERE return_id = ?', nowIso(), id);
  if (r.return_type === 'purchase_return') refreshStatus(db, r.ref_id);
  return { ok: true };
}

export function listReturns(db, { from, to, return_type, limit = -1, offset = 0 } = {}) {
  const [a, b] = dayRange(from, to);
  return all(db, `SELECT r.*, p.name, p.spec, b.batch_no FROM return_order r JOIN product p USING (product_id) JOIN stock_batch b USING (batch_id)
    WHERE r.operated_at >= ? AND r.operated_at < ? AND (? = '' OR r.return_type = ?) ORDER BY r.operated_at DESC, r.return_id DESC LIMIT ? OFFSET ?`,
  a, b, return_type ?? '', return_type ?? '', limit, offset);
}
