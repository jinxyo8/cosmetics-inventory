// Validation, money and time helpers. Money is integer cents; unit cost is
// integer 1e-4 yuan ("micro" in the PRD), so 1 cent = 100 micro.
export class AppError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export const MAX_CENTS = 1_000_000_000; // 10 million yuan
export const MAX_QTY = 1_000_000;

export function int(v, label, { min = 0, max = MAX_CENTS, optional = false } = {}) {
  if (v === undefined || v === null || v === '') {
    if (optional) return null;
    throw new AppError(`請填寫${label}`);
  }
  if (typeof v !== 'number' || !Number.isSafeInteger(v)) throw new AppError(`${label}格式不正確`);
  if (v < min) throw new AppError(min === 1 ? `${label}必須大於 0` : `${label}不可小於 ${min}`);
  if (v > max) throw new AppError(`${label}數字太大`);
  return v;
}
export const qty = (v, label = '數量') => int(v, label, { min: 1, max: MAX_QTY });
export const cents = (v, label) => int(v ?? 0, label);

export function text(v, label, { optional = false, max = 200 } = {}) {
  if (v !== undefined && v !== null && typeof v !== 'string') throw new AppError(`${label}格式不正確`);
  const s = (v ?? '').trim();
  if (!s && !optional) throw new AppError(`請填寫${label}`);
  if (s.length > max) throw new AppError(`${label}太長`);
  return s;
}
export function oneOf(v, values, label) {
  if (!values.includes(v)) throw new AppError(`請選擇${label}`);
  return v;
}
export function list(v, label) {
  if (!Array.isArray(v) || !v.length) throw new AppError(`請至少加入一項${label}`);
  if (v.length > 200) throw new AppError(`${label}太多，請分開記錄`);
  return v;
}

/**
 * Split `total` across `weights` pro-rata. Shares are floored and the leftover
 * cents go to the largest line (PRD 7.7), spilling over only if `caps` is hit.
 * The shares always sum to exactly `total` and are never negative.
 */
export function apportion(total, weights, { fallback, caps } = {}) {
  if (!weights.length) return [];
  let w = weights;
  let sum = w.reduce((a, b) => a + b, 0);
  if (sum === 0) {
    w = fallback ?? weights.map(() => 1);
    sum = w.reduce((a, b) => a + b, 0);
  }
  const shares = w.map((x) => Number((BigInt(total) * BigInt(x)) / BigInt(sum)));
  let left = total - shares.reduce((a, b) => a + b, 0);
  const order = w.map((_, i) => i).sort((a, b) => w[b] - w[a] || a - b);
  for (const i of order) {
    if (!left) break;
    const add = caps ? Math.min(left, caps[i] - shares[i]) : left;
    shares[i] += add;
    left -= add;
  }
  return shares;
}

export const unitCostMicro = (totalCents, quantity) => Math.round((totalCents * 100) / quantity);
export const microToCents = (micro) => Math.round(micro / 100);

// Asia/Taipei has had a fixed +08:00 offset since 1979.
const OFFSET = 8 * 3600 * 1000;
export const nowIso = () => new Date().toISOString();
export const taipeiDate = (iso = nowIso()) => new Date(Date.parse(iso) + OFFSET).toISOString().slice(0, 10);
export const taipeiDateTime = (iso) => new Date(Date.parse(iso) + OFFSET).toISOString().slice(0, 16).replace('T', ' ');

export function date(v, label = '日期', { allowFuture = false } = {}) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new AppError(`${label}格式不正確`);
  const d = new Date(`${v}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) throw new AppError(`${label}格式不正確`);
  if (!allowFuture && v > taipeiDate()) throw new AppError(`${label}不可以是未來日期`);
  return v;
}
/** Timestamp from the client (must carry a zone); defaults to now. */
export function timestamp(v, label = '時間') {
  if (v === undefined || v === null || v === '') return nowIso();
  if (typeof v !== 'string' || !/(Z|[+-]\d{2}:\d{2})$/.test(v) || Number.isNaN(Date.parse(v))) {
    throw new AppError(`${label}格式不正確`);
  }
  const iso = new Date(v).toISOString();
  if (taipeiDate(iso) > taipeiDate()) throw new AppError(`${label}不可以是未來日期`);
  return iso;
}
/** A date-only event: now if today, otherwise noon Taipei on that day. */
export const dateToIso = (d) => (d === taipeiDate() ? nowIso() : `${d}T04:00:00.000Z`);
/** Half-open UTC range covering Taipei days from..to inclusive. */
export function dayRange(from, to) {
  const start = from ? new Date(Date.parse(`${date(from, '開始日期', { allowFuture: true })}T00:00:00Z`) - OFFSET).toISOString() : '0000';
  const end = to
    ? new Date(Date.parse(`${date(to, '結束日期', { allowFuture: true })}T00:00:00Z`) - OFFSET + 86400000).toISOString()
    : '9999';
  if (start > end) throw new AppError('開始日期不可晚於結束日期');
  return [start, end];
}
