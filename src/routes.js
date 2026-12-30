import * as catalog from './catalog.js';
import { toCsv } from './csv.js';
import { exportAll } from './db.js';
import * as inventory from './inventory.js';
import * as purchases from './purchases.js';
import * as repayments from './repayments.js';
import * as reports from './reports.js';
import * as returns from './returns.js';
import * as sales from './sales.js';
import { AppError, taipeiDate } from './util.js';

/** Every API route. Free of server-only modules, so the browser demo runs the same code. */
export function createRoutes(db, { backupStatus, extra = () => {} }) {
  const r = [];
  const on = (method, path, fn) => r.push({ method, re: new RegExp(`^/api${path.replaceAll(':id', '(\\d+)')}$`), fn });
  const listing = (path, fn, kind) => on('GET', path, ({ query, id }) => {
    const rows = fn(db, query, id);
    return query.format === 'csv' ? { csv: toCsv(kind, rows), name: kind } : rows;
  });

  listing('/products', catalog.listProducts);
  on('POST', '/products', ({ body }) => catalog.createProduct(db, body));
  on('PUT', '/products/:id', ({ id, body }) => catalog.updateProduct(db, id, body));
  on('DELETE', '/products/:id', ({ id }) => catalog.deleteProduct(db, id));
  on('GET', '/dict', () => catalog.getDict(db));
  on('POST', '/dict', ({ body }) => catalog.addDict(db, body));
  on('DELETE', '/dict', ({ body }) => catalog.removeDict(db, body));

  listing('/purchases', purchases.listPurchases, 'purchases');
  on('POST', '/purchases', ({ body }) => purchases.createPurchase(db, body));
  on('GET', '/purchases/:id', ({ id }) => purchases.getPurchase(db, id));
  on('PUT', '/purchases/:id', ({ id, body }) => purchases.updatePurchase(db, id, body));
  on('DELETE', '/purchases/:id', ({ id }) => purchases.deletePurchase(db, id));
  on('POST', '/purchases/:id/receive', ({ id, body }) => purchases.receive(db, id, body));

  listing('/inventory', inventory.listInventory, 'inventory');
  listing('/batches', inventory.listBatches, 'batches');
  listing('/logs', inventory.listLogs, 'logs');
  on('GET', '/products/:id/stock', ({ id }) => ({ product: catalog.getProduct(db, id), batches: inventory.productStock(db, id) }));
  on('POST', '/transfer', ({ body }) => inventory.transfer(db, body));
  on('POST', '/adjust', ({ body }) => inventory.adjust(db, body));

  listing('/sales', sales.listSales, 'sales');
  on('POST', '/sales/preview', ({ body }) => sales.planSale(db, body));
  on('POST', '/sales', ({ body }) => sales.createSale(db, body));
  on('GET', '/sales/:id', ({ id }) => sales.getSale(db, id));
  on('PUT', '/sales/:id', ({ id, body }) => sales.updateSale(db, id, body));
  on('POST', '/sales/:id/void', ({ id }) => sales.voidSale(db, id));

  listing('/returns', returns.listReturns, 'returns');
  on('POST', '/returns/sales', ({ body }) => returns.createSalesReturn(db, body));
  on('POST', '/returns/purchase', ({ body }) => returns.createPurchaseReturn(db, body));
  on('POST', '/returns/:id/restock', ({ id }) => returns.confirmRestock(db, id));
  on('POST', '/returns/:id/void', ({ id }) => returns.voidReturn(db, id));

  on('GET', '/payers', () => repayments.owedByPayer(db));
  listing('/payables', repayments.listPayables, 'payables');
  listing('/repayments', repayments.listRepayments, 'repayments');
  on('POST', '/repayments', ({ body }) => repayments.createRepayment(db, body));
  on('POST', '/repayments/:id/void', ({ id }) => repayments.voidRepayment(db, id));

  on('GET', '/reports/summary', ({ query }) => reports.summary(db, query));
  for (const view of Object.keys(reports.VIEWS)) listing(`/reports/${view}`, (d, q) => reports.report(d, view, q), `report-${view}`);

  on('GET', '/home', () => {
    const today = taipeiDate();
    return {
      today: reports.summary(db, { from: today, to: today }),
      month: reports.summary(db, { from: `${today.slice(0, 8)}01`, to: today }),
      low: inventory.listInventory(db, { low: true }),
      owed: repayments.owedByPayer(db),
      backup: backupStatus(),
    };
  });
  on('GET', '/backup/status', () => backupStatus());
  on('GET', '/export.json', () => ({ file: JSON.stringify(exportAll(db), null, 1), name: `goods-${taipeiDate()}.json`, type: 'application/json' }));
  extra(on);
  return r;
}

const NUMERIC = ['product_id', 'sale_id', 'limit', 'offset'];
export function parseQuery(params) {
  const q = Object.fromEntries([...params].filter(([, v]) => v !== ''));
  for (const k of NUMERIC) {
    if (q[k] === undefined) continue;
    if (!/^\d{1,9}$/.test(q[k])) throw new AppError('查詢條件不正確');
    q[k] = Number(q[k]);
  }
  return q;
}

export function findRoute(table, method, path) {
  for (const route of table) {
    const m = route.method === method && route.re.exec(path);
    if (m) return { route, id: Number(m[1]) };
  }
  throw new AppError('找不到', 404);
}
