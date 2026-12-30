import { action, api, confirmBox, csvLink, debounce, dl, dt, errorLine, field, formKey, fromCents, full, h, input, L, link, moneyInput, nowLocal, paged, profitClass, qs, seg, select, sheet, stepper, toast, toCents, top, unitCost, yuan } from './lib.js';
import { dateRange, pickProduct, productFilter, removeConfirmed } from './shared.js';

/** Repayment state of one sold item, next to the name of whoever paid for it. */
export function payerTag(i) {
  const owed = (i.due_cents ?? 0) - (i.paid_cents ?? 0);
  const state = i.due_cents === null || (!i.due_cents && !i.paid_cents) ? '' : owed === 0 ? ' · 已還' : owed < 0 ? ' · 多還了' : ' · 未還';
  return h('span.tag', { class: owed ? 'tag alert' : 'tag' }, `${i.payer} 付${state}`);
}

/** One sale as one bill: every product, then a single total. */
function bill(s) {
  const lines = new Map(); // a line split over batches is one line again unless the payer differs
  for (const i of s.items) {
    const k = [i.product_id, i.unit_price_cents, i.payer].join('|');
    const l = lines.get(k);
    if (!l) lines.set(k, { ...i });
    else { l.quantity += i.quantity; l.due_cents += i.due_cents; l.paid_cents += i.paid_cents; }
  }
  return h('a.bill', { href: `#/sales/${s.sale_id}`, class: s.voided_at ? 'bill void' : 'bill' },
    h('div.row.small.soft', h('span.grow', `${dt(s.sale_time)} · ${L.pay[s.pay_method]} · ${s.report_flag ? '已報單' : '未報單'}`), s.voided_at && h('span.tag', '已作廢'), s.returned_units > 0 && h('span.tag', `已退 ${s.returned_units} 件`)),
    [...lines.values()].map((i) => h('div.billline', h('div.grow', `${full(i)} ×${i.quantity} `, payerTag(i)), h('div.num', yuan(i.unit_price_cents * i.quantity)))),
    s.discount_cents > 0 && h('div.billline.soft', h('div.grow', '折扣'), h('div.num', yuan(-s.discount_cents))),
    h('div.billsum', h('div.grow', `合計 ${s.units} 件`), h('div.right.num', h('b', yuan(s.total_revenue_cents)), h('div.small', { class: `small ${profitClass(s.gross_profit_cents)}` }, `毛利 ${yuan(s.gross_profit_cents)}`))));
}

export function salesList() {
  const state = { range: 'month', pay_method: '', product: null };
  const csv = h('span');
  const params = () => ({ from: state.from, to: state.to, pay_method: state.pay_method, product_id: state.product?.product_id });
  const list = paged((p) => api('GET', `/sales?${qs({ ...params(), ...p })}`), bill, '這段時間沒有銷售', 'bills');
  const reload = () => { csv.replaceChildren(csvLink('/sales', params())); return list.reload().catch((e) => toast(e.message)); };
  const range = dateRange(state, reload, { all: true });
  reload();
  return [top('銷售', null, link('#/sell', '＋ 記一筆', 'btn.primary')), range,
    seg([['', '全部'], ['wechat', '微信'], ['alipay', '支付寶']], '', (v) => { state.pay_method = v; reload(); }, '付款方式'),
    h('div.row.wrap', productFilter(state, reload), link('#/repay', '還款'), csv, link('#/returns', '退貨記錄')),
    list.el];
}

