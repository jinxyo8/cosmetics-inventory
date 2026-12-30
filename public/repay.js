import { action, api, confirmBox, csvLink, dt, empty, errorLine, formKey, full, h, nowLocal, paged, qs, seg, select, field, input, toast, top, yuan } from './lib.js';
import { dateRange, removeConfirmed } from './shared.js';

/** Tick sold goods and mark their purchase cost as repaid to whoever paid for them. */
export async function repay({ query, reload }) {
  const sale = query.get('sale');
  const [payers, scope] = await Promise.all([api('GET', '/payers'), sale ? api('GET', `/payables?sale_id=${sale}`) : null]);
  const choices = sale ? payers.filter((p) => scope.some((r) => r.payer === p.payer)) : payers;
  const head = top(sale ? `還款：銷售單 #${sale}` : '還款', sale ? `#/sales/${sale}` : '#/sales', !sale && h('a.btn', { href: '#/repayments' }, '還款記錄'));
  if (!choices.length) return [head, h('div.list', empty('沒有要還的貨款'))];

  const state = { range: 'all', payer: choices[0].payer };
  let rows = [];
  const ticked = new Set();
  const box = h('div.list');
  const csv = h('span');
  const sum = h('div.grow');
  const err = errorLine();
  const start = nowLocal();
  const time = input({ type: 'datetime-local', value: start });
  let key = formKey();
  const total = () => rows.filter((r) => ticked.has(r.sale_item_id)).reduce((a, r) => a + r.owed_cents, 0);
  const every = h('input', { type: 'checkbox', onchange: () => { ticked.clear(); if (every.checked) rows.forEach((r) => ticked.add(r.sale_item_id)); draw(); } });

  function refresh() {
    const t = total();
    every.checked = rows.length > 0 && ticked.size === rows.length;
    every.indeterminate = ticked.size > 0 && ticked.size < rows.length;
    sum.replaceChildren(h('div.small.soft', `已勾選 ${ticked.size} 項`), h('div.strong.num', t < 0 ? `${state.payer} 要退回 ${yuan(-t)}` : `還 ${state.payer} ${yuan(t)}`));
    save.disabled = !ticked.size;
  }
  function draw() {
    box.replaceChildren(...(rows.length ? rows.map((r) => h('label.item', h('input', { type: 'checkbox', checked: ticked.has(r.sale_item_id), onchange: (e) => { if (e.target.checked) ticked.add(r.sale_item_id); else ticked.delete(r.sale_item_id); refresh(); } }),
      h('div.grow', `${full(r)} ×${r.quantity}`, h('div.small.soft', `${dt(r.sale_time)} 賣出 · 銷售單 #${r.sale_id} · 進貨單 #${r.purchase_id}`), r.owed_cents < 0 && h('div.small.soft', '還款後客人退貨，這筆多還了')),
      h('div.right.num.strong', yuan(r.owed_cents)))) : [empty('這段時間沒有要還的貨款')]));
    refresh();
  }
  let turn = 0;
  const load = async () => {
    const id = ++turn;
    const params = { payer: state.payer, sale_id: sale, from: state.from, to: state.to };
    csv.replaceChildren(csvLink('/payables', params));
    try {
      const got = await api('GET', `/payables?${qs(params)}`);
      if (id !== turn) return;
      rows = got;
      ticked.clear();
      if (sale) rows.forEach((r) => ticked.add(r.sale_item_id));
      draw();
    } catch (e) { toast(e.message); }
  };
  const save = action('標記已還款', async () => {
    const t = total();
    const text = t < 0 ? `確認 ${state.payer} 已經退回 ${yuan(-t)}？` : `確認已經把 ${yuan(t)} 還給 ${state.payer}？`;
    if (!(await confirmBox('標記已還款', `${text}這裡只做記錄，不會真的轉帳。`, '確認'))) return;
    await api('POST', '/repayments', { payer: state.payer, sale_item_ids: [...ticked], total_cents: t, repaid_at: time.value && time.value !== start ? `${time.value}:00+08:00` : null }, key);
    key = formKey();
    toast('已記錄還款');
    reload();
  }, 'btn.primary.big', err);

  const options = choices.map((p) => [p.payer, sale ? p.payer : `${p.payer}\n欠 ${yuan(p.owed_cents)}`]);
  const pick = (v) => { state.payer = v; load(); };
  const who = options.length <= 2 ? seg(options, state.payer, pick, '付款人') : select(options, state.payer, { 'aria-label': '付款人', onchange: (e) => pick(e.target.value) });
  const range = !sale && dateRange(state, load, { all: true });
  await load();
  return { bar: h('div.bar', h('div', sum, save)), body: [head, h('p.small.soft', '進貨時誰付的錢，貨賣出後就還給誰。金額是賣出貨品的進貨價，不含運費，也不分利潤。'), who, range,
    h('div.row', h('label.check', { class: 'check grow' }, every, '全選'), csv), box, field('還款時間', time), err] };
}

export function repayments() {
  const state = { range: 'all' };
  const csv = h('span');
  const list = paged((p) => api('GET', `/repayments?${qs({ from: state.from, to: state.to, ...p })}`), (r) => h('div.item',
    h('div.grow', { class: r.voided_at ? 'grow strike' : 'grow' }, `還給 ${r.payer}`, h('div.small.soft', dt(r.repaid_at)), h('div.small.soft', r.summary)),
    h('div.right.num', h('div.strong', yuan(r.amount_cents)), r.voided_at ? h('span.tag', '已取消') : action('取消', async () => {
      if (await removeConfirmed('取消這筆還款？', '只用在記錯的時候，這些商品會變回未還。', '取消還款', () => api('POST', `/repayments/${r.repayment_id}/void`))) load();
    }, 'btn.plain'))), '還沒有還款記錄');
  function load() { csv.replaceChildren(csvLink('/repayments', { from: state.from, to: state.to })); return list.reload().catch((e) => toast(e.message)); }
  const range = dateRange(state, load, { all: true });
  load();
  return [top('還款記錄', '#/repay', csv), range, list.el];
}
