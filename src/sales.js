import { all, get, insert, run } from './db.js';
import { getProduct } from './catalog.js';
import { getBatch, move } from './inventory.js';
import { AppError, apportion, cents, dayRange, int, list, microToCents, nowIso, oneOf, qty, timestamp } from './util.js';

const label = (p) => (p.spec ? `${p.name} ${p.spec}` : p.name);

/** Works out batches, cost and profit without saving. Preview and save share it. */
export function planSale(db, body) {
  const lines = list(body.lines, '商品').map((l, index) => ({
    index,
    product: getProduct(db, int(l.product_id, '商品', { min: 1 })),
    quantity: qty(l.quantity),
    unit_price_cents: int(l.unit_price_cents, '售價'),
    batch_id: int(l.batch_id, '批次', { min: 1, optional: true }),
  }));
  const freight = cents(body.freight_cents, '運費');
  const discount = cents(body.discount_cents, '折扣');

  const used = new Map();
  const rows = [];
  const take = (line, batch, n) => {
    used.set(batch.batch_id, (used.get(batch.batch_id) ?? 0) + n);
    rows.push({ line: line.index, product_id: line.product.product_id, name: label(line.product), batch_id: batch.batch_id,
      batch_no: batch.batch_no, unit_price_cents: line.unit_price_cents, quantity: n, unit_cost_micro: batch.unit_cost_micro });
  };
  const free = (b) => b.quantity - (used.get(b.batch_id) ?? 0);
  // Hand-picked batches first, so FIFO lines cannot use up what the user reserved.
  for (const line of lines.filter((l) => l.batch_id)) {
    const b = getBatch(db, line.batch_id);
    if (b.product_id !== line.product.product_id || b.category !== 'normal') throw new AppError('所選批次不屬於這個商品，或不可銷售');
    if (free(b) < line.quantity) throw new AppError(`「${label(line.product)}」批次 ${b.batch_no} 只剩 ${free(b)} 件，不夠 ${line.quantity} 件`);
    take(line, b, line.quantity);
  }
  for (const line of lines.filter((l) => !l.batch_id)) {
    let need = line.quantity;
    const batches = all(db, `SELECT * FROM stock_batch WHERE product_id = ? AND category = 'normal' AND quantity > 0
      ORDER BY received_at, batch_id`, line.product.product_id);
    const available = batches.reduce((a, b) => a + free(b), 0);
    if (available < need) throw new AppError(`「${label(line.product)}」庫存不足：可賣 ${available} 件，需要 ${need} 件`);
    for (const b of batches) {
      const n = Math.min(need, free(b));
      if (n > 0) { take(line, b, n); need -= n; }
      if (!need) break;
    }
  }
  rows.sort((a, b) => a.line - b.line);

  const gross = rows.map((r) => r.unit_price_cents * r.quantity);
  const grossTotal = gross.reduce((a, b) => a + b, 0);
  if (discount > grossTotal) throw new AppError('折扣不可大於商品總額');
  const micro = rows.map((r) => r.unit_cost_micro * r.quantity);
  const productCost = microToCents(micro.reduce((a, b) => a + b, 0));
  const discounts = apportion(discount, gross, { caps: gross });
  const freights = apportion(freight, gross, { fallback: rows.map((r) => r.quantity) });
  const costs = apportion(productCost, micro);
  rows.forEach((r, i) => Object.assign(r, { allocated_discount_cents: discounts[i], allocated_freight_cents: freights[i], cost_cents: costs[i] }));

  const revenue = grossTotal - discount;
  const cost = productCost + freight;
  return { rows, freight_cents: freight, discount_cents: discount, product_cost_cents: productCost,
    total_revenue_cents: revenue, total_cost_cents: cost, gross_profit_cents: revenue - cost };
}

const PAY = ['wechat', 'alipay'];
function flag(v) {
  if (typeof v !== 'boolean') throw new AppError('請選擇是否已報單');
  return v ? 1 : 0;
}

export function createSale(db, body) {
  const head = { sale_time: timestamp(body.sale_time, '銷售時間'), pay_method: oneOf(body.pay_method, PAY, '付款方式'), report_flag: flag(body.report_flag) };
  const plan = planSale(db, body);
  const id = insert(db, 'sale_order', { ...head, freight_cents: plan.freight_cents, discount_cents: plan.discount_cents,
    total_revenue_cents: plan.total_revenue_cents, total_cost_cents: plan.total_cost_cents, gross_profit_cents: plan.gross_profit_cents, created_at: nowIso() });
  for (const { line, name, batch_no, ...row } of plan.rows) {
    insert(db, 'sale_item', { sale_id: id, ...row });
    move(db, row.batch_id, -row.quantity, 'sale', { refType: 'sale', refId: id, at: head.sale_time });
  }
  return getSale(db, id);
}