export function sell({ go }) {
  const lines = [];
  const key = formKey();
  const box = h('div.f');
  const bar = h('div.grow');
  const err = errorLine();
  const refresh = debounce(preview, 150);
  const pay = seg([['wechat', '微信'], ['alipay', '支付寶']], 'wechat', null, '付款方式');
  const flag = seg([[false, '未報單'], [true, '已報單']], false, null, '報單');
  const freight = moneyInput(null, { oninput: refresh });
  const discount = moneyInput(null, { oninput: refresh });
  const start = nowLocal();
  const time = input({ type: 'datetime-local', value: start });

  const body = () => ({
    lines: lines.map((l) => ({ product_id: l.product.product_id, unit_price_cents: toCents(l.price.value), quantity: l.qty.value, batch_id: l.batch.value ? Number(l.batch.value) : null })),
    freight_cents: toCents(freight.value), discount_cents: toCents(discount.value),
    pay_method: pay.value, report_flag: flag.value, sale_time: time.value && time.value !== start ? `${time.value}:00+08:00` : null,
  });
  let turn = 0;
  async function preview() {
    const id = ++turn;
    err.textContent = '';
    if (!lines.length) { bar.replaceChildren(h('span.soft', '先選商品')); return; }
    try {
      const p = await api('POST', '/sales/preview', body());
      if (id !== turn) return;
      lines.forEach((l, i) => { l.note.textContent = `從 ${p.rows.filter((r) => r.line === i).map((r) => `${r.batch_no} 扣 ${r.quantity} 件（成本 ${unitCost(r.unit_cost_micro)}）`).join('、')}`; });
      bar.replaceChildren(h('div.strong.num', `收 ${yuan(p.total_revenue_cents)}`), h('div.small.num', { class: `small num ${profitClass(p.gross_profit_cents)}` }, `毛利 ${yuan(p.gross_profit_cents)}`, h('span.soft', `　成本 ${yuan(p.total_cost_cents)}`)));
    } catch (e) {
      if (id !== turn) return;
      lines.forEach((l) => { l.note.textContent = ''; });
      bar.replaceChildren(h('span.soft', '未能計算'));
      err.textContent = e.message;
    }
  }
  async function add() {
    const product = await pickProduct();
    if (!product) return;
    const { batches } = await api('GET', `/products/${product.product_id}/stock`);
    const l = { product, price: moneyInput(product.estimate_price_cents, { oninput: refresh }), qty: stepper(1, refresh), note: h('p.small.soft') };
    l.batch = select([['', '自動（先進先出）'], ...batches.filter((b) => b.category === 'normal' && b.quantity > 0).map((b) => [b.batch_id, `${b.batch_no} · 剩 ${b.quantity} 件 · 成本 ${unitCost(b.unit_cost_micro)}`])], '', { onchange: refresh });
    l.el = h('div.card', h('div.row', h('h2.grow', full(product)), h('button.btn.plain', { type: 'button', 'aria-label': `移除 ${full(product)}`, onclick: () => { lines.splice(lines.indexOf(l), 1); l.el.remove(); preview(); } }, '移除')),
      h('div.grid2', h('div.f', h('span', '數量'), l.qty.el), field('實際售價（元）', l.price)), field('批次', l.batch), l.note);
    lines.push(l);
    box.append(l.el);
    preview();
  }
  const save = action('儲存', async () => {
    if (!lines.length) throw new Error('請先選商品');
    const s = await api('POST', '/sales', body(), key);
    toast(`已記錄，毛利 ${yuan(s.gross_profit_cents)}`);
    go('#/sales');
  }, 'btn.primary.big', err);
  preview();
  add().catch((e) => toast(e.message));
  return { bar: h('div.bar', h('div', bar, save)), body: [top('記一筆銷售', '#/sales'), box, action('＋ 加商品', add, 'btn'),
    h('div.card', h('div.f', h('span', '付款方式'), pay), h('div.f', h('span', '是否已報單'), flag),
      h('div.grid2', field('運費（元，自己付的）', freight), field('整單折扣（元）', discount)), field('銷售時間', time)), err] };
}

export async function saleDetail({ id, reload }) {
  const s = await api('GET', `/sales/${id}`);
  const dead = !!s.voided_at;
  const change = (patch) => api('PUT', `/sales/${id}`, { pay_method: s.pay_method, report_flag: !!s.report_flag, ...patch }).then(() => { toast('已更新'); reload(); }).catch((e) => { toast(e.message); reload(); });
  return [top(`銷售單 #${id}`, '#/sales', dead && h('span.tag', '已作廢')),
    h('div.card', dl(['時間', dt(s.sale_time)], ['營業額', yuan(s.total_revenue_cents)], s.discount_cents > 0 && ['已扣折扣', yuan(s.discount_cents)],
      ['成本', yuan(s.total_cost_cents)], s.freight_cents > 0 && ['其中運費', yuan(s.freight_cents)], ['毛利', h('strong', { class: profitClass(s.gross_profit_cents) }, yuan(s.gross_profit_cents))]),
    s.returns.some((r) => !r.voided_at) && h('p.small.soft', '以上是賣出當時的數字，退貨會算在退貨那天的報表。'),
    !dead && h('div.grid2', h('div.f', h('span', '付款方式'), seg([['wechat', '微信'], ['alipay', '支付寶']], s.pay_method, (v) => change({ pay_method: v }), '付款方式')),
      h('div.f', h('span', '是否已報單'), seg([[false, '未報單'], [true, '已報單']], !!s.report_flag, (v) => change({ report_flag: v }), '報單')))),
    h('h2', '商品'),
    h('div.list', s.items.map((i) => h('div.item', h('div.grow', full(i), h('div.small.soft', `${yuan(i.unit_price_cents)} × ${i.quantity} · 批次 ${i.batch_no} · 成本 ${unitCost(i.unit_cost_micro)}`), payerTag(i), ' ', i.returned_quantity > 0 && h('span.tag', `已退 ${i.returned_quantity} 件`)),
      !dead && i.returned_quantity < i.quantity && h('button.btn', { type: 'button', onclick: async () => { if (await salesReturn(s, i)) reload(); } }, '退貨')))),
    s.items.some((i) => (i.due_cents ?? 0) !== (i.paid_cents ?? 0)) && link(`#/repay?sale=${id}`, '還貨款給付款人'),
    s.returns.length > 0 && [h('h2', '退貨'), h('div.list', s.returns.map((r) => returnRow(r, reload)))],
    !dead && h('div', action('作廢這張單', async () => {
      if (await removeConfirmed('作廢這張銷售單？', '只用在記錯的時候。貨品會放回原批次，這張單不再計入報表。客人退貨請按「退貨」。', '作廢', () => api('POST', `/sales/${id}/void`))) reload();
    }, 'btn.danger'))];
}

