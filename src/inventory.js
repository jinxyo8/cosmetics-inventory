import { all, get, insert, run } from './db.js';
import { AppError, dayRange, int, MAX_QTY, microToCents, nowIso, oneOf, qty, text } from './util.js';

export const CATEGORIES = ['normal', 'gift', 'trial', 'sample', 'damaged'];

export function getBatch(db, id) {
  const b = get(db, 'SELECT * FROM stock_batch WHERE batch_id = ?', id);
  if (!b) throw new AppError('找不到這個批次', 404);
  return b;
}

/** The only place stock changes: updates the batch and writes the log entry. */
export function move(db, batchId, delta, type, { refType = null, refId = null, reason = null, at = nowIso() } = {}) {
  const b = getBatch(db, batchId);
  if (b.quantity + delta < 0) {
    throw new AppError(`批次 ${b.batch_no} 庫存不足：剩 ${b.quantity} 件，需要 ${-delta} 件`);
  }
  run(db, 'UPDATE stock_batch SET quantity = quantity + ? WHERE batch_id = ?', delta, batchId);
  insert(db, 'stock_log', {
    product_id: b.product_id, batch_id: batchId, change_type: type, quantity: delta,
    unit_cost_micro: b.unit_cost_micro, ref_type: refType, ref_id: refId, reason,
    operated_at: at, created_at: nowIso(),
  });
}

function sibling(db, batch, category) {
  const originId = batch.origin_batch_id ?? batch.batch_id;
  if (category === 'normal') return originId;
  const hit = get(db, 'SELECT batch_id FROM stock_batch WHERE origin_batch_id = ? AND category = ?', originId, category);
  if (hit) return hit.batch_id;
  const o = getBatch(db, originId);
  return insert(db, 'stock_batch', {
    origin_batch_id: originId, product_id: o.product_id, purchase_item_id: o.purchase_item_id, batch_no: o.batch_no,
    category, quantity: 0, unit_cost_micro: o.unit_cost_micro, received_at: o.received_at,
  });
}

export function transfer(db, body) {
  const from = getBatch(db, int(body.batch_id, '批次', { min: 1 }));
  const to = oneOf(body.to_category, CATEGORIES, '類別');
  const n = qty(body.quantity);
  if (to === from.category) throw new AppError('請選擇不同的類別');
  const undoDamage = from.category === 'damaged';
  const reason = text(body.reason, undoDamage ? '還原損壞的原因' : '備註', { optional: !undoDamage }) || null;
  const type = undoDamage || to === 'damaged' ? 'damage' : 'transfer';
  const target = sibling(db, from, to);
  const opts = { refType: 'batch', refId: from.origin_batch_id ?? from.batch_id, reason };
  move(db, from.batch_id, -n, type, opts);
  move(db, target, n, type, opts);
  return { batch_id: target };
}

export function adjust(db, body) {
  const b = getBatch(db, int(body.batch_id, '批次', { min: 1 }));
  const delta = int(body.delta, '調整數量', { min: -MAX_QTY, max: MAX_QTY });
  if (!delta) throw new AppError('調整數量不可以是 0');
  move(db, b.batch_id, delta, 'adjustment', { refType: 'batch', refId: b.origin_batch_id ?? b.batch_id, reason: text(body.reason, '調整原因') });
  return { ok: true };
}

const LOW = `p.status = 'active' AND p.low_stock_threshold IS NOT NULL`;

export function listInventory(db, { q = '', category, low } = {}) {
  const words = String(q).trim().split(/\s+/).filter(Boolean);
  const rows = all(db, `
    SELECT p.product_id, p.name, p.spec, p.status, p.estimate_price_cents, p.low_stock_threshold,
      ${CATEGORIES.map((c) => `COALESCE(SUM(CASE WHEN b.category = '${c}' THEN b.quantity END), 0) AS ${c}`).join(',\n')},
      COALESCE(SUM(CASE WHEN b.category = 'normal' THEN b.quantity * b.unit_cost_micro END), 0) AS value_micro
    FROM product p LEFT JOIN stock_batch b USING (product_id)
    GROUP BY p.product_id ORDER BY p.name, p.spec`);
  return rows.filter((r) => words.every((w) => `${r.name} ${r.spec}`.toLowerCase().includes(w.toLowerCase())))
    .map((r) => ({
      ...r,
      low: r.status === 'active' && r.low_stock_threshold !== null && r.normal <= r.low_stock_threshold,
      value_cents: microToCents(r.value_micro),
      est_profit_cents: microToCents(r.normal * r.estimate_price_cents * 100 - r.value_micro),
    }))
    .filter((r) => (!category || r[category] > 0) && (!low || r.low));
}

