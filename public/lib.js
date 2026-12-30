// DOM builder: strings become text nodes, so user data is never parsed as HTML.
export function h(tag, props, ...kids) {
  const [name, ...cls] = tag.split('.');
  const el = document.createElement(name || 'div');
  if (cls.length) el.className = cls.join(' ');
  if (props && (typeof props !== 'object' || props instanceof Node || Array.isArray(props))) { kids.unshift(props); props = null; }
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value' || k === 'checked' || k === 'disabled') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(3).filter((x) => x !== null && x !== undefined && x !== false));
  return el;
}

export const L = {
  pay: { wechat: '微信', alipay: '支付寶' },
  category: { normal: '正常', gift: '贈品', trial: '試用裝', sample: '展示樣品', damaged: '損壞' },
  log: { purchase: '進貨', sale: '銷售', sales_return: '客人退貨', purchase_return: '退給供應商', transfer: '轉類別', damage: '報損', adjustment: '調整' },
  purchase: { inbound_pending: '未到齊', completed: '已到貨', returned: '已全部退貨' },
  ret: { sales_return: '客人退貨', purchase_return: '退給供應商' },
  dict: { platform: '平台', account: '購買帳號', payer: '付款人' },
};

const nf = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const yuan = (c) => `${c < 0 ? '−' : ''}¥${nf.format(Math.abs(c) / 100)}`;
export const unitCost = (micro) => `¥${nf.format(Math.round(micro / 100) / 100)}`;
export const pct = (m) => (m === null ? '—' : `${(m * 100).toFixed(1)}%`);
export const full = (p) => (p.spec ? `${p.name} ${p.spec}` : p.name);
export const profitClass = (c) => (c < 0 ? 'bad' : 'good');

const TZ = 8 * 3600_000;
export const today = () => new Date(Date.now() + TZ).toISOString().slice(0, 10);
export const nowLocal = () => new Date(Date.now() + TZ).toISOString().slice(0, 16);
export const dt = (iso) => new Date(Date.parse(iso) + TZ).toISOString().slice(0, 16).replace('T', ' ');
export const shift = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);

/** "12.5" -> 1250 without floating point. Full-width digits from Chinese keyboards are accepted. */
export function toCents(s) {
  const t = String(s).normalize('NFKC').replace(/[,\s¥元]/g, '');
  if (t === '') return null;
  const m = /^(\d{1,8})(?:\.(\d{0,2}))?$/.exec(t);
  if (!m) throw new Error(`金額「${s}」格式不正確，最多兩位小數`);
  return Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
}
export const fromCents = (c) => (c === null || c === undefined ? '' : (c / 100).toFixed(2).replace(/\.00$/, ''));
export function toInt(s, label = '數量') {
  const t = String(s).normalize('NFKC').trim();
  if (t === '') return null;
  if (!/^-?\d{1,7}$/.test(t)) throw new Error(`${label}必須是整數`);
  return Number(t);
}

export const formKey = () => [...crypto.getRandomValues(new Uint8Array(16))].map((x) => x.toString(16).padStart(2, '0')).join('');
let onExpired = () => {};
export const setExpired = (fn) => { onExpired = fn; };
export async function api(method, path, body, key) {
  let res;
  try {
    res = await fetch(`api${path}`, method === 'GET' ? {} : {
      method, headers: { 'Content-Type': 'application/json', ...(key && { 'Idempotency-Key': key }) }, body: JSON.stringify(body ?? {}) });
  } catch { throw new Error('連不上伺服器，請檢查網路再試一次'); }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/login') onExpired();
  if (!res.ok) throw new Error(data.error ?? '系統出錯，請再試一次');
  return data;
}
export const qs = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== '' && v !== null && v !== undefined)).toString();

let timer;
export function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('on');
  clearTimeout(timer);
  timer = setTimeout(() => t.classList.remove('on'), 2600);
}

