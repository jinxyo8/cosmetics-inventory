import { all, get, insert, run } from './db.js';
import { AppError, int, MAX_QTY, nowIso, oneOf, text } from './util.js';

const like = (q) => `%${q.replace(/[\\%_]/g, '\\$&')}%`;

export function listProducts(db, { q = '', status } = {}) {
  const words = String(q).trim().split(/\s+/).filter(Boolean);
  const where = words.map(() => `(p.name || ' ' || p.spec) LIKE ? ESCAPE '\\'`);
  const args = words.map(like);
  if (status) { where.push('p.status = ?'); args.push(status); }
  return all(db, `
    SELECT p.*, COALESCE(SUM(CASE WHEN b.category = 'normal' THEN b.quantity END), 0) AS stock
      FROM product p LEFT JOIN stock_batch b USING (product_id)
     ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
     GROUP BY p.product_id ORDER BY p.status, p.name, p.spec`, ...args);
}

export function getProduct(db, id) {
  const p = get(db, 'SELECT * FROM product WHERE product_id = ?', id);
  if (!p) throw new AppError('找不到這個商品', 404);
  return p;
}

function fields(db, body, id = 0) {
  const f = {
    name: text(body.name, '商品名稱'),
    spec: text(body.spec, '規格', { optional: true }),
    estimate_price_cents: int(body.estimate_price_cents, '預計售價'),
    low_stock_threshold: int(body.low_stock_threshold, '低庫存提醒', { max: MAX_QTY, optional: true }),
    status: oneOf(body.status ?? 'active', ['active', 'discontinued'], '狀態'),
  };
  if (get(db, 'SELECT 1 FROM product WHERE name = ? AND spec = ? AND product_id <> ?', f.name, f.spec, id)) {
    throw new AppError('已經有相同名稱和規格的商品');
  }
  return f;
}

export function createProduct(db, body) {
  const now = nowIso();
  return getProduct(db, insert(db, 'product', { ...fields(db, body), created_at: now, updated_at: now }));
}

export function updateProduct(db, id, body) {
  getProduct(db, id);
  const f = { ...fields(db, body, id), updated_at: nowIso() };
  run(db, `UPDATE product SET ${Object.keys(f).map((k) => `${k} = ?`).join(', ')} WHERE product_id = ?`, ...Object.values(f), id);
  return getProduct(db, id);
}

export function deleteProduct(db, id) {
  getProduct(db, id);
  if (get(db, 'SELECT 1 FROM purchase_item WHERE product_id = ?', id)) {
    throw new AppError('這個商品已有進貨或銷售記錄，不能刪除，可以改為「停售」');
  }
  run(db, 'DELETE FROM product WHERE product_id = ?', id);
  return { ok: true };
}

export function getDict(db) {
  const out = { platform: [], account: [], payer: [] };
  for (const r of all(db, 'SELECT * FROM dict ORDER BY sort, rowid')) out[r.dict_type].push(r.dict_value);
  return out;
}
const DICT = ['platform', 'account', 'payer'];
export function addDict(db, body) {
  const type = oneOf(body.dict_type, DICT, '選項類別');
  const value = text(body.dict_value, '選項名稱', { max: 50 });
  const { n } = get(db, 'SELECT COALESCE(MAX(sort), 0) + 1 AS n FROM dict WHERE dict_type = ?', type);
  run(db, 'INSERT OR IGNORE INTO dict VALUES (?, ?, ?)', type, value, n);
  return getDict(db);
}
/** Documents store the text itself, so removing an option never alters history. */
export function removeDict(db, body) {
  run(db, 'DELETE FROM dict WHERE dict_type = ? AND dict_value = ?', oneOf(body.dict_type, DICT, '選項類別'), text(body.dict_value, '選項名稱'));
  return getDict(db);
}
export { like };
