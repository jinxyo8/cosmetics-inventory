import { all, get, insert, run } from './db.js';
import { getProduct } from './catalog.js';
import { move } from './inventory.js';
import { AppError, apportion, cents, date, dateToIso, int, list, MAX_QTY, microToCents, nowIso, oneOf, qty, taipeiDate, text, unitCostMicro } from './util.js';

function header(body) {
  return {
    order_date: date(body.order_date ?? taipeiDate(), '訂單日期'),
    platform: text(body.platform, '平台'),
    account: text(body.account, '購買帳號'),
    payer: text(body.payer, '付款人'),
    freight_mode: oneOf(body.freight_mode ?? 'order', ['order', 'line'], '運費方式'),
  };
}

function parseLines(db, body) {
  return list(body.lines, '商品').map((l) => {
    const product = getProduct(db, int(l.product_id, '商品', { min: 1 }));
    const quantity = qty(l.quantity);
    return {
      item_id: int(l.item_id, '項目', { min: 1, optional: true }),
      product_id: product.product_id,
      quantity,
      line_total_cents: int(l.line_total_cents, '商品總價'),
      freight_cents: cents(l.freight_cents, '運費'),
      received: int(l.received_quantity ?? quantity, '到貨數量', { max: MAX_QTY }),
    };
  });
}

/** Sets freight and unit cost on every line that is not cost-locked. */
function price(lines, mode, freight) {
  const open = lines.filter((l) => !l.locked);
  if (mode === 'line') {
    for (const l of open) l.allocated = l.freight_cents;
  } else {
    const rest = freight - lines.filter((l) => l.locked).reduce((a, l) => a + l.allocated, 0);
    if (rest > 0 && !open.length) throw new AppError('運費無法分攤：其他商品的成本已鎖定');
    const shares = apportion(rest, open.map((l) => l.line_total_cents), { fallback: open.map((l) => l.quantity) });
    open.forEach((l, i) => { l.allocated = shares[i]; });
  }
  for (const l of open) l.unit_cost_micro = unitCostMicro(l.line_total_cents + l.allocated, l.quantity);
}

export const isLocked = (db, itemId) => !!get(db, `
  SELECT 1 FROM sale_item i JOIN sale_order s USING (sale_id) JOIN stock_batch b USING (batch_id)
   WHERE b.purchase_item_id = ? AND s.voided_at IS NULL LIMIT 1`, itemId);
const isTouched = (db, itemId) => !!get(db, `
  SELECT 1 FROM stock_log l JOIN stock_batch b USING (batch_id)
   WHERE b.purchase_item_id = ? AND l.change_type <> 'purchase' LIMIT 1`, itemId);
const receivedOf = (db, itemId) => get(db, 'SELECT COALESCE(SUM(received_quantity), 0) AS n FROM stock_batch WHERE purchase_item_id = ?', itemId).n;

function addItem(db, purchaseId, l) {
  const { n } = get(db, 'SELECT COUNT(*) AS n FROM purchase_item WHERE purchase_id = ?', purchaseId);
  // Item ids never repeat, so labels stay unique even after lines are removed.
  const id = insert(db, 'purchase_item', {
    purchase_id: purchaseId, product_id: l.product_id, quantity: l.quantity, line_total_cents: l.line_total_cents,
    allocated_freight_cents: l.allocated, unit_cost_micro: l.unit_cost_micro, batch_no: `tmp-${n}`,
  });
  run(db, `UPDATE purchase_item SET batch_no = 'B' || printf('%04d', item_id) WHERE item_id = ?`, id);
  return id;
}

function inbound(db, itemId, n, at) {
  const item = get(db, 'SELECT * FROM purchase_item WHERE item_id = ?', itemId);
  const { k } = get(db, 'SELECT COUNT(*) AS k FROM stock_batch WHERE purchase_item_id = ? AND origin_batch_id IS NULL', itemId);
  const batchId = insert(db, 'stock_batch', {
    product_id: item.product_id, purchase_item_id: itemId, batch_no: k ? `${item.batch_no}-${k + 1}` : item.batch_no,
    received_quantity: n, quantity: 0, unit_cost_micro: item.unit_cost_micro, received_at: at,
  });
  move(db, batchId, n, 'purchase', { refType: 'purchase', refId: item.purchase_id, at });
}

export function refreshStatus(db, id) {
  const r = get(db, `
    SELECT (SELECT SUM(quantity) FROM purchase_item WHERE purchase_id = ?1) AS ordered,
      (SELECT COALESCE(SUM(b.received_quantity), 0) FROM stock_batch b JOIN purchase_item i ON i.item_id = b.purchase_item_id WHERE i.purchase_id = ?1) AS received,
      (SELECT COALESCE(SUM(quantity), 0) FROM return_order WHERE return_type = 'purchase_return' AND ref_id = ?1 AND voided_at IS NULL) AS returned`, id);
  const status = r.received < r.ordered ? 'inbound_pending' : r.returned >= r.received ? 'returned' : 'completed';
  run(db, 'UPDATE purchase_order SET status = ? WHERE purchase_id = ?', status, id);
}

