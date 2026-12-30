import { action, api, confirmBox, debounce, empty, errorLine, field, formKey, full, h, input, L, moneyInput, select, seg, sheet, shift, toast, today, toCents, toInt, yuan } from './lib.js';

export function productForm(p, done) {
  const name = input({ value: p?.name ?? '' });
  const spec = input({ value: p?.spec ?? '', placeholder: '例如 50ml、色號 21' });
  const price = moneyInput(p?.estimate_price_cents);
  const low = input({ inputmode: 'numeric', value: p?.low_stock_threshold ?? '', placeholder: '不提醒' });
  const status = seg([['active', '在售'], ['discontinued', '停售']], p?.status ?? 'active', null, '狀態');
  const err = errorLine();
  const key = formKey();
  return h('div.f', { class: 'card' },
    field('商品名稱', name), field('規格（可不填）', spec),
    h('div.grid2', field('預計售價（元）', price), field('剩多少件時提醒', low)),
    p && h('div.f', h('span', '狀態'), status), err,
    action('儲存商品', async () => {
      const body = { name: name.value, spec: spec.value, estimate_price_cents: toCents(price.value), low_stock_threshold: toInt(low.value, '提醒件數'), status: status.value };
      done(await (p ? api('PUT', `/products/${p.product_id}`, body) : api('POST', '/products', body, key)));
    }, 'btn.primary', err));
}

/** Search sheet; resolves to a product, or undefined when closed. */
export function pickProduct({ create = true } = {}) {
  return sheet('選擇商品', (close) => {
    const box = h('div.pick.list');
    const area = h('div.f');
    const q = input({ type: 'search', placeholder: '搜尋名稱或規格', 'aria-label': '搜尋商品', oninput: debounce(() => load().catch((e) => toast(e.message))) });
    let turn = 0;
    const load = async () => {
      const id = ++turn;
      const rows = await api('GET', `/products?status=active&q=${encodeURIComponent(q.value)}`);
      if (id !== turn) return;
      rows.sort((a, b) => (b.stock > 0) - (a.stock > 0));
      box.replaceChildren(...(rows.length ? rows.map((p) => h('button.item', { type: 'button', onclick: () => close(p) },
        h('div.grow', full(p)), h('div.right.num', yuan(p.estimate_price_cents), h('div.small.soft', `庫存 ${p.stock}`)))) : [empty(q.value ? '找不到這個商品' : '還沒有商品，請先新增')]));
    };
    const search = () => area.replaceChildren(...[q, box, create && h('button.btn', { type: 'button', onclick: () => {
      const form = productForm(null, close);
      form.querySelector('input').value = q.value;
      area.replaceChildren(form);
    } }, '＋ 新增商品')].filter(Boolean));
    search();
    load().catch((e) => box.replaceChildren(empty(e.message)));
    return area;
  });
}

/** Dropdown fed by the user's option list, with an inline "add new" entry. */
export function dictSelect(type, options, value) {
  const NEW = '\u0000new';
  const wrap = h('div');
  const draw = (list, v) => {
    const all = v && !list.includes(v) ? [...list, v] : list;
    const s = select([...(v ? [] : [['', '請選擇']]), ...all.map((x) => [x, x]), [NEW, `＋ 新增${L.dict[type]}`]], v, { onchange: async () => {
      if (s.value !== NEW) { wrap.value = s.value; return; }
      const name = await askText(`新增${L.dict[type]}`, '名稱');
      if (!name) return draw(list, wrap.value);
      try {
        const d = await api('POST', '/dict', { dict_type: type, dict_value: name });
        draw(d[type], name.trim());
      } catch (e) { toast(e.message); draw(list, wrap.value); }
    } });
    wrap.value = v ?? '';
    wrap.replaceChildren(field(L.dict[type], s));
  };
  draw(options, value);
  return wrap;
}
export const askText = (title, label, value = '') => sheet(title, (close) => {
  const i = input({ value, onkeydown: (e) => { if (e.key === 'Enter' && !e.isComposing) close(i.value.trim()); } });
  return [field(label, i), h('button.btn.primary', { type: 'button', onclick: () => close(i.value.trim()) }, '確定')];
});

/** Quick ranges plus custom dates. */
export function dateRange(state, onchange, { all = false } = {}) {
  const custom = h('div.grid2');
  const ranges = {
    today: () => [today(), today()],
    week: () => [shift(today(), -((new Date(`${today()}T00:00:00Z`).getUTCDay() + 6) % 7)), today()],
    month: () => [`${today().slice(0, 8)}01`, today()],
    all: () => ['', ''],
  };
  const from = input({ type: 'date', 'aria-label': '開始日期', onchange: () => { state.from = from.value; onchange(); } });
  const to = input({ type: 'date', 'aria-label': '結束日期', onchange: () => { state.to = to.value; onchange(); } });
  const set = (k, fire = true) => {
    state.range = k;
    if (ranges[k]) { [state.from, state.to] = ranges[k](); custom.replaceChildren(); } else { from.value = state.from; to.value = state.to; custom.replaceChildren(field('由', from), field('到', to)); }
    if (fire) onchange();
  };
  const control = seg([['today', '今天'], ['week', '本週'], ['month', '本月'], ...(all ? [['all', '全部']] : []), ['custom', '自訂']], state.range, set, '日期範圍');
  set(state.range, false);
  return h('div.f', control, custom);
}

export function productFilter(state, onchange) {
  const b = h('button.btn', { type: 'button', onclick: async () => {
    if (state.product) state.product = null;
    else { const p = await pickProduct({ create: false }); if (!p) return; state.product = p; }
    draw(); onchange();
  } });
  const draw = () => { b.textContent = state.product ? `${full(state.product)} ✕` : '選商品'; };
  draw();
  return b;
}

export async function removeConfirmed(title, text, yes, fn) {
  if (!(await confirmBox(title, text, yes))) return false;
  await fn();
  return true;
}
