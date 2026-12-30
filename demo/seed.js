// Made-up shop data for the demo, entered through the same rules as real data.
import { addDict, createProduct } from '../src/catalog.js';
import { productStock, transfer } from '../src/inventory.js';
import { createPurchase } from '../src/purchases.js';
import { createRepayment, listPayables } from '../src/repayments.js';
import { createPurchaseReturn, createSalesReturn } from '../src/returns.js';
import { createSale } from '../src/sales.js';
import { nowIso, taipeiDate } from '../src/util.js';

const PRODUCTS = [ // name, spec, price in yuan, low-stock threshold, rough unit cost
  ['玫瑰保濕精華', '30ml', 328, 5, 190], ['玫瑰保濕精華', '50ml', 468, 4, 275], ['絲絨唇膏', '01 豆沙', 139, 8, 72], ['絲絨唇膏', '05 正紅', 139, 8, 72],
  ['輕透防曬乳', '50ml', 118, 10, 58], ['氨基酸潔面乳', '120g', 89, 6, 41], ['氣墊粉餅', '21 亮膚', 198, 5, 112], ['睡眠面膜', '80g', 156, null, 85],
];

export function seed(db) {
  let state = 20260101;
  const rnd = (n) => { state = (state * 1103515245 + 12345) % 2147483648; return Math.floor((state / 2147483648) * n); };
  const day = (ago) => taipeiDate(new Date(Date.now() - ago * 86400_000).toISOString());
  const at = (ago) => {
    const t = `${day(ago)}T${String(10 + rnd(11)).padStart(2, '0')}:${String(rnd(60)).padStart(2, '0')}:00+08:00`;
    return Date.parse(t) > Date.now() ? nowIso() : t;
  };

  for (const v of ['帳號一', '帳號二']) addDict(db, { dict_type: 'account', dict_value: v });
  for (const v of ['阿明', '小美']) addDict(db, { dict_type: 'payer', dict_value: v });
  const items = PRODUCTS.map(([name, spec, price, low, cost]) => ({
    id: createProduct(db, { name, spec, estimate_price_cents: price * 100, low_stock_threshold: low }).product_id, price: price * 100, cost: cost * 100 }));

  const buy = (ago, platform, picks, freight, received) => createPurchase(db, {
    order_date: day(ago), platform, account: `帳號${rnd(2) ? '一' : '二'}`, payer: rnd(2) ? '阿明' : '小美', freight_cents: freight,
    lines: picks.map(([i, n]) => ({ product_id: items[i].id, quantity: n, line_total_cents: Math.round(items[i].cost * n * (0.95 + rnd(11) / 100)), received_quantity: received })) });
  const first = buy(58, '淘寶', [[0, 20], [1, 14], [2, 24]], 3600);
  buy(55, '抖音', [[3, 24], [4, 30], [5, 20]], 2800);
  buy(50, '拼多多', [[6, 16], [7, 12]], 1500);
  buy(24, '淘寶', [[0, 12], [4, 20], [2, 12]], 2400);
  buy(12, '線下', [[6, 10], [3, 10]], 0);
  buy(2, '抖音', [[1, 12], [7, 10]], 1800, 0);

  const stock = (i) => productStock(db, items[i].id).filter((b) => b.category === 'normal').reduce((a, b) => a + b.quantity, 0);
  const sales = [];
  for (let ago = 48; ago >= 0; ago--) {
    for (let k = ago ? rnd(3) : 2; k > 0; k--) {
      const picks = [...new Set(Array.from({ length: 1 + rnd(4) }, () => rnd(8)))].filter((i) => stock(i) > 2);
      if (!picks.length) continue;
      sales.push(createSale(db, {
        sale_time: at(ago), pay_method: rnd(3) ? 'wechat' : 'alipay', report_flag: !!rnd(2), freight_cents: rnd(3) ? 0 : 800, discount_cents: rnd(4) ? 0 : 500,
        lines: picks.map((i) => ({ product_id: items[i].id, quantity: 1 + rnd(2), unit_price_cents: items[i].price - (rnd(4) ? 0 : 1000) })) }));
    }
  }
  const refund = (s, restock, ago) => createSalesReturn(db, { sale_id: s.sale_id, sale_item_id: s.items[0].sale_item_id, quantity: 1,
    amount_cents: s.items[0].unit_price_cents, restock_confirmed: restock, operated_at: at(ago) });
  refund(sales[3], true, 30);
  refund(sales.at(-6), false, 0);
  const batch = (i) => productStock(db, items[i].id).findLast((b) => b.category === 'normal' && b.quantity > 1).batch_id;
  transfer(db, { batch_id: batch(4), to_category: 'gift', quantity: 2, reason: '買滿送贈品' });
  transfer(db, { batch_id: batch(2), to_category: 'sample', quantity: 1 });
  transfer(db, { batch_id: batch(6), to_category: 'damaged', quantity: 1, reason: '運送時壓壞' });
  const back = first.items.flatMap((i) => productStock(db, i.product_id)).find((b) => b.purchase_id === first.purchase_id && b.category === 'normal' && b.quantity > 0);
  for (const payer of ['阿明', '小美']) { // everything sold more than three weeks ago has been repaid
    const old = listPayables(db, { payer, to: day(22) });
    if (old.length) createRepayment(db, { payer, sale_item_ids: old.map((r) => r.sale_item_id), total_cents: old.reduce((a, r) => a + r.owed_cents, 0), repaid_at: at(20) });
  }
  if (back) createPurchaseReturn(db, { purchase_id: first.purchase_id, batch_id: back.batch_id, quantity: 1, amount_cents: 18500, operated_at: at(1) });
}