export function createPurchase(db, body) {
  const h = header(body);
  const lines = parseLines(db, body);
  const freight = h.freight_mode === 'line' ? lines.reduce((a, l) => a + l.freight_cents, 0) : cents(body.freight_cents, '運費');
  price(lines, h.freight_mode, freight);
  const received = date(body.received_date || h.order_date, '到貨日期');
  if (received < h.order_date) throw new AppError('到貨日期不可早於訂單日期');
  const id = insert(db, 'purchase_order', { ...h, freight_cents: freight, status: 'inbound_pending', created_at: nowIso() });
  for (const l of lines) {
    if (l.received > l.quantity) throw new AppError('到貨數量不可大於購買數量');
    const itemId = addItem(db, id, l);
    if (l.received) inbound(db, itemId, l.received, dateToIso(received));
  }
  refreshStatus(db, id);
  return getPurchase(db, id);
}

export function receive(db, id, body) {
  const p = getPurchase(db, id);
  const day = date(body.received_date || taipeiDate(), '到貨日期');
  if (day < p.order_date) throw new AppError('到貨日期不可早於訂單日期');
  for (const l of list(body.lines, '到貨商品')) {
    const item = p.items.find((i) => i.item_id === l.item_id);
    if (!item) throw new AppError('找不到這個進貨項目');
    const n = qty(l.quantity, '到貨數量');
    if (n > item.quantity - receivedOf(db, item.item_id)) throw new AppError(`「${item.name}」到貨數量超過未到貨數量`);
    inbound(db, item.item_id, n, dateToIso(day));
  }
  refreshStatus(db, id);
  return getPurchase(db, id);
}

/** Correct the quantity of an item: applied to its newest batches first. */
function changeReceived(db, item, delta) {
  const batches = all(db, 'SELECT * FROM stock_batch WHERE purchase_item_id = ? AND origin_batch_id IS NULL ORDER BY batch_id DESC', item.item_id);
  const opts = { refType: 'purchase', refId: item.purchase_id, reason: '修改進貨數量' };
  let left = delta;
  for (const b of batches) {
    const d = left > 0 ? left : -Math.min(-left, b.quantity, b.received_quantity);
    if (!d) continue;
    move(db, b.batch_id, d, 'purchase', opts);
    run(db, 'UPDATE stock_batch SET received_quantity = received_quantity + ? WHERE batch_id = ?', d, b.batch_id);
    left -= d;
    if (!left) return;
  }
  throw new AppError('不能改到這麼少：部分貨品已經賣出、退貨或轉到其他類別');
}

export function updatePurchase(db, id, body) {
  const old = getPurchase(db, id);
  const h = header({ ...body, freight_mode: body.freight_mode ?? old.freight_mode });
  const lines = parseLines(db, body);
  const anyLocked = old.items.some((i) => i.locked);
  const freight = h.freight_mode === 'line' ? lines.reduce((a, l) => a + l.freight_cents, 0) : cents(body.freight_cents, '運費');
  if (anyLocked && (h.freight_mode !== old.freight_mode || (h.freight_mode === 'order' && freight !== old.freight_cents))) {
    throw new AppError('這張單已有貨品賣出，成本已鎖定，不能修改運費');
  }
  const seen = new Set();
  for (const l of lines) {
    if (!l.item_id) continue;
    const item = old.items.find((i) => i.item_id === l.item_id);
    if (!item || seen.has(l.item_id)) throw new AppError('找不到這個進貨項目');
    seen.add(l.item_id);
    if (item.product_id !== l.product_id) throw new AppError('不能直接更換商品，請刪除該行後重新加入');
    l.old = item;
    if (!item.locked) continue;
    if (l.line_total_cents !== item.line_total_cents || (h.freight_mode === 'line' && l.freight_cents !== item.allocated_freight_cents)) {
      throw new AppError(`「${item.name}」已有貨品賣出，成本已鎖定，不能修改金額`);
    }
    Object.assign(l, { locked: true, allocated: item.allocated_freight_cents, unit_cost_micro: item.unit_cost_micro });
  }
  price(lines, h.freight_mode, freight);

  for (const item of old.items) if (!seen.has(item.item_id)) removeItem(db, item);
  for (const l of lines) {
    if (!l.old) {
      if (l.received > l.quantity) throw new AppError('到貨數量不可大於購買數量');
      const itemId = addItem(db, id, l);
      if (l.received) inbound(db, itemId, l.received, dateToIso(h.order_date));
      continue;
    }
    run(db, 'UPDATE purchase_item SET quantity = ?, line_total_cents = ?, allocated_freight_cents = ?, unit_cost_micro = ? WHERE item_id = ?',
      l.quantity, l.line_total_cents, l.allocated, l.unit_cost_micro, l.item_id);
    if (!l.locked) run(db, 'UPDATE stock_batch SET unit_cost_micro = ? WHERE purchase_item_id = ?', l.unit_cost_micro, l.item_id);
    const received = l.old.received_quantity;
    if (received === l.old.quantity) {
      // Fully arrived: a quantity edit is a correction of what arrived.
      if (l.quantity !== received) changeReceived(db, { ...l.old, purchase_id: id }, l.quantity - received);
    } else if (l.quantity < received) {
      throw new AppError(`「${l.old.name}」已到貨 ${received} 件，購買數量不可少於這個數`);
    }
  }
  if (h.order_date !== old.order_date) {
    // Batches that arrived on the order date follow a corrected order date (FIFO order).
    for (const item of old.items.filter((i) => seen.has(i.item_id))) {
      for (const b of all(db, 'SELECT batch_id, received_at FROM stock_batch WHERE purchase_item_id = ?', item.item_id)) {
        const day = taipeiDate(b.received_at);
        if (day === old.order_date || day < h.order_date) {
          run(db, 'UPDATE stock_batch SET received_at = ? WHERE batch_id = ?', dateToIso(h.order_date), b.batch_id);
        }
      }
    }
  }
  run(db, 'UPDATE purchase_order SET order_date = ?, platform = ?, account = ?, payer = ?, freight_mode = ?, freight_cents = ? WHERE purchase_id = ?',
    h.order_date, h.platform, h.account, h.payer, h.freight_mode, freight, id);
  refreshStatus(db, id);
  return getPurchase(db, id);
}

