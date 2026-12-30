import { action, api, csvLink, debounce, dl, errorLine, field, formKey, fromCents, full, h, input, L, link, moneyInput, nowLocal, paged, qs, seg, select, sheet, stepper, toast, today, toCents, toInt, top, unitCost, yuan } from './lib.js';
import { dateRange, dictSelect, pickProduct, productFilter, removeConfirmed } from './shared.js';
import { returnRow } from './sales.js';

export async function purchaseList() {
  const dict = await api('GET', '/dict');
  const state = { range: 'all', platform: '', account: '', product: null };
  const csv = h('span');
  const params = () => ({ from: state.from, to: state.to, platform: state.platform, account: state.account, product_id: state.product?.product_id });
  const list = paged((p) => api('GET', `/purchases?${qs({ ...params(), ...p })}`), (p) => h('a.item', { href: `#/purchases/${p.purchase_id}` },
    h('div.grow', p.summary, h('div.small.soft', `${p.order_date} · ${p.platform} · ${p.account} · ${p.payer} 付`)),
    h('div.right.num', yuan(p.total_cents), p.status !== 'completed' && h('div', h('span.tag', { class: p.status === 'inbound_pending' ? 'tag alert' : 'tag' }, L.purchase[p.status])))), '沒有進貨記錄');
  const reload = () => { csv.replaceChildren(csvLink('/purchases', params())); return list.reload().catch((e) => toast(e.message)); };
  const range = dateRange(state, reload, { all: true });
  const filter = (k) => select([['', `全部${L.dict[k]}`], ...dict[k].map((x) => [x, x])], '', { 'aria-label': L.dict[k], onchange: (e) => { state[k] = e.target.value; reload(); } });
  reload();
  return [top('進貨', null, link('#/buy', '＋ 記進貨', 'btn.primary')), range, h('div.grid2', filter('platform'), filter('account')), h('div.row.wrap', productFilter(state, reload), csv, link('#/returns', '退貨記錄')), list.el];
}

/** New purchase, or edit when `id` is given. */
export async function purchaseForm({ id, go }) {
  const [dict, old] = await Promise.all([api('GET', '/dict'), id ? api('GET', `/purchases/${id}`) : null]);
  const last = !old && (await api('GET', '/purchases?limit=1'))[0];
  const src = old ?? last ?? {};
  const locked = !!old?.items.some((i) => i.locked);
  const lines = [];
  const key = formKey();
  const box = h('div.f');
  const bar = h('div.grow');
  const err = errorLine();
  const date = input({ type: 'date', value: old?.order_date ?? today(), max: today() });
  const got = input({ type: 'date', max: today() });
  const platform = dictSelect('platform', dict.platform, src.platform);
  const account = dictSelect('account', dict.account, src.account);
  const payer = dictSelect('payer', dict.payer, src.payer);
  const freight = moneyInput(old?.freight_mode === 'order' ? old.freight_cents || null : null, { oninput: () => total(), disabled: locked });
  const freightField = field('整單運費（元，按金額分攤）', freight);
  const mode = seg([['order', '整單一起算'], ['line', '每項分開填']], old?.freight_mode ?? 'order', () => { sync(); total(); }, '運費');
  if (locked) mode.querySelectorAll('button').forEach((b) => { b.disabled = true; });
  const sync = () => { freightField.hidden = mode.value === 'line'; lines.forEach((l) => { l.freightField.hidden = mode.value === 'order'; }); };
  const total = debounce(() => {
    try {
      const sum = lines.reduce((a, l) => a + (toCents(l.total.value) ?? 0) + (mode.value === 'line' ? toCents(l.freight.value) ?? 0 : 0), 0) + (mode.value === 'order' ? toCents(freight.value) ?? 0 : 0);
      bar.replaceChildren(h('span.soft.small', '合計'), h('div.strong.num', yuan(sum)));
      err.textContent = '';
    } catch (e) { err.textContent = e.message; }
  }, 100);

  function addLine(product, item) {
    const l = { product, item, qty: stepper(item?.quantity ?? 1, total), total: moneyInput(item?.line_total_cents, { oninput: total, disabled: item?.locked }),
      freight: moneyInput(item && old.freight_mode === 'line' ? item.allocated_freight_cents : null, { oninput: total, disabled: item?.locked }),
      got: input({ inputmode: 'numeric', placeholder: '全部' }) };
    l.freightField = field('這項的運費（元）', l.freight);
    l.el = h('div.card', h('div.row', h('h2.grow', full(product), h('div.small.soft', `預計售價 ${yuan(product.estimate_price_cents)}`)),
      h('button.btn.plain', { type: 'button', 'aria-label': `移除 ${full(product)}`, onclick: () => { lines.splice(lines.indexOf(l), 1); l.el.remove(); total(); } }, '移除')),
    h('div.grid2', h('div.f', h('span', '購買數量'), l.qty.el), field('這項總價（元）', l.total), l.freightField, !item && field('已到貨幾件（沒填＝全部）', l.got)),
    item?.locked && h('p.small.soft', `已有貨品賣出，單位成本鎖定在 ${unitCost(item.unit_cost_micro)}，只能改數量。`));
    lines.push(l);
    box.append(l.el);
    sync();
    total();
  }
  const add = async () => { const p = await pickProduct(); if (p) addLine(p); };
  old?.items.forEach((i) => addLine(i, i));
  sync();
  total();
  const save = action('儲存', async () => {
    const body = { order_date: date.value, received_date: got.value || null, platform: platform.value, account: account.value, payer: payer.value, freight_mode: mode.value, freight_cents: toCents(freight.value),
      lines: lines.map((l) => ({ item_id: l.item?.item_id, product_id: l.product.product_id, quantity: l.qty.value, line_total_cents: toCents(l.total.value),
        freight_cents: mode.value === 'line' ? toCents(l.freight.value) : 0, received_quantity: l.item ? undefined : toInt(l.got.value, '到貨數量') ?? undefined })) };
    const p = await (old ? api('PUT', `/purchases/${id}`, body) : api('POST', '/purchases', body, key));
    toast('進貨已儲存');
    go(`#/purchases/${p.purchase_id}`);
  }, 'btn.primary.big', err);
  return { bar: h('div.bar', h('div', bar, save)), body: [top(old ? `修改進貨單 #${id}` : '記進貨', old ? `#/purchases/${id}` : '#/purchases'), box, action('＋ 加商品', add, 'btn'),
    h('div.card', h('div.f', h('span', '運費／雜費'), mode), freightField, locked && h('p.small.soft', '這張單已有貨品賣出，運費不能再改。')),
    h('div.card', h('div.grid2', field('訂單日期', date), !old && field('到貨日期（沒填＝訂單日期）', got), platform, account, payer)), err] };
}

