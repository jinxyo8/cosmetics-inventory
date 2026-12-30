import { action, api, csvLink, dl, dt, empty, errorLine, field, full, h, input, L, link, pct, profitClass, qs, seg, setExpired, stat, toast, top, yuan } from './lib.js';
import { purchaseDetail, purchaseForm, purchaseList } from './purchases.js';
import { repay, repayments } from './repay.js';
import { returnsList, saleDetail, salesList, sell } from './sales.js';
import { askText, dateRange, removeConfirmed } from './shared.js';
import { logs, productEdit, products, stockDetail, stockList } from './stock.js';

async function home() {
  const d = await api('GET', '/home');
  const t = d.today;
  return [top('貨品帳本', null, link('#/settings', '設定')),
    d.backup.warnings.map((w) => h('p.notice', w)),
    h('div.row', link('#/sell', '記一筆銷售', 'btn.primary.big'), link('#/buy', '記進貨', 'btn.big')),
    h('div.card', h('h2', '今天'), h('div.stats', stat('毛利', yuan(t.profit_cents), '.main'), stat('營業額', yuan(t.revenue_cents), '.main')), h('p.small.soft', `賣出 ${t.units} 件 · 毛利率 ${pct(t.margin)}`)),
    h('div.card', h('h2', '本月'), h('div.stats', stat('毛利', yuan(d.month.profit_cents)), stat('營業額', yuan(d.month.revenue_cents)), stat('賣出', `${d.month.units} 件`))),
    h('div.card', h('h2', '現有庫存'), h('div.stats', stat('庫存價值', yuan(t.inventory.value_cents)), stat('可賣數量', `${t.inventory.normal} 件`), stat('預計利潤', yuan(t.inventory.est_profit_cents)))),
    d.owed.length > 0 && [h('h2', '還沒還的貨款'), h('div.list', d.owed.map((p) => h('a.item', { href: '#/repay' }, h('div.grow', p.payer), h('div.right.num', yuan(p.owed_cents)))))],
    d.low.length > 0 && [h('h2', `快沒貨（${d.low.length}）`), h('div.list', d.low.map((p) => h('a.item', { href: `#/stock/${p.product_id}` }, h('div.grow', full(p)), h('div.right.num', `剩 ${p.normal} 件`))))]];
}

function reports() {
  const state = { range: 'month', view: 'product' };
  const cards = h('div.f');
  const body = h('div');
  const csv = h('span');
  const cell = (l, v, cls = '') => h('td', { 'data-l': l, class: cls }, v);
  const first = {
    product: (r) => h('td', h('a', { href: `#/stock/${r.product_id}` }, full(r))),
    order: (r) => h('td', h('a', { href: `#/sales/${r.sale_id}` }, `#${r.sale_id}`), h('span.small.soft', `　${dt(r.sale_time)} `), r.has_return > 0 && h('span.tag', r.has_sale ? '有退貨' : '只有退貨')),
    date: (r) => h('td', r.day),
  };
  let turn = 0;
  const reload = async () => {
    const id = ++turn;
    const range = { from: state.from, to: state.to };
    csv.replaceChildren(csvLink(`/reports/${state.view}`, range));
    try {
      const [s, rows] = await Promise.all([api('GET', `/reports/summary?${qs(range)}`), api('GET', `/reports/${state.view}?${qs(range)}`)]);
      if (id !== turn) return;
      const inv = s.inventory;
      cards.replaceChildren(h('div.card', h('div.stats', stat('毛利', yuan(s.profit_cents), '.main'), stat('營業額', yuan(s.revenue_cents), '.main')),
        h('div.stats', stat('成本', yuan(s.cost_cents)), stat('毛利率', pct(s.margin)), stat('賣出（扣退貨）', `${s.units} 件`)),
        s.purchase_return_gain_cents !== 0 && h('p.small.soft', `退貨給供應商的損益 ${yuan(s.purchase_return_gain_cents)}（另計，不在毛利內）`)));
      stock.replaceChildren(h('h2', '現在的庫存'), h('div.stats', stat('可賣數量', `${inv.normal} 件`), stat('庫存價值', yuan(inv.value_cents)), stat('快沒貨', `${inv.low_stock_count} 種`)), h('p.small.soft', `贈品 ${inv.gift} · 試用裝 ${inv.trial} · 展示樣品 ${inv.sample} · 損壞 ${inv.damaged}`));
      body.replaceChildren(rows.length ? h('table', h('thead', h('tr', ['', '件數', '營業額', '成本', '毛利', '毛利率'].map((x) => h('th', x)))), h('tbody', rows.map((r) => h('tr', first[state.view](r), cell('件數', r.units), cell('營業額', yuan(r.revenue_cents)), cell('成本', yuan(r.cost_cents)), cell('毛利', yuan(r.profit_cents), profitClass(r.profit_cents)), cell('毛利率', pct(r.margin)))))) : h('div.list', empty('這段時間沒有記錄')));
    } catch (e) { toast(e.message); }
  };
  const stock = h('div.card');
  const range = dateRange(state, reload);
  reload();
  return [top('報表', null, csv), range, cards, seg([['product', '按商品'], ['order', '按訂單'], ['date', '按日期']], 'product', (v) => { state.view = v; reload(); }, '檢視'), body, stock];
}

