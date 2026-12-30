import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createApp } from './app.js';
import { startSchedule } from './backup.js';
import { openDb } from './db.js';

const { APP_PASSWORD: password = '', DATA_DIR = './data', BACKUP_DIR = './backups', PORT = '3000', TRUST_PROXY, OFFSITE_REMOTE } = process.env;
if (password.length < 8) {
  console.error('Set APP_PASSWORD (at least 8 characters). 請設定 APP_PASSWORD（至少 8 個字元）。');
  process.exit(1);
}
mkdirSync(DATA_DIR, { recursive: true });
const db = openDb(join(DATA_DIR, 'goods.db'));
startSchedule(db, BACKUP_DIR);
const server = createApp({ db, password, backupDir: BACKUP_DIR, offsite: !!OFFSITE_REMOTE, trustProxy: TRUST_PROXY === '1' });
server.listen(Number(PORT), () => console.log(`Listening on ${PORT}`));
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { server.close(() => { db.close(); process.exit(0); }); server.closeIdleConnections(); });