export async function purchaseDetail({ id, go, reload }) {
  const p = await api('GET', `/purchases/${id}`);
  const pending = p.items.filter((i) => i.received_quantity < i.quantity);
  return [top(`進貨單 #${id}`, '#/purchases', h('span.tag', { class: p.status === 'inbound_pending' ? 'tag alert' : 'tag' }, L.purchase[p.status])),
    h('div.card', dl(['訂單日期', p.order_date], ['平台', p.platform], ['購買帳號', p.account], ['付款人', p.payer], ['運費', yuan(p.freight_cents)], ['總額', h('strong', yuan(p.total_cents))]),
      h('div.row.wrap', pending.length > 0 && h('button.btn.primary', { type: 'button', onclick: async () => { if (await receiveSheet(p, pending)) reload(); } }, '登記到貨'), link(`#/purchases/${id}/edit`, '修改'))),
    h('h2', '商品'),
    p.items.map((i) => h('div.card', h('div.row', h('h2.grow', full(i)), i.locked && h('span.tag', '成本已鎖定')),
      dl(['數量', `${i.quantity} 件${i.received_quantity < i.quantity ? `（已到 ${i.received_quantity}）` : ''}`], ['商品總價', yuan(i.line_total_cents)], i.allocated_freight_cents > 0 && ['分攤運費', yuan(i.allocated_freight_cents)], ['單位成本', unitCost(i.unit_cost_micro)], ['預計利潤', yuan(i.est_profit_cents)]),
      i.batches.some((b) => b.quantity > 0) && h('div.list', i.batches.filter((b) => b.quantity > 0).map((b) => h('div.item', h('div.grow', b.batch_no, h('div.small.soft', `${L.category[b.category]} · 剩 ${b.quantity} 件`)),
        h('button.btn', { type: 'button', onclick: async () => { if (await purchaseReturn(p, i, b)) reload(); } }, '退給供應商')))))),
    p.returns.length > 0 && [h('h2', '退貨'), h('div.list', p.returns.map((r) => returnRow(r, reload)))],
    h('div', action('刪除這張單', async () => {
      if (await removeConfirmed('刪除這張進貨單？', '只用在記錯的時候，刪除後不能復原。已有銷售或庫存變動的單不能刪除。', '刪除', () => api('DELETE', `/purchases/${id}`))) { toast('已刪除'); go('#/purchases'); }
    }, 'btn.danger'))];
}

function receiveSheet(p, pending) {
  return sheet('登記到貨', (close) => {
    const rows = pending.map((i) => ({ i, left: i.quantity - i.received_quantity, n: input({ inputmode: 'numeric', value: i.quantity - i.received_quantity }) }));
    const day = input({ type: 'date', value: today(), max: today() });
    const err = errorLine();
    const key = formKey();
    return [rows.map((r) => field(`${full(r.i)}（未到 ${r.left} 件）`, r.n)), field('到貨日期', day), err,
      action('確認到貨', async () => {
        await api('POST', `/purchases/${p.purchase_id}/receive`, { received_date: day.value, lines: rows.map((r) => ({ item_id: r.i.item_id, quantity: toInt(r.n.value, '到貨數量') })).filter((l) => l.quantity) }, key);
        toast('已加入庫存');
        close(true);
      }, 'btn.primary', err)];
  });
}

function purchaseReturn(p, i, b) {
  return sheet(`退給供應商：${full(i)}`, (close) => {
    let touched = false;
    const amount = moneyInput(null, { oninput: () => { touched = true; } });
    const suggest = () => { if (!touched) try { amount.value = fromCents(Math.round(((n.value ?? 0) * b.unit_cost_micro) / 100)); } catch { /* shown on save */ } };
    const n = stepper(1, suggest, '退貨數量');
    suggest();
    const start = nowLocal();
    const time = input({ type: 'datetime-local', value: start });
    const err = errorLine();
    const key = formKey();
    return [h('p.small.soft', `批次 ${b.batch_no}（${L.category[b.category]}）剩 ${b.quantity} 件，單位成本 ${unitCost(b.unit_cost_micro)}`), h('div.grid2', h('div.f', h('span', '數量'), n.el), field('供應商退款（元）', amount)), field('退貨時間', time), err,
      action('確認退貨', async () => {
        await api('POST', '/returns/purchase', { purchase_id: p.purchase_id, batch_id: b.batch_id, quantity: n.value, amount_cents: toCents(amount.value), operated_at: time.value && time.value !== start ? `${time.value}:00+08:00` : null }, key);
        toast('已記錄退貨');
        close(true);
      }, 'btn.primary', err)];
  });
}
