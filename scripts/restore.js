// Usage: node scripts/restore.js <backup.db>   (the app must be stopped)
import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { VERSION } from '../src/db.js';

const [source] = process.argv.slice(2);
const dir = process.env.DATA_DIR ?? './data';
const target = join(dir, 'goods.db');
const fail = (m) => { console.error(m); process.exit(1); };
if (!source || !existsSync(source)) fail('Backup file not found. 找不到備份檔。');

mkdirSync(dir, { recursive: true });
const tmp = `${target}.restore`;
copyFileSync(source, tmp);
try {
  const db = new DatabaseSync(tmp);
  const { integrity_check: ok } = db.prepare('PRAGMA integrity_check').get();
  const { user_version: version } = db.prepare('PRAGMA user_version').get();
  if (ok !== 'ok' || version < 1 || version > VERSION) throw new Error(`integrity=${ok} version=${version}`);
  const n = (t) => db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;
  console.log(`products ${n('product')}, purchases ${n('purchase_order')}, sales ${n('sale_order')}`);
  db.close();
} catch (e) {
  rmSync(tmp, { force: true });
  fail(`This is not a usable backup; nothing was changed. 備份檔不能用，資料沒有改動。 ${e.message}`);
}
if (existsSync(target)) {
  const old = join(dir, `before-restore-${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
  renameSync(target, old);
  // A leftover journal belongs to the old file and must stay with it.
  if (existsSync(`${target}-journal`)) renameSync(`${target}-journal`, `${old}-journal`);
  console.log(`Previous database kept as 舊資料保留在 ${old}`);
}
renameSync(tmp, target);
console.log('Restored. 已還原。');
