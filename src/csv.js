import { taipeiDateTime } from './util.js';

const yuan = (c) => (c === null || c === undefined ? '' : (c / 100).toFixed(2));
const cost = (m) => (m / 10000).toFixed(4);
const pct = (m) => (m === null ? '' : `${(m * 100).toFixed(2)}%`);
export const L = {
  pay: { wechat: '微信', alipay: '支付寶' },
  category: { normal: '正常', gift: '贈品', trial: '試用裝', sample: '展示樣品', damaged: '損壞' },
  log: { purchase: '進貨', sale: '銷售', sales_return: '客人退貨', purchase_return: '退給供應商', transfer: '轉類別', damage: '報損', adjustment: '調整' },
  purchase: { inbound_pending: '未到齊', completed: '已到貨', returned: '已全部退貨' },
  ret: { sales_return: '客人退貨', purchase_return: '退給供應商' },
};
const yn = (v) => (v ? '是' : '否');
const money = [['件數', 'units'], ['營業額', (r) => yuan(r.revenue_cents)], ['成本', (r) => yuan(r.cost_cents)], ['毛利', (r) => yuan(r.profit_cents)], ['毛利率', (r) => pct(r.margin)]];

const COLUMNS = {
  'report-product': [['商品', 'name'], ['規格', 'spec'], ...money],
  'report-order': [['銷售單', 'sale_id'], ['銷售時間', (r) => taipeiDateTime(r.sale_time)], ['付款方式', (r) => L.pay[r.pay_method]], ['已報單', (r) => yn(r.report_flag)], ['期內有退貨', (r) => yn(r.has_return)], ...money],
  'report-date': [['日期', 'day'], ...money],
  sales: [['銷售單', 'sale_id'], ['銷售時間', (r) => taipeiDateTime(r.sale_time)], ['商品', 'summary'], ['進貨付款人', (r) => [...new Set(r.items.map((i) => i.payer))].join('、')], ['件數', 'units'], ['已退件數', 'returned_units'], ['付款方式', (r) => L.pay[r.pay_method]], ['已報單', (r) => yn(r.report_flag)],
    ['運費', (r) => yuan(r.freight_cents)], ['折扣', (r) => yuan(r.discount_cents)], ['營業額', (r) => yuan(r.total_revenue_cents)], ['成本', (r) => yuan(r.total_cost_cents)], ['毛利', (r) => yuan(r.gross_profit_cents)], ['已作廢', (r) => yn(r.voided_at)]],
  purchases: [['進貨單', 'purchase_id'], ['訂單日期', 'order_date'], ['平台', 'platform'], ['購買帳號', 'account'], ['付款人', 'payer'], ['商品', 'summary'], ['件數', 'units'], ['運費', (r) => yuan(r.freight_cents)], ['總額', (r) => yuan(r.total_cents)], ['狀態', (r) => L.purchase[r.status]]],
  payables: [['付款人', 'payer'], ['銷售單', 'sale_id'], ['銷售時間', (r) => taipeiDateTime(r.sale_time)], ['商品', 'name'], ['規格', 'spec'], ['件數', 'quantity'], ['進貨單', 'purchase_id'], ['應還', (r) => yuan(r.due_cents)], ['已還', (r) => yuan(r.paid_cents)], ['還欠', (r) => yuan(r.owed_cents)]],
  repayments: [['還款', 'repayment_id'], ['時間', (r) => taipeiDateTime(r.repaid_at)], ['付款人', 'payer'], ['商品', 'summary'], ['金額', (r) => yuan(r.amount_cents)], ['已取消', (r) => yn(r.voided_at)]],
  returns: [['退貨', 'return_id'], ['時間', (r) => taipeiDateTime(r.operated_at)], ['類型', (r) => L.ret[r.return_type]], ['原單', 'ref_id'], ['商品', 'name'], ['規格', 'spec'], ['批次', 'batch_no'], ['件數', 'quantity'], ['退款', (r) => yuan(r.amount_cents)],
    ['已放回庫存', (r) => (r.return_type === 'sales_return' ? yn(r.restock_confirmed) : '')], ['退貨損益', (r) => yuan(r.gain_loss_cents)], ['已取消', (r) => yn(r.voided_at)]],
  inventory: [['商品', 'name'], ['規格', 'spec'], ['預計售價', (r) => yuan(r.estimate_price_cents)], ['可賣數量', 'normal'], ['庫存價值', (r) => yuan(r.value_cents)], ['預計利潤', (r) => yuan(r.est_profit_cents)],
    ['贈品', 'gift'], ['試用裝', 'trial'], ['展示樣品', 'sample'], ['損壞', 'damaged'], ['低庫存', (r) => yn(r.low)]],
  batches: [['批次', 'batch_no'], ['商品', 'name'], ['規格', 'spec'], ['類別', (r) => L.category[r.category]], ['到貨時間', (r) => taipeiDateTime(r.received_at)], ['剩餘數量', 'quantity'], ['單位成本', (r) => cost(r.unit_cost_micro)], ['庫存價值', (r) => yuan(r.value_cents)], ['預計利潤', (r) => yuan(r.est_profit_cents)]],
  logs: [['時間', (r) => taipeiDateTime(r.operated_at)], ['類型', (r) => L.log[r.change_type]], ['商品', 'name'], ['規格', 'spec'], ['批次', 'batch_no'], ['類別', (r) => L.category[r.category]], ['數量', 'quantity'], ['單位成本', (r) => cost(r.unit_cost_micro)], ['單號', (r) => r.ref_id ?? ''], ['備註', (r) => r.reason ?? '']],
};

function cell(v) {
  let s = String(v ?? '');
  // Text that Excel would run as a formula is prefixed; plain numbers are left alone.
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?%?$/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}
export function toCsv(kind, rows) {
  const cols = COLUMNS[kind];
  const lines = [cols.map((c) => c[0]), ...rows.map((r) => cols.map(([, f]) => (typeof f === 'function' ? f(r) : r[f])))];
  return `\ufeff${lines.map((l) => l.map(cell).join(',')).join('\r\n')}\r\n`;
}