/** Descriptive fields only; amounts are changed by voiding and re-entering. */
export function updateSale(db, id, body) {
  const s = getSale(db, id);
  if (s.voided_at) throw new AppError('這張銷售單已作廢');
  run(db, 'UPDATE sale_order SET pay_method = ?, report_flag = ? WHERE sale_id = ?', oneOf(body.pay_method, PAY, '付款方式'), flag(body.report_flag), id);
  return getSale(db, id);
}

export function voidSale(db, id) {
  const s = getSale(db, id);
  if (s.voided_at) throw new AppError('這張銷售單已作廢');
  if (s.returns.some((r) => !r.voided_at)) throw new AppError('這張單已有退貨記錄，請先取消退貨');
  if (get(db, 'SELECT 1 FROM payable WHERE sale_id = ? AND paid_cents <> 0', id)) throw new AppError('這張單的貨款已經還了，請先到「還款」取消那筆還款');
  for (const i of s.items) move(db, i.batch_id, i.quantity, 'adjustment', { refType: 'sale', refId: id, reason: `作廢銷售單 #${id}` });
  run(db, 'UPDATE sale_order SET voided_at = ? WHERE sale_id = ?', nowIso(), id);
  return getSale(db, id);
}

export function getSale(db, id) {
  const s = get(db, 'SELECT * FROM sale_order WHERE sale_id = ?', id);
  if (!s) throw new AppError('找不到這張銷售單', 404);
  return {
    ...s,
    items: all(db, `SELECT i.*, p.name, p.spec, b.batch_no, o.payer, o.purchase_id, y.due_cents, y.paid_cents,
      (SELECT COALESCE(SUM(r.quantity), 0) FROM return_order r WHERE r.sale_item_id = i.sale_item_id AND r.voided_at IS NULL) AS returned_quantity,
      (SELECT COALESCE(SUM(r.amount_cents), 0) FROM return_order r WHERE r.sale_item_id = i.sale_item_id AND r.voided_at IS NULL) AS refunded_cents
      FROM sale_item i JOIN product p USING (product_id) JOIN stock_batch b USING (batch_id) JOIN purchase_item pi ON pi.item_id = b.purchase_item_id
      JOIN purchase_order o ON o.purchase_id = pi.purchase_id LEFT JOIN payable y ON y.sale_item_id = i.sale_item_id
      WHERE i.sale_id = ? ORDER BY i.sale_item_id`, id),
    returns: all(db, `SELECT r.*, p.name, p.spec, b.batch_no FROM return_order r JOIN product p USING (product_id) JOIN stock_batch b USING (batch_id)
      WHERE return_type = 'sales_return' AND ref_id = ? ORDER BY return_id`, id),
  };
}

export function listSales(db, { from, to, pay_method, product_id, report_flag, limit = -1, offset = 0 } = {}) {
  const [a, b] = dayRange(from, to);
  const where = ['s.sale_time >= ?', 's.sale_time < ?'];
  const args = [a, b];
  if (pay_method) { where.push('s.pay_method = ?'); args.push(pay_method); }
  if (report_flag !== undefined && report_flag !== '') { where.push('s.report_flag = ?'); args.push(Number(report_flag)); }
  if (product_id) { where.push('EXISTS (SELECT 1 FROM sale_item x WHERE x.sale_id = s.sale_id AND x.product_id = ?)'); args.push(product_id); }
  const sales = all(db, `
    SELECT s.*, SUM(i.quantity) AS units,
      (SELECT COALESCE(SUM(r.quantity), 0) FROM return_order r WHERE r.return_type = 'sales_return' AND r.ref_id = s.sale_id AND r.voided_at IS NULL) AS returned_units,
      group_concat(p.name || CASE p.spec WHEN '' THEN '' ELSE ' ' || p.spec END || ' ×' || i.quantity, '、') AS summary
      FROM sale_order s JOIN sale_item i USING (sale_id) JOIN product p USING (product_id)
     WHERE ${where.join(' AND ')} GROUP BY s.sale_id ORDER BY s.sale_time DESC, s.sale_id DESC LIMIT ? OFFSET ?`, ...args, limit, offset);
  const byId = new Map(sales.map((s) => [s.sale_id, Object.assign(s, { items: [] })]));
  for (const i of all(db, `
    SELECT i.sale_item_id, i.sale_id, i.product_id, p.name, p.spec, i.quantity, i.unit_price_cents, o.payer, y.due_cents, y.paid_cents
      FROM sale_item i JOIN product p USING (product_id) JOIN stock_batch b USING (batch_id) JOIN purchase_item pi ON pi.item_id = b.purchase_item_id
      JOIN purchase_order o ON o.purchase_id = pi.purchase_id LEFT JOIN payable y ON y.sale_item_id = i.sale_item_id
     WHERE i.sale_id IN (SELECT value FROM json_each(?)) ORDER BY i.sale_item_id`, JSON.stringify([...byId.keys()]))) byId.get(i.sale_id).items.push(i);
  return sales;
}