function salesReturn(s, i) {
  return sheet(`退貨：${full(i)}`, (close) => {
    const left = i.quantity - i.returned_quantity;
    const net = i.unit_price_cents * i.quantity - i.allocated_discount_cents;
    let touched = false;
    const suggest = () => { if (touched) return; try { amount.value = fromCents(Math.round((net * Math.min(n.value ?? 0, left)) / i.quantity)); } catch { /* shown on save */ } };
    const amount = moneyInput(null, { oninput: () => { touched = true; } });
    const n = stepper(1, suggest, '退貨數量');
    suggest();
    const restock = seg([[true, '貨已放回庫存'], [false, '沒有收回／壞了']], null, null, '是否放回庫存');
    const start = nowLocal();
    const time = input({ type: 'datetime-local', value: start });
    const err = errorLine();
    const key = formKey();
    return [h('div.grid2', h('div.f', h('span', `數量（最多 ${left}）`), n.el), field('退給客人（元）', amount)), h('div.f', h('span', '貨品'), restock), field('退貨時間', time), err,
      action('確認退貨', async () => {
        const cents = toCents(amount.value);
        if (cents !== null && cents + i.refunded_cents > net && !(await confirmBox('退款比收到的多', `這項商品實收 ${yuan(net)}，累計退款會是 ${yuan(cents + i.refunded_cents)}。確定嗎？`, '確定'))) return;
        await api('POST', '/returns/sales', { sale_id: s.sale_id, sale_item_id: i.sale_item_id, quantity: n.value, amount_cents: cents, restock_confirmed: restock.value,
          operated_at: time.value && time.value !== start ? `${time.value}:00+08:00` : null }, key);
        toast('已記錄退貨');
        close(true);
      }, 'btn.primary', err)];
  });
}

export function returnRow(r, reload, showDoc = false) {
  const sales = r.return_type === 'sales_return';
  return h('div.item', h('div.grow', { class: r.voided_at ? 'grow strike' : 'grow' }, `${full(r)} ×${r.quantity}`,
    h('div.small.soft', `${dt(r.operated_at)} · ${L.ret[r.return_type]} · 退款 ${yuan(r.amount_cents)}`),
    h('div.small.soft', sales ? (r.restock_confirmed ? '已放回庫存' : '未放回庫存') : `和成本相差 ${yuan(r.gain_loss_cents)}`),
    !r.voided_at && h('div.row.wrap', showDoc && link(`#/${sales ? 'sales' : 'purchases'}/${r.ref_id}`, '看原單', 'btn.plain'),
      sales && !r.restock_confirmed && action('放回庫存', async () => { await api('POST', `/returns/${r.return_id}/restock`); toast('已放回庫存'); reload(); }, 'btn'),
      action('取消這筆退貨', async () => { if (await removeConfirmed('取消這筆退貨？', '只用在記錯的時候，庫存會一併還原。', '取消退貨', () => api('POST', `/returns/${r.return_id}/void`))) reload(); }, 'btn.plain'))),
  r.voided_at && h('span.tag', '已取消'));
}

export function returnsList() {
  const state = { range: 'month', return_type: '' };
  const csv = h('span');
  const params = () => ({ from: state.from, to: state.to, return_type: state.return_type });
  const list = paged((p) => api('GET', `/returns?${qs({ ...params(), ...p })}`), (r) => returnRow(r, reload, true), '這段時間沒有退貨');
  function reload() { csv.replaceChildren(csvLink('/returns', params())); return list.reload().catch((e) => toast(e.message)); }
  const range = dateRange(state, reload, { all: true });
  reload();
  return [top('退貨記錄', '#/sales', csv), range, seg([['', '全部'], ['sales_return', '客人退貨'], ['purchase_return', '退給供應商']], '', (v) => { state.return_type = v; reload(); }, '類型'),
    h('p.small.soft', '要新增退貨，請打開原本的銷售單或進貨單。'), list.el];
}
