import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createApp } from '../src/app.js';
import { nightly } from '../src/backup.js';
import { openDb } from '../src/db.js';

let server; let base; let cookie; let db;
const dir = mkdtempSync(join(tmpdir(), 'goods-'));
before(async () => {
  db = openDb(':memory:');
  server = createApp({ db, password: 'correct horse', backupDir: dir, trustProxy: true });
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());
const call = (method, path, body, headers = {}) => fetch(base + path, { method, headers: { 'content-type': 'application/json', cookie: cookie ?? '', ...headers }, body: body && JSON.stringify(body) });

test('nothing but the login works without the password', async () => {
  for (const p of ['/api/home', '/api/export.json', '/api/export.db', '/api/sales', '/api/nope']) assert.equal((await call('GET', p)).status, 401, p);
  assert.equal((await call('POST', '/api/products', { name: 'x' })).status, 401);
  assert.equal((await call('GET', '/api/home', null, { cookie: 'session=9999999999999.forged' })).status, 401);
  assert.equal((await call('GET', '/../src/db.js')).status, 404);
  assert.equal((await call('GET', '/%2e%2e/package.json')).status, 404);
  const bad = { 'x-forwarded-for': '9.9.9.9' };
  for (let i = 0; i < 10; i++) assert.equal((await call('POST', '/api/login', { password: 'no' }, bad)).status, 401);
  assert.equal((await call('POST', '/api/login', { password: 'correct horse' }, bad)).status, 429);
  const res = await call('POST', '/api/login', { password: 'correct horse' }, { 'x-forwarded-proto': 'https' });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('set-cookie'), /HttpOnly; SameSite=Strict; Max-Age=\d+; Secure/);
  [cookie] = res.headers.get('set-cookie').split(';');
  assert.equal((await call('GET', '/api/home')).status, 200);
});

test('a retried save is recorded once', async () => {
  const p = await (await call('POST', '/api/products', { name: '=cmd,"x"', estimate_price_cents: 1000 })).json();
  const body = { order_date: '2026-01-01', platform: '淘寶', account: 'a', payer: 'b', lines: [{ product_id: p.product_id, quantity: 5, line_total_cents: 500 }] };
  const h = { 'idempotency-key': 'k1' };
  const one = await (await call('POST', '/api/purchases', body, h)).json();
  const two = await (await call('POST', '/api/purchases', body, h)).json();
  assert.equal(one.purchase_id, two.purchase_id);
  assert.equal((await (await call('GET', '/api/purchases')).json()).length, 1);
});

test('CSV opens in Excel, filters apply, bad input is rejected', async () => {
  const res = await call('GET', '/api/inventory?format=csv');
  const bytes = Buffer.from(await res.arrayBuffer());
  assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  assert.match(bytes.toString(), /"'=cmd,""x"""/);
  assert.equal((await (await call('GET', '/api/purchases?platform=x')).json()).length, 0);
  for (const v of ['report-product', 'report-order', 'report-date']) assert.equal((await call('GET', `/api/reports/${v.slice(7)}?format=csv&from=2026-01-01&to=2026-12-31`)).status, 200);
  for (const v of ['sales', 'purchases', 'payables', 'repayments', 'returns', 'batches', 'logs']) assert.equal((await call('GET', `/api/${v}?format=csv`)).status, 200, v);
  assert.equal((await call('GET', '/api/sales?from=garbage')).status, 400);
  assert.equal((await call('GET', '/api/logs?limit=abc')).status, 400);
  assert.equal((await call('POST', '/api/products', { name: 'z', estimate_price_cents: 1.5 })).status, 400);
  assert.equal((await call('POST', '/api/products', { name: 5, estimate_price_cents: 1 })).status, 400);
});

test('full export and nightly backup', async () => {
  const j = await (await call('GET', '/api/export.json')).json();
  assert.equal(j.tables.purchase_order.length, 1);
  assert.equal(j.tables.meta, undefined);
  const raw = Buffer.from(await (await call('GET', '/api/export.db')).arrayBuffer());
  assert.equal(raw.subarray(0, 15).toString(), 'SQLite format 3');
  assert.ok(nightly(db, dir));
  assert.equal(nightly(db, dir), null);
  assert.ok((await (await call('GET', '/api/backup/status')).json()).last_backup);
});