/** Button that runs an async action once at a time and shows errors next to it. */
export function action(label, fn, cls = 'btn.primary', err) {
  const b = h(`button.${cls}`, { type: 'button', onclick: async () => {
    if (b.disabled) return;
    b.disabled = true;
    if (err) err.textContent = '';
    try { await fn(); } catch (e) { if (err) err.textContent = e.message; else toast(e.message); } finally { b.disabled = false; }
  } }, label);
  return b;
}
export const errorLine = () => h('p.error', { role: 'alert' });

export const field = (label, input) => h('label.f', h('span', label), input);
export const input = (props = {}) => h('input', { type: 'text', autocomplete: 'off', ...props });
export const moneyInput = (cents, props = {}) => input({ inputmode: 'decimal', placeholder: '0', value: fromCents(cents), ...props });
export const select = (options, value, props = {}) => h('select', props, options.map(([v, t]) => {
  const o = h('option', { value: v }, t);
  o.selected = String(v) === String(value ?? '');
  return o;
}));
export function seg(options, value, onchange, label) {
  const el = h('div.seg', { role: 'group', 'aria-label': label });
  el.value = value;
  const draw = () => el.replaceChildren(...options.map(([v, t]) => h('button', { type: 'button', 'aria-pressed': String(v === el.value), onclick: () => { el.value = v; draw(); onchange?.(v); } }, t)));
  draw();
  return el;
}
export function stepper(value, onchange, label = '數量') {
  const i = input({ inputmode: 'numeric', value: String(value), 'aria-label': label, oninput: () => onchange?.() });
  const bump = (d) => () => { let n; try { n = toInt(i.value); } catch { n = 0; } i.value = String(Math.max(1, (n ?? 0) + d)); onchange?.(); };
  return { el: h('div.step', h('button', { type: 'button', 'aria-label': '減一', onclick: bump(-1) }, '−'), i, h('button', { type: 'button', 'aria-label': '加一', onclick: bump(1) }, '+')), input: i, get value() { return toInt(i.value); } };
}

export function sheet(title, build) {
  return new Promise((resolve) => {
    let result;
    const close = (v) => { result = v; d.close(); };
    const d = h('dialog', { 'aria-label': title, onclose: () => { d.remove(); resolve(result); }, onclick: (e) => { if (e.target === d) d.close(); } },
      h('div.sheet', h('div.row', h('h2.grow', title), h('button.btn.plain', { type: 'button', onclick: () => d.close() }, '關閉')), build(close)));
    document.body.append(d);
    d.showModal();
  });
}
export const confirmBox = (title, text, yes, cls = 'btn.primary') => sheet(title, (close) => [h('p', text), h('div.row', h('button.btn.big', { type: 'button', onclick: () => close(false) }, '不要'), h(`button.${cls}.big`, { type: 'button', onclick: () => close(true) }, yes))]);

export const top = (title, back, ...extra) => h('header.top', back && h('a.back', { href: back, 'aria-label': '返回' }, '‹'), h('h1', title), ...extra);
export const stat = (label, value, cls = '') => h(`div.stat${cls}`, h('span', label), h('b', value));
export const dl = (...rows) => h('dl.dl', rows.filter(Boolean).map(([k, v]) => [h('dt', k), h('dd', v)]));
export const empty = (text) => h('div.empty', text);
export const link = (href, text, cls = 'btn') => h(`a.${cls}`, { href }, text);

/** Filterable, paged list. `rowOf` draws one row; `load` receives {limit, offset}. */
export function paged(load, rowOf, emptyText, cls = 'list') {
  const size = 50;
  const box = h('div', { class: cls });
  const more = h('div');
  let run = 0;
  const next = async (offset, id) => {
    const rows = await load({ limit: size, offset });
    if (id !== run) return;
    if (!offset) box.replaceChildren(...(rows.length ? [] : [h('div.list', empty(emptyText))]));
    box.append(...rows.map(rowOf));
    more.replaceChildren(...(rows.length === size ? [action('載入更多', () => next(offset + size, id), 'btn')] : []));
  };
  return { el: h('div', { class: 'f' }, box, more), reload: () => next(0, ++run) };
}
export const csvLink = (path, params) => h('a.btn', { href: `api${path}?${qs({ ...params, format: 'csv' })}`, download: '' }, '匯出 CSV');
export function debounce(fn, ms = 200) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
