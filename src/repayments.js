import { all, get, insert, run } from './db.js';
import { AppError, dayRange, int, list, nowIso, text, timestamp } from './util.js';

const OPEN = 'y.due_cents <> y.paid_cents';

/** What is still owed to each payer. Negative: repaid goods came back afterwards. */
export function owedByPayer(db) {
  return all(db, `SELECT y.payer, SUM(y.due_cents - y.paid_cents) AS owed_cents, COUNT(*) AS items FROM payable y WHERE ${OPEN} GROUP BY y.payer ORDER BY y.payer`);
}

export function listPayables(db, { from, to, payer, sale_id } = {}) {
  const [a, b] = dayRange(from, to);
  return all(db, `
    SELECT y.*, y.due_cents - y.paid_cents AS owed_cents, p.name, p.spec FROM payable y JOIN product p USING (product_id)
     WHERE ${OPEN} AND y.sale_time >= ? AND y.sale_time < ? AND (? = '' OR y.payer = ?) AND (? = 0 OR y.sale_id = ?)
     ORDER BY y.sale_time DESC, y.sale_item_id`, a, b, payer ?? '', payer ?? '', sale_id ?? 0, sale_id ?? 0);
}

/** Settles the ticked items in full. The client's total guards against amounts that changed meanwhile. */
export function createRepayment(db, body) {
  const payer = text(body.payer, '付款人');
  const ids = new Set(list(body.sale_item_ids, '要還款的商品').map((id) => int(id, '商品', { min: 1 })));
  const at = timestamp(body.repaid_at, '還款時間');
  const rows = [...ids].map((id) => get(db, `SELECT y.*, y.due_cents - y.paid_cents AS owed_cents FROM payable y WHERE y.sale_item_id = ? AND ${OPEN}`, id));
  const total = rows.reduce((a, r) => a + (r?.owed_cents ?? 0), 0);
  if (rows.some((r) => !r || r.payer !== payer) || total !== body.total_cents) throw new AppError('欠款金額剛剛有變動，請重新打開這頁再試', 409);
  const id = insert(db, 'repayment', { payer, amount_cents: total, repaid_at: at, created_at: nowIso() });
  for (const r of rows) insert(db, 'repayment_item', { repayment_id: id, sale_item_id: r.sale_item_id, amount_cents: r.owed_cents });
  return get(db, 'SELECT * FROM repayment WHERE repayment_id = ?', id);
}

export function voidRepayment(db, id) {
  const r = get(db, 'SELECT * FROM repayment WHERE repayment_id = ?', id);
  if (!r) throw new AppError('找不到這筆還款', 404);
  if (r.voided_at) throw new AppError('這筆還款已取消');
  run(db, 'UPDATE repayment SET voided_at = ? WHERE repayment_id = ?', nowIso(), id);
  return { ok: true };
}

export function listRepayments(db, { from, to, payer, limit = -1, offset = 0 } = {}) {
  const [a, b] = dayRange(from, to);
  return all(db, `
    SELECT r.*, group_concat(p.name || CASE p.spec WHEN '' THEN '' ELSE ' ' || p.spec END || ' ×' || i.quantity, '、') AS summary
      FROM repayment r JOIN repayment_item x USING (repayment_id) JOIN sale_item i USING (sale_item_id) JOIN product p USING (product_id)
     WHERE r.repaid_at >= ? AND r.repaid_at < ? AND (? = '' OR r.payer = ?)
     GROUP BY r.repayment_id ORDER BY r.repaid_at DESC, r.repayment_id DESC LIMIT ? OFFSET ?`, a, b, payer ?? '', payer ?? '', limit, offset);
}
