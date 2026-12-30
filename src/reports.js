import { all, get } from './db.js';
import { inventoryTotals } from './inventory.js';
import { dayRange } from './util.js';

const SUMS = 'COALESCE(SUM(e.units), 0) AS units, COALESCE(SUM(e.revenue_cents), 0) AS revenue_cents, COALESCE(SUM(e.cost_cents), 0) AS cost_cents';

/** Margin is blank unless revenue is positive: a ratio of refunds means nothing. */
function finish(r) {
  const profit = r.revenue_cents - r.cost_cents;
  return { ...r, profit_cents: profit, margin: r.revenue_cents > 0 ? profit / r.revenue_cents : null };
}

export function summary(db, { from, to } = {}) {
  const [a, b] = dayRange(from, to);
  const s = finish(get(db, `SELECT ${SUMS} FROM profit_event e WHERE e.ts >= ? AND e.ts < ?`, a, b));
  const { n } = get(db, `SELECT COALESCE(SUM(gain_loss_cents), 0) AS n FROM return_order
    WHERE return_type = 'purchase_return' AND voided_at IS NULL AND operated_at >= ? AND operated_at < ?`, a, b);
  return { ...s, purchase_return_gain_cents: n, inventory: inventoryTotals(db) };
}

export const VIEWS = {
  product: `SELECT p.product_id, p.name, p.spec, ${SUMS} FROM profit_event e JOIN product p USING (product_id)
    WHERE e.ts >= ? AND e.ts < ? GROUP BY e.product_id ORDER BY SUM(e.revenue_cents) - SUM(e.cost_cents) DESC, p.name`,
  order: `SELECT e.sale_id, s.sale_time, s.pay_method, s.report_flag, MAX(e.kind <> 'sale') AS has_return, MAX(e.kind = 'sale') AS has_sale, MAX(e.ts) AS last_ts, ${SUMS}
    FROM profit_event e JOIN sale_order s USING (sale_id) WHERE e.ts >= ? AND e.ts < ? GROUP BY e.sale_id ORDER BY last_ts DESC, e.sale_id DESC`,
  date: `SELECT date(e.ts, '+8 hours') AS day, ${SUMS} FROM profit_event e WHERE e.ts >= ? AND e.ts < ? GROUP BY day ORDER BY day DESC`,
};
export function report(db, view, { from, to } = {}) {
  return all(db, VIEWS[view], ...dayRange(from, to)).map(finish);
}
