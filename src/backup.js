import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statfsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { nowIso, taipeiDate } from './util.js';

const KEEP = 30;
const NAME = /^goods-\d{4}-\d{2}-\d{2}\.db$/;

/** VACUUM INTO writes a consistent standalone copy while the app keeps running. */
export function snapshot(db, target) {
  const tmp = `${target}.tmp`;
  rmSync(tmp, { force: true });
  db.prepare('VACUUM INTO ?').run(tmp);
  renameSync(tmp, target);
  return target;
}

export function nightly(db, dir) {
  mkdirSync(dir, { recursive: true });
  const target = join(dir, `goods-${taipeiDate()}.db`);
  const hour = new Date(Date.now() + 8 * 3600_000).getUTCHours();
  if (existsSync(target) || (hour < 3 && readdirSync(dir).some((f) => NAME.test(f)))) return null;
  snapshot(db, target);
  for (const f of readdirSync(dir).filter((x) => NAME.test(x)).sort().slice(0, -KEEP)) rmSync(join(dir, f));
  return target;
}

export function startSchedule(db, dir) {
  const tick = () => {
    try {
      const made = nightly(db, dir);
      if (made) console.log(nowIso(), 'backup written', made);
    } catch (e) {
      console.error(nowIso(), 'BACKUP FAILED', e);
    }
  };
  tick();
  return setInterval(tick, 10 * 60_000).unref();
}

const mtime = (p) => (existsSync(p) ? statSync(p).mtime.toISOString() : null);
export function status(dir, offsite) {
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => NAME.test(f)).sort() : [];
  const last = files.length ? mtime(join(dir, files.at(-1))) : null;
  const uploaded = mtime(join(dir, '.last-upload'));
  const fs = statfsSync(existsSync(dir) ? dir : '.');
  const free = fs.bavail / fs.blocks;
  const stale = (t) => !t || Date.now() - Date.parse(t) > 50 * 3600_000;
  const warnings = [];
  if (stale(last)) warnings.push('超過兩天沒有自動備份，請檢查伺服器');
  if (offsite && stale(uploaded)) warnings.push('備份超過兩天沒有上傳到雲端，請檢查設定');
  if (!offsite) warnings.push('還沒設定雲端備份，伺服器出事資料會全部不見');
  if (free < 0.1) warnings.push(`伺服器硬碟快滿了，只剩 ${Math.round(free * 100)}%`);
  return { last_backup: last, last_upload: uploaded, offsite, disk_free: free, warnings };
}
