import assert from 'node:assert/strict';
import { test } from 'node:test';
import { seed } from '../demo/seed.js';
import { openDb } from '../src/db.js';
import { inventoryTotals } from '../src/inventory.js';
import { listRepayments, owedByPayer } from '../src/repayments.js';
import { summary } from '../src/reports.js';

test('the demo data exercises every feature', () => {
  const db = openDb(':memory:');
  seed(db);
  const s = summary(db);
  const t = inventoryTotals(db);
  assert.ok(s.profit_cents > 0 && s.purchase_return_gain_cents !== 0);
  assert.ok(owedByPayer(db).length === 2 && listRepayments(db).length);
  assert.ok(t.normal > 0 && t.gift && t.sample && t.damaged && t.low_stock_count);
});
