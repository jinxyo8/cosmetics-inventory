import { createHash } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAuth } from './auth.js';
import { snapshot, status as backupStatus } from './backup.js';
import * as catalog from './catalog.js';
import { toCsv } from './csv.js';
import { exportAll, get, run, tx } from './db.js';
import * as inventory from './inventory.js';
import * as purchases from './purchases.js';
import * as reports from './reports.js';
import * as returns from './returns.js';
import * as sales from './sales.js';
import { AppError, nowIso, taipeiDate } from './util.js';

const PUBLIC = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const SECURITY = {
  'Content-Security-Policy': "default-src 'self'; style-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex, nofollow',
};

function routes(db, { backupDir, offsite }) {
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

  on('GET', '/reports/summary', ({ query }) => reports.summary(db, query));
  for (const view of Object.keys(reports.VIEWS)) listing(`/reports/${view}`, (d, q) => reports.report(d, view, q), `report-${view}`);

  on('GET', '/home', () => {
    const today = taipeiDate();
    return {
      today: reports.summary(db, { from: today, to: today }),
      month: reports.summary(db, { from: `${today.slice(0, 8)}01`, to: today }),
      low: inventory.listInventory(db, { low: true }),
      backup: backupStatus(backupDir, offsite),
    };
  });
  on('GET', '/backup/status', () => backupStatus(backupDir, offsite));
  on('GET', '/export.json', () => ({ file: Buffer.from(JSON.stringify(exportAll(db), null, 1)), name: `goods-${taipeiDate()}.json`, type: 'application/json' }));
  on('GET', '/export.db', () => {
    const tmp = join(tmpdir(), `goods-export-${process.pid}.db`);
    try {
      return { file: readFileSync(snapshot(db, tmp)), name: `goods-${taipeiDate()}.db`, type: 'application/vnd.sqlite3' };
    } finally { rmSync(tmp, { force: true }); }
  });
  return r;
}

async function readBody(req) {
  if (!/^application\/json/.test(req.headers['content-type'] ?? '')) throw new AppError('Unsupported content type', 415);
  const parts = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 1_000_000) throw new AppError('內容太大', 413);
    parts.push(c);
  }
  const raw = Buffer.concat(parts).toString() || '{}';
  let body;
  try { body = JSON.parse(raw); } catch { throw new AppError('格式不正確'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new AppError('格式不正確');
  return { raw, body };
}

const NUMERIC = ['product_id', 'limit', 'offset'];
function parseQuery(params) {
  const q = Object.fromEntries([...params].filter(([, v]) => v !== ''));
  for (const k of NUMERIC) {
    if (q[k] === undefined) continue;
    if (!/^\d{1,9}$/.test(q[k])) throw new AppError('查詢條件不正確');
    q[k] = Number(q[k]);
  }
  return q;
}

export function createApp({ db, password, backupDir, offsite = false, trustProxy = false }) {
  const auth = createAuth(db, password);
  const table = routes(db, { backupDir, offsite });

  function write(route, ctx, raw, key) {
    return tx(db, () => {
      if (!key) return route.fn(ctx);
      // A retry after a lost response returns the first result instead of saving twice.
      const hash = createHash('sha256').update(`${ctx.path}\n${key}\n${raw}`).digest('hex');
      const seen = get(db, 'SELECT response FROM request_log WHERE request_key = ?', hash);
      if (seen) return JSON.parse(seen.response);
      const out = route.fn(ctx);
      run(db, 'DELETE FROM request_log WHERE created_at < ?', new Date(Date.now() - 7 * 86400_000).toISOString());
      run(db, 'INSERT INTO request_log VALUES (?, ?, ?)', hash, JSON.stringify(out), nowIso());
      return out;
    });
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname;
    const secure = trustProxy && req.headers['x-forwarded-proto'] === 'https';
    const ip = (trustProxy && req.headers['x-forwarded-for']?.split(',').at(-1).trim()) || req.socket.remoteAddress;
    const send = (code, body, headers = {}) => { res.writeHead(code, { ...SECURITY, ...headers }); res.end(body); };
    const json = (code, value, headers = {}) => send(code, JSON.stringify(value), { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });

    if (path === '/healthz') return send(200, 'ok');
    if (!path.startsWith('/api/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, '');
      const file = normalize(path === '/' ? '/index.html' : path);
      if (!TYPES[extname(file)] || file.includes('..')) return send(404, 'Not found');
      let data;
      try { data = readFileSync(join(PUBLIC, file)); } catch { return send(404, 'Not found'); }
      const etag = `"${createHash('sha256').update(data).digest('base64url').slice(0, 20)}"`;
      const headers = { 'Content-Type': TYPES[extname(file)], 'Cache-Control': 'no-cache', ETag: etag };
      return req.headers['if-none-match'] === etag ? send(304, '', headers) : send(200, data, headers);
    }

    const mutating = req.method !== 'GET';
    const { raw, body } = mutating ? await readBody(req) : {};
    if (path === '/api/login' && mutating) return json(200, { ok: true }, { 'Set-Cookie': auth.login(body.password, ip, secure) });
    if (!auth.check(req.headers.cookie)) throw new AppError('請先登入', 401);
    if (path === '/api/logout' && mutating) return json(200, { ok: true }, { 'Set-Cookie': auth.logout(secure) });

    for (const route of table) {
      const m = route.method === req.method && route.re.exec(path);
      if (!m) continue;
      const ctx = { path, id: Number(m[1]), query: parseQuery(url.searchParams), body };
      const out = mutating ? write(route, ctx, raw, req.headers['idempotency-key']) : route.fn(ctx);
      const attach = (name) => ({ 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' });
      if (out?.csv) return send(200, out.csv, { 'Content-Type': 'text/csv; charset=utf-8', ...attach(`${out.name}-${taipeiDate()}.csv`) });
      if (out?.file) return send(200, out.file, { 'Content-Type': out.type, ...attach(out.name) });
      return json(200, out);
    }
    throw new AppError('找不到', 404);
  }

  return createServer((req, res) => {
    handle(req, res).catch((e) => {
      const known = e instanceof AppError;
      if (!known) console.error(nowIso(), req.method, req.url.split('?')[0], e);
      if (res.headersSent) return res.destroy();
      res.writeHead(known ? e.status : 500, { ...SECURITY, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ error: known ? e.message : '系統出錯，請再試一次' }));
    });
  });
}
