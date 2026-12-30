// Runs the real API code inside the page. Only the transport, login and storage differ from the server.
import { openDb, tx } from '../src/db.js';
import { createRoutes, findRoute, parseQuery } from '../src/routes.js';
import { AppError, nowIso, taipeiDate } from '../src/util.js';
import { seed } from './seed.js';

const KEY = 'goods-demo-v1';
const toText = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192)); return btoa(s); };
const toBytes = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

function load() {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved) return openDb(toBytes(saved));
  } catch (e) { console.warn('Saved demo data could not be read; starting again', e); }
  const fresh = openDb(':memory:');
  tx(fresh, () => seed(fresh));
  return fresh;
}
const db = load();
// Untouched sample data is rebuilt on each visit so its dates stay recent.
const save = () => { try { localStorage.setItem(KEY, toText(db.bytes())); } catch { /* private mode: lasts until reload */ } };

const routes = createRoutes(db, {
  backupStatus: () => ({ last_backup: nowIso(), last_upload: nowIso(), offsite: true, disk_free: 0.8, warnings: [] }),
  extra: (on) => on('GET', '/export.db', () => ({ file: db.bytes(), name: `goods-${taipeiDate()}.db`, type: 'application/vnd.sqlite3' })),
});
const done = new Map();

function call(method, url, body, key) {
  const { pathname, searchParams } = new URL(url, 'http://demo/');
  if (pathname === '/api/login' || pathname === '/api/logout') return { ok: true };
  const { route, id } = findRoute(routes, method, pathname);
  const ctx = { path: pathname, id, query: parseQuery(searchParams), body: JSON.parse(body ?? '{}') };
  if (method === 'GET') return route.fn(ctx);
  const once = key && `${pathname}\n${key}\n${body}`;
  if (done.has(once)) return done.get(once);
  const out = tx(db, () => route.fn(ctx));
  if (once) done.set(once, out);
  if (!pathname.endsWith('/preview')) save();
  return out;
}

const realFetch = window.fetch.bind(window);
window.fetch = async (url, options = {}) => {
  if (typeof url !== 'string' || !url.startsWith('api/')) return realFetch(url, options);
  const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
  try {
    return json(call(options.method ?? 'GET', url, options.body, options.headers?.['Idempotency-Key']));
  } catch (e) {
    if (e instanceof AppError) return json({ error: e.message }, e.status);
    console.error(e);
    return json({ error: '系統出錯，請再試一次' }, 500);
  }
};

document.addEventListener('click', (e) => {
  const a = e.target.closest?.('a[href^="api/"]');
  if (!a) return;
  e.preventDefault();
  const out = call('GET', a.getAttribute('href'));
  const file = out.csv ? new Blob([out.csv], { type: 'text/csv' }) : new Blob([out.file], { type: out.type });
  const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(file), download: out.name.includes('.') ? out.name : `${out.name}-${taipeiDate()}.csv` });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
});

document.getElementById('demo-reset').addEventListener('click', () => { localStorage.removeItem(KEY); location.hash = '#/'; location.reload(); });
await import('../main.js');
