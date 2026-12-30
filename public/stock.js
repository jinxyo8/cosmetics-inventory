import { action, api, csvLink, debounce, dl, dt, empty, errorLine, field, formKey, full, h, input, L, link, paged, qs, seg, select, sheet, stat, stepper, toast, toInt, top, unitCost, yuan } from './lib.js';
import { dateRange, productFilter, productForm, removeConfirmed } from './shared.js';

const CATS = Object.entries(L.category);

export function stockList({ query }) {
  const state = { q: '', category: '', view: 'product', low: query.get('low') ?? '' };
  const box = h('div.list');
  const totals = h('div.card');
  const csv = h('span');
  let turn = 0;
  const reload = async () => {
    const id = ++turn;
    const path = state.view === 'product' ? '/inventory' : '/batches';
    const params = { q: state.q, category: state.category, ...(state.view === 'product' && { low: state.low }) };
    csv.replaceChildren(csvLink(path, params));
    try {
      const [rows, s] = await Promise.all([api('GET', `${path}?${qs(params)}`), api('GET', '/reports/summary')]);
      if (id !== turn) return;
      const t = s.inventory;
      totals.replaceChildren(h('div.stats', stat('可賣數量', `${t.normal} 件`), stat('庫存價值', yuan(t.value_cents)), stat('預計利潤', yuan(t.est_profit_cents))),
        h('p.small.soft', `贈品 ${t.gift} · 試用裝 ${t.trial} · 展示樣品 ${t.sample} · 損壞 ${t.damaged}（不計入價值）`));
      const others = (r) => CATS.slice(1).filter(([k]) => r[k] > 0).map(([k, n]) => `${n} ${r[k]}`).join(' · ');
      box.replaceChildren(...(rows.length ? rows.map((r) => h('a.item', { href: `#/stock/${r.product_id}` }, state.view === 'product'
        ? [h('div.grow', full(r), r.low && [' ', h('span.tag.alert', '快沒貨')], r.status === 'discontinued' && [' ', h('span.tag', '停售')], h('div.small.soft', `價值 ${yuan(r.value_cents)} · 預計利潤 ${yuan(r.est_profit_cents)}`), others(r) && h('div.small.soft', others(r))), h('div.right.num.strong', `${r.normal} 件`)]
        : [h('div.grow', full(r), h('div.small.soft', `${r.batch_no} · ${L.category[r.category]} · ${dt(r.received_at).slice(0, 10)} 到貨`), h('div.small.soft', `單位成本 ${unitCost(r.unit_cost_micro)} · 價值 ${yuan(r.value_cents)}`)), h('div.right.num.strong', `${r.quantity} 件`)])) : [empty('沒有符合的庫存')]));
    } catch (e) { toast(e.message); }
  };
  const low = h('label.check', h('input', { type: 'checkbox', checked: !!state.low, onchange: (e) => { state.low = e.target.checked ? '1' : ''; reload(); } }), '只看快沒貨的');
  reload();
  return [top('庫存', null, link('#/products', '商品')), totals,
    input({ type: 'search', placeholder: '搜尋商品', 'aria-label': '搜尋商品', oninput: debounce((e) => { state.q = e.target.value; reload(); }) }),
    h('div.grid2', seg([['product', '按商品'], ['batch', '按批次']], 'product', (v) => { state.view = v; low.hidden = v !== 'product'; reload(); }, '檢視'), select([['', '全部類別'], ...CATS], '', { 'aria-label': '類別', onchange: (e) => { state.category = e.target.value; reload(); } })),
    h('div.row.wrap.between', low, h('div.row', csv, link('#/logs', '庫存記錄'))), box];
}

export async function stockDetail({ id, reload }) {
  const { product: p, batches } = await api('GET', `/products/${id}/stock`);
  const sum = (c) => batches.filter((b) => b.category === c).reduce((a, b) => a + b.quantity, 0);
  const value = batches.reduce((a, b) => a + (b.category === 'normal' ? b.quantity * b.unit_cost_micro : 0), 0);
  const live = batches.filter((b) => b.quantity > 0);
  return [top(full(p), '#/stock', link(`#/products/${id}`, '修改商品')),
    h('div.card', h('div.stats', stat('可賣數量', `${sum('normal')} 件`), stat('庫存價值', unitCost(value)), stat('預計售價', yuan(p.estimate_price_cents))),
      h('p.small.soft', CATS.slice(1).map(([k, n]) => `${n} ${sum(k)}`).join(' · '))),
    h('h2', '批次'), h('div.list', live.length ? live.map((b) => h('div.item', h('div.grow', `${b.batch_no}　${b.quantity} 件`, h('div.small.soft', `${L.category[b.category]} · 單位成本 ${unitCost(b.unit_cost_micro)}`), h('div.small.soft', `${dt(b.received_at).slice(0, 10)} 到貨 · `, h('a', { href: `#/purchases/${b.purchase_id}` }, `進貨單 #${b.purchase_id}`))),
      h('div.row.wrap', h('button.btn', { type: 'button', onclick: async () => { if (await moveSheet(p, b)) reload(); } }, '轉類別'), h('button.btn', { type: 'button', onclick: async () => { if (await adjustSheet(p, b)) reload(); } }, '調整')))) : empty('目前沒有庫存')),
    link(`#/logs?product=${id}`, '看這個商品的庫存記錄')];
}

