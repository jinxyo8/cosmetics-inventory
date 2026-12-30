import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { get, run } from './db.js';
import { AppError } from './util.js';

const DAYS = 30;
const sha = (s) => createHash('sha256').update(String(s)).digest();

/** One shared password. Changing it, or the stored secret, signs every device out. */
export function createAuth(db, password) {
  run(db, `INSERT OR IGNORE INTO meta VALUES ('session_secret', ?)`, randomBytes(32).toString('hex'));
  const key = createHmac('sha256', get(db, `SELECT value FROM meta WHERE key = 'session_secret'`).value).update(password).digest();
  const sign = (exp) => createHmac('sha256', key).update(String(exp)).digest('base64url');
  const fails = new Map();
  const cookie = (value, maxAge, secure) => `session=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;

  return {
    login(attempt, ip, secure) {
      const now = Date.now();
      for (const [k, f] of fails) if (f.until < now) fails.delete(k);
      const f = fails.get(ip) ?? { n: 0, until: 0 };
      if (f.n >= 10) throw new AppError('嘗試太多次，請 15 分鐘後再試', 429);
      if (typeof attempt !== 'string' || !timingSafeEqual(sha(attempt), sha(password))) {
        fails.set(ip, { n: f.n + 1, until: now + 15 * 60_000 });
        throw new AppError('密碼不正確', 401);
      }
      fails.delete(ip);
      const exp = now + DAYS * 86400_000;
      return cookie(`${exp}.${sign(exp)}`, DAYS * 86400, secure);
    },
    logout: (secure) => cookie('', 0, secure),
    check(header = '') {
      const m = /(?:^|;\s*)session=(\d+)\.([\w-]+)/.exec(header);
      return !!m && Number(m[1]) > Date.now() && timingSafeEqual(sha(m[2]), sha(sign(m[1])));
    },
  };
}