async function settings({ reload }) {
  const [dict, b] = await Promise.all([api('GET', '/dict'), api('GET', '/backup/status')]);
  return [top('設定', '#/'),
    Object.entries(L.dict).map(([type, name]) => h('div.card', h('div.row', h('h2.grow', name), h('button.btn', { type: 'button', onclick: async () => {
      const v = await askText(`新增${name}`, '名稱');
      if (v) await api('POST', '/dict', { dict_type: type, dict_value: v }).then(reload, (e) => toast(e.message));
    } }, '＋ 新增')), dict[type].length ? h('div.row.wrap', dict[type].map((v) => h('button.btn', { type: 'button', 'aria-label': `移除 ${v}`, onclick: async () => {
      if (await removeConfirmed(`移除「${v}」？`, '以前的進貨單不受影響，只是以後不會再出現在選單。', '移除', () => api('DELETE', '/dict', { dict_type: type, dict_value: v }))) reload();
    } }, `${v} ✕`))) : h('p.small.soft', '還沒有選項'))),
    h('div.card', h('h2', '備份'), b.warnings.map((w) => h('p.notice', w)), dl(['伺服器自動備份', b.last_backup ? dt(b.last_backup) : '還沒有'], ['上傳到雲端', b.last_upload ? dt(b.last_upload) : '還沒有'], ['硬碟剩餘', pct(b.disk_free)]),
      h('div.row.wrap', h('a.btn', { href: 'api/export.db', download: '' }, '下載資料庫（可還原）'), h('a.btn', { href: 'api/export.json', download: '' }, '匯出全部資料 JSON'))),
    h('div', action('登出', async () => { await api('POST', '/logout'); login(); }, 'btn'))];
}

const ROUTES = [
  [/^\/$/, home, '/'], [/^\/sell$/, sell, '/sales'], [/^\/sales$/, salesList, '/sales'], [/^\/sales\/(\d+)$/, saleDetail, '/sales'], [/^\/returns$/, returnsList, '/sales'], [/^\/repay$/, repay, '/sales'], [/^\/repayments$/, repayments, '/sales'],
  [/^\/buy$/, purchaseForm, '/purchases'], [/^\/purchases$/, purchaseList, '/purchases'], [/^\/purchases\/(\d+)$/, purchaseDetail, '/purchases'], [/^\/purchases\/(\d+)\/edit$/, purchaseForm, '/purchases'],
  [/^\/stock$/, stockList, '/stock'], [/^\/stock\/(\d+)$/, stockDetail, '/stock'], [/^\/logs$/, logs, '/stock'], [/^\/products$/, products, '/stock'], [/^\/products\/new$/, productEdit, '/stock'], [/^\/products\/(\d+)$/, productEdit, '/stock'],
  [/^\/reports$/, reports, '/reports'], [/^\/settings$/, settings, '/'],
];
const ICONS = { '/': 'M3 11 12 4l9 7v9h-6v-6H9v6H3z', '/sales': 'M4 7h16l-1.5 13h-13zM8 7a4 4 0 0 1 8 0', '/purchases': 'M12 3v11m-4-4 4 4 4-4M4 15v5h16v-5', '/stock': 'M4 8l8-4 8 4v8l-8 4-8-4zM4 8l8 4 8-4M12 12v8', '/reports': 'M5 20V11M12 20V4M19 20v-6' };
function icon(d) {
  const ns = 'http://www.w3.org/2000/svg';
  const s = document.createElementNS(ns, 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linejoin': 'round', 'stroke-linecap': 'round', 'aria-hidden': 'true' })) s.setAttribute(k, v);
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', d);
  s.append(p);
  return s;
}

const app = document.getElementById('app');
const go = (hash) => { if (location.hash === hash) render(); else location.hash = hash; };
let turn = 0;
async function render() {
  const id = ++turn;
  document.querySelectorAll('dialog').forEach((d) => d.close());
  const [path, search = ''] = (location.hash.slice(1) || '/').split('?');
  const hit = ROUTES.find(([re]) => re.test(path)) ?? ROUTES[0];
  const ctx = { id: path.match(hit[0])?.[1], query: new URLSearchParams(search), go, reload: render };
  let out;
  try { out = await hit[1](ctx); } catch (e) {
    out = [top('出了點問題', '#/'), h('p', e.message), h('div', h('button.btn', { type: 'button', onclick: render }, '再試一次'))];
  }
  if (id !== turn || signedOut) return;
  const body = out.body ?? out;
  const nav = h('nav', { 'aria-label': '主選單' }, [['/', '首頁'], ['/sales', '銷售'], ['/purchases', '進貨'], ['/stock', '庫存'], ['/reports', '報表']].map(([p, t]) => h('a', { href: `#${p}`, class: hit[2] === p ? 'on' : '', 'aria-current': hit[2] === p ? 'page' : null }, icon(ICONS[p]), t)));
  const y = app.dataset.path === path ? scrollY : 0;
  app.dataset.path = path;
  app.replaceChildren(h('div', { id: 'shell' }, h('main', { class: out.bar ? 'with-bar' : '' }, body), out.bar, nav));
  scrollTo(0, y);
}

let signedOut = false;
function login() {
  signedOut = true;
  document.querySelectorAll('dialog').forEach((d) => d.close());
  const pw = input({ type: 'password', name: 'password', autocomplete: 'current-password' });
  const err = errorLine();
  const btn = action('登入', async () => { await api('POST', '/login', { password: pw.value }); signedOut = false; render(); }, 'btn.primary', err);
  app.replaceChildren(h('form.login', { onsubmit: (e) => { e.preventDefault(); btn.click(); } }, h('img', { src: 'icon.svg', alt: '' }), h('h1', '貨品帳本'), field('密碼', pw), err, btn));
  pw.focus();
}
setExpired(login);
addEventListener('hashchange', render);
render();