function moveSheet(p, b) {
  return sheet(`轉類別：${full(p)}`, (close) => {
    const to = select(CATS.filter(([k]) => k !== b.category), b.category === 'normal' ? 'gift' : 'normal');
    const n = stepper(1);
    const reason = input({ placeholder: b.category === 'damaged' ? '必填' : '可不填' });
    const err = errorLine();
    const key = formKey();
    return [h('p.small.soft', `批次 ${b.batch_no}，目前是${L.category[b.category]}，剩 ${b.quantity} 件。只有「正常」可以賣和計入庫存價值。`), h('div.grid2', field('轉成', to), h('div.f', h('span', '數量'), n.el)), field('原因／備註', reason), err,
      action('確認', async () => { await api('POST', '/transfer', { batch_id: b.batch_id, to_category: to.value, quantity: n.value, reason: reason.value }, key); toast('已更新庫存'); close(true); }, 'btn.primary', err)];
  });
}
function adjustSheet(p, b) {
  return sheet(`調整數量：${full(p)}`, (close) => {
    const n = input({ inputmode: 'numeric', value: b.quantity });
    const reason = input({ placeholder: '例如：盤點少了、贈品送出' });
    const err = errorLine();
    const key = formKey();
    return [h('p.small.soft', `批次 ${b.batch_no}（${L.category[b.category]}），系統記錄 ${b.quantity} 件。`), field('實際數量', n), field('原因（必填）', reason), err,
      action('確認調整', async () => {
        const real = toInt(n.value, '實際數量');
        if (real === null || real < 0) throw new Error('請填寫實際數量');
        await api('POST', '/adjust', { batch_id: b.batch_id, delta: real - b.quantity, reason: reason.value }, key);
        toast('已更新庫存');
        close(true);
      }, 'btn.primary', err)];
  });
}

export async function logs({ query }) {
  const pid = query.get('product');
  const state = { range: pid ? 'all' : 'month', type: '', product: pid ? (await api('GET', `/products/${pid}/stock`)).product : null };
  const csv = h('span');
  const params = () => ({ from: state.from, to: state.to, type: state.type, product_id: state.product?.product_id });
  const doc = { purchase: 'purchases', sale: 'sales' };
  const list = paged((p) => api('GET', `/logs?${qs({ ...params(), ...p })}`), (l) => h('div.item', h('div.grow', full(l), h('div.small.soft', `${dt(l.operated_at)} · ${L.log[l.change_type]} · ${l.batch_no}（${L.category[l.category]}）`),
    h('div.small.soft', `單位成本 ${unitCost(l.unit_cost_micro)}`, doc[l.ref_type] && [' · ', h('a', { href: `#/${doc[l.ref_type]}/${l.ref_id}` }, `單號 #${l.ref_id}`)], l.reason && ` · ${l.reason}`)),
  h('div.right.num.strong', { class: `right num strong ${l.quantity < 0 ? 'bad' : 'good'}` }, l.quantity > 0 ? `+${l.quantity}` : `−${-l.quantity}`)), '這段時間沒有庫存變動');
  const reload = () => { csv.replaceChildren(csvLink('/logs', params())); return list.reload().catch((e) => toast(e.message)); };
  const range = dateRange(state, reload, { all: true });
  reload();
  return [top('庫存記錄', pid ? `#/stock/${pid}` : '#/stock', csv), range, h('div.row', h('div.grow', select([['', '全部類型'], ...Object.entries(L.log)], '', { 'aria-label': '類型', onchange: (e) => { state.type = e.target.value; reload(); } })), productFilter(state, reload)), list.el];
}

export function products() {
  const box = h('div.list');
  const load = async (q = '') => {
    const rows = await api('GET', `/products?q=${encodeURIComponent(q)}`);
    box.replaceChildren(...(rows.length ? rows.map((p) => h('a.item', { href: `#/products/${p.product_id}` }, h('div.grow', full(p), p.status === 'discontinued' && [' ', h('span.tag', '停售')], h('div.small.soft', `庫存 ${p.stock} 件`)), h('div.right.num', yuan(p.estimate_price_cents)))) : [empty('沒有商品')]));
  };
  load().catch((e) => toast(e.message));
  return [top('商品', '#/stock', link('#/products/new', '＋ 新增', 'btn.primary')), input({ type: 'search', placeholder: '搜尋名稱或規格', 'aria-label': '搜尋商品', oninput: debounce((e) => load(e.target.value).catch((x) => toast(x.message))) }), box];
}
export async function productEdit({ id, go }) {
  const p = id ? (await api('GET', `/products/${id}/stock`)).product : null;
  return [top(p ? '修改商品' : '新增商品', p ? `#/stock/${id}` : '#/products'), productForm(p, (r) => { toast('已儲存'); go(p ? `#/stock/${r.product_id}` : '#/products'); }),
    p && h('p.small.soft', '修改名稱或預計售價，不會改變以前的銷售記錄。'),
    p && h('div', action('刪除商品', async () => { if (await removeConfirmed('刪除這個商品？', '有進貨或銷售記錄的商品不能刪除，請改為「停售」。', '刪除', () => api('DELETE', `/products/${id}`))) { toast('已刪除'); go('#/products'); } }, 'btn.danger'))];
}