function removeItem(db, item) {
  if (isTouched(db, item.item_id)) throw new AppError(`「${item.name}」已有銷售、退貨或庫存變動，不能刪除`);
  run(db, 'DELETE FROM stock_log WHERE batch_id IN (SELECT batch_id FROM stock_batch WHERE purchase_item_id = ?)', item.item_id);
  run(db, 'DELETE FROM stock_batch WHERE purchase_item_id = ?', item.item_id);
  run(db, 'DELETE FROM purchase_item WHERE item_id = ?', item.item_id);
}

/** Only for entry mistakes: refused once anything else has happened to the stock. */
export function deletePurchase(db, id) {
  for (const item of getPurchase(db, id).items) removeItem(db, item);
  run(db, 'DELETE FROM purchase_order WHERE purchase_id = ?', id);
  return { ok: true };
}

export function getPurchase(db, id) {
  const p = get(db, 'SELECT * FROM purchase_order WHERE purchase_id = ?', id);
  if (!p) throw new AppError('找不到這張進貨單', 404);
  const items = all(db, `SELECT i.*, p.name, p.spec, p.estimate_price_cents FROM purchase_item i JOIN product p USING (product_id)
    WHERE purchase_id = ? ORDER BY item_id`, id).map((i) => ({
    ...i,
    received_quantity: receivedOf(db, i.item_id),
    locked: isLocked(db, i.item_id),
    est_profit_cents: microToCents(i.quantity * (i.estimate_price_cents * 100 - i.unit_cost_micro)),
    batches: all(db, `SELECT b.*, b.received_quantity - (SELECT COALESCE(SUM(r.quantity), 0) FROM return_order r JOIN stock_batch rb USING (batch_id)
        WHERE r.return_type = 'purchase_return' AND r.voided_at IS NULL AND COALESCE(rb.origin_batch_id, rb.batch_id) = b.batch_id) AS returnable
        FROM stock_batch b WHERE purchase_item_id = ? ORDER BY COALESCE(origin_batch_id, batch_id), batch_id`, i.item_id),
  }));
  return {
    ...p,
    total_cents: p.freight_cents + items.reduce((a, i) => a + i.line_total_cents, 0),
    items,
    returns: all(db, `SELECT r.*, p.name, p.spec, b.batch_no FROM return_order r JOIN product p USING (product_id) JOIN stock_batch b USING (batch_id)
      WHERE return_type = 'purchase_return' AND ref_id = ? ORDER BY return_id`, id),
  };
}

export function listPurchases(db, { from, to, platform, account, product_id, status, limit = -1, offset = 0 } = {}) {
  const where = [];
  const args = [];
  const add = (sql, v) => { if (v) { where.push(sql); args.push(v); } };
  add('o.order_date >= ?', from && date(from, '開始日期', { allowFuture: true }));
  add('o.order_date <= ?', to && date(to, '結束日期', { allowFuture: true }));
  add('o.platform = ?', platform);
  add('o.account = ?', account);
  add('o.status = ?', status);
  add('EXISTS (SELECT 1 FROM purchase_item x WHERE x.purchase_id = o.purchase_id AND x.product_id = ?)', product_id);
  return all(db, `
    SELECT o.*, o.freight_cents + SUM(i.line_total_cents) AS total_cents, SUM(i.quantity) AS units,
      group_concat(p.name || CASE p.spec WHEN '' THEN '' ELSE ' ' || p.spec END || ' ×' || i.quantity, '、') AS summary
      FROM purchase_order o JOIN purchase_item i USING (purchase_id) JOIN product p USING (product_id)
     ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
     GROUP BY o.purchase_id ORDER BY o.order_date DESC, o.purchase_id DESC LIMIT ? OFFSET ?`, ...args, limit, offset);
}