export function productStock(db, id) {
  const batches = all(db, `
    SELECT b.*, i.purchase_id, o.order_date, o.platform
      FROM stock_batch b JOIN purchase_item i ON i.item_id = b.purchase_item_id JOIN purchase_order o USING (purchase_id)
     WHERE b.product_id = ? ORDER BY b.received_at, COALESCE(b.origin_batch_id, b.batch_id), b.batch_id`, id);
  return batches.map((b) => ({ ...b, value_cents: b.category === 'normal' ? microToCents(b.quantity * b.unit_cost_micro) : 0 }));
}

export function listBatches(db, { q = '', category } = {}) {
  const words = String(q).trim().toLowerCase().split(/\s+/).filter(Boolean);
  return all(db, `
    SELECT b.*, p.name, p.spec, p.estimate_price_cents, i.purchase_id FROM stock_batch b JOIN product p USING (product_id)
      JOIN purchase_item i ON i.item_id = b.purchase_item_id
     WHERE b.quantity > 0 AND (? = '' OR b.category = ?) ORDER BY b.received_at, b.batch_id`, category ?? '', category ?? '')
    .filter((b) => words.every((w) => `${b.name} ${b.spec} ${b.batch_no}`.toLowerCase().includes(w)))
    .map((b) => ({
      ...b,
      value_cents: b.category === 'normal' ? microToCents(b.quantity * b.unit_cost_micro) : 0,
      est_profit_cents: b.category === 'normal' ? microToCents(b.quantity * (b.estimate_price_cents * 100 - b.unit_cost_micro)) : 0,
    }));
}

export function inventoryTotals(db) {
  const t = get(db, `
    SELECT ${CATEGORIES.map((c) => `COALESCE(SUM(CASE WHEN b.category = '${c}' THEN b.quantity END), 0) AS ${c}`).join(',')},
      COALESCE(SUM(CASE WHEN b.category = 'normal' THEN b.quantity * b.unit_cost_micro END), 0) AS value_micro,
      COALESCE(SUM(CASE WHEN b.category = 'normal' THEN b.quantity * (p.estimate_price_cents * 100 - b.unit_cost_micro) END), 0) AS profit_micro
    FROM stock_batch b JOIN product p USING (product_id)`);
  const { n } = get(db, `
    SELECT COUNT(*) AS n FROM product p WHERE ${LOW} AND p.low_stock_threshold >=
      (SELECT COALESCE(SUM(quantity), 0) FROM stock_batch b WHERE b.product_id = p.product_id AND b.category = 'normal')`);
  const { value_micro, profit_micro, ...quantities } = t;
  return { ...quantities, value_cents: microToCents(value_micro), est_profit_cents: microToCents(profit_micro), low_stock_count: n };
}

export function listLogs(db, { from, to, type, product_id, limit = -1, offset = 0 } = {}) {
  const [a, b] = dayRange(from, to);
  return all(db, `
    SELECT l.*, p.name, p.spec, b.batch_no, b.category
      FROM stock_log l JOIN product p USING (product_id) JOIN stock_batch b USING (batch_id)
     WHERE l.operated_at >= ? AND l.operated_at < ? AND (? = '' OR l.change_type = ?) AND (? = 0 OR l.product_id = ?)
     ORDER BY l.operated_at DESC, l.log_id DESC LIMIT ? OFFSET ?`,
  a, b, type ?? '', type ?? '', product_id ?? 0, product_id ?? 0, limit, offset);
}
