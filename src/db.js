import { DatabaseSync } from 'node:sqlite';
import { nowIso } from './util.js';

const SCHEMA = `
CREATE TABLE product (
  product_id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  spec TEXT NOT NULL DEFAULT '',
  estimate_price_cents INTEGER NOT NULL CHECK (estimate_price_cents >= 0),
  low_stock_threshold INTEGER CHECK (low_stock_threshold >= 0),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','discontinued')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (name, spec)
) STRICT;

CREATE TABLE purchase_order (
  purchase_id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_date TEXT NOT NULL,
  platform TEXT NOT NULL,
  account TEXT NOT NULL,
  payer TEXT NOT NULL,
  freight_mode TEXT NOT NULL DEFAULT 'order' CHECK (freight_mode IN ('order','line')),
  freight_cents INTEGER NOT NULL DEFAULT 0 CHECK (freight_cents >= 0),
  status TEXT NOT NULL CHECK (status IN ('inbound_pending','completed','returned')),
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX purchase_date ON purchase_order (order_date);

CREATE TABLE purchase_item (
  item_id INTEGER PRIMARY KEY AUTOINCREMENT,
  purchase_id INTEGER NOT NULL REFERENCES purchase_order,
  product_id INTEGER NOT NULL REFERENCES product,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  line_total_cents INTEGER NOT NULL CHECK (line_total_cents >= 0),
  allocated_freight_cents INTEGER NOT NULL DEFAULT 0 CHECK (allocated_freight_cents >= 0),
  unit_cost_micro INTEGER NOT NULL,
  batch_no TEXT NOT NULL
) STRICT;
CREATE INDEX purchase_item_order ON purchase_item (purchase_id);
CREATE INDEX purchase_item_product ON purchase_item (product_id);

-- One 'normal' row per inbound event. Units moved to another category live in a
-- sibling row pointing at that batch through origin_batch_id.
CREATE TABLE stock_batch (
  batch_id INTEGER PRIMARY KEY AUTOINCREMENT,
  origin_batch_id INTEGER REFERENCES stock_batch,
  product_id INTEGER NOT NULL REFERENCES product,
  purchase_item_id INTEGER NOT NULL REFERENCES purchase_item,
  batch_no TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'normal' CHECK (category IN ('normal','gift','trial','sample','damaged')),
  received_quantity INTEGER NOT NULL DEFAULT 0 CHECK (received_quantity >= 0),
  quantity INTEGER NOT NULL CHECK (quantity >= 0),
  unit_cost_micro INTEGER NOT NULL,
  received_at TEXT NOT NULL,
  UNIQUE (origin_batch_id, category)
) STRICT;
CREATE INDEX batch_fifo ON stock_batch (product_id, category, received_at, batch_id);
CREATE INDEX batch_item ON stock_batch (purchase_item_id);

CREATE TABLE stock_log (
  log_id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL REFERENCES product,
  batch_id INTEGER NOT NULL REFERENCES stock_batch,
  change_type TEXT NOT NULL CHECK (change_type IN
    ('purchase','sale','sales_return','purchase_return','transfer','damage','adjustment')),
  quantity INTEGER NOT NULL,
  unit_cost_micro INTEGER NOT NULL,
  ref_type TEXT,
  ref_id INTEGER,
  reason TEXT CHECK (change_type <> 'adjustment' OR length(reason) > 0),
  operated_at TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX log_time ON stock_log (operated_at);
CREATE INDEX log_batch ON stock_log (batch_id);
CREATE INDEX log_product ON stock_log (product_id);

CREATE TABLE sale_order (
  sale_id INTEGER PRIMARY KEY AUTOINCREMENT,
  sale_time TEXT NOT NULL,
  pay_method TEXT NOT NULL CHECK (pay_method IN ('wechat','alipay')),
  report_flag INTEGER NOT NULL CHECK (report_flag IN (0,1)),
  freight_cents INTEGER NOT NULL DEFAULT 0,
  discount_cents INTEGER NOT NULL DEFAULT 0,
  total_revenue_cents INTEGER NOT NULL,
  total_cost_cents INTEGER NOT NULL,
  gross_profit_cents INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  voided_at TEXT
) STRICT;
CREATE INDEX sale_time ON sale_order (sale_time);

-- cost_cents and allocated_freight_cents make the product, order and date views
-- add up to the same cent.
CREATE TABLE sale_item (
  sale_item_id INTEGER PRIMARY KEY AUTOINCREMENT,
  sale_id INTEGER NOT NULL REFERENCES sale_order,
  product_id INTEGER NOT NULL REFERENCES product,
  batch_id INTEGER NOT NULL REFERENCES stock_batch,
  unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents >= 0),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_cost_micro INTEGER NOT NULL,
  allocated_discount_cents INTEGER NOT NULL DEFAULT 0,
  allocated_freight_cents INTEGER NOT NULL DEFAULT 0,
  cost_cents INTEGER NOT NULL
) STRICT;
CREATE INDEX sale_item_sale ON sale_item (sale_id);
CREATE INDEX sale_item_batch ON sale_item (batch_id);
CREATE INDEX sale_item_product ON sale_item (product_id);

CREATE TABLE return_order (
  return_id INTEGER PRIMARY KEY AUTOINCREMENT,
  return_type TEXT NOT NULL CHECK (return_type IN ('sales_return','purchase_return')),
  ref_id INTEGER NOT NULL,
  sale_item_id INTEGER REFERENCES sale_item,
  product_id INTEGER NOT NULL REFERENCES product,
  batch_id INTEGER NOT NULL REFERENCES stock_batch,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  unit_cost_micro INTEGER NOT NULL,
  restock_confirmed INTEGER NOT NULL DEFAULT 0,
  restocked_at TEXT,
  cost_reversed_cents INTEGER NOT NULL DEFAULT 0,
  gain_loss_cents INTEGER,
  operated_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  voided_at TEXT
) STRICT;
CREATE INDEX return_ref ON return_order (return_type, ref_id);
CREATE INDEX return_time ON return_order (operated_at);

CREATE TABLE dict (
  dict_type TEXT NOT NULL CHECK (dict_type IN ('platform','account','payer')),
  dict_value TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (dict_type, dict_value)
) STRICT;

CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
CREATE TABLE request_log (request_key TEXT PRIMARY KEY, response TEXT NOT NULL, created_at TEXT NOT NULL) STRICT;

-- Every profit figure in the app is a sum over this view.
CREATE VIEW profit_event AS
  SELECT s.sale_time AS ts, 'sale' AS kind, i.sale_id, i.product_id, i.quantity AS units,
         i.unit_price_cents * i.quantity - i.allocated_discount_cents AS revenue_cents,
         i.cost_cents + i.allocated_freight_cents AS cost_cents
    FROM sale_item i JOIN sale_order s USING (sale_id) WHERE s.voided_at IS NULL
  UNION ALL
  SELECT operated_at, 'return', ref_id, product_id, -quantity, -amount_cents, 0
    FROM return_order WHERE return_type = 'sales_return' AND voided_at IS NULL
  UNION ALL
  SELECT restocked_at, 'restock', ref_id, product_id, 0, 0, -cost_reversed_cents
    FROM return_order WHERE return_type = 'sales_return' AND voided_at IS NULL AND restock_confirmed = 1;

INSERT INTO dict (dict_type, dict_value, sort) VALUES
  ('platform','抖音',1), ('platform','淘寶',2), ('platform','拼多多',3), ('platform','線下',4), ('platform','其他',5);
`;

// Applied in order to databases older than the version they lead to.
const MIGRATIONS = [`
-- Money given back to whoever paid for the goods that were sold. Repayments
-- never touch revenue, cost or profit.
CREATE TABLE repayment (
  repayment_id INTEGER PRIMARY KEY AUTOINCREMENT,
  payer TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  repaid_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  voided_at TEXT
) STRICT;
CREATE TABLE repayment_item (
  repayment_id INTEGER NOT NULL REFERENCES repayment,
  sale_item_id INTEGER NOT NULL REFERENCES sale_item,
  amount_cents INTEGER NOT NULL,
  PRIMARY KEY (repayment_id, sale_item_id)
) STRICT;
CREATE INDEX repayment_item_sale ON repayment_item (sale_item_id);
CREATE INDEX return_sale_item ON return_order (sale_item_id);

-- due_cents: what the payer paid for the units sold, less units returned to
-- stock. Purchase freight is left out of repayments: the locked unit cost is
-- scaled by the goods' share of it, which later quantity edits cannot change.
CREATE VIEW payable AS
  SELECT i.sale_item_id, i.sale_id, s.sale_time, i.product_id, i.batch_id, i.quantity, p.purchase_id, p.payer,
         CAST(ROUND(COALESCE(1.0 * i.unit_cost_micro * pi.line_total_cents / NULLIF(pi.line_total_cents + pi.allocated_freight_cents, 0), 0)
            * (i.quantity - (SELECT COALESCE(SUM(r.quantity), 0) FROM return_order r
                WHERE r.sale_item_id = i.sale_item_id AND r.restock_confirmed = 1 AND r.voided_at IS NULL)) / 100) AS INTEGER) AS due_cents,
         (SELECT COALESCE(SUM(x.amount_cents), 0) FROM repayment_item x JOIN repayment y USING (repayment_id)
            WHERE x.sale_item_id = i.sale_item_id AND y.voided_at IS NULL) AS paid_cents
    FROM sale_item i JOIN sale_order s USING (sale_id) JOIN stock_batch b USING (batch_id)
    JOIN purchase_item pi ON pi.item_id = b.purchase_item_id JOIN purchase_order p ON p.purchase_id = pi.purchase_id
   WHERE s.voided_at IS NULL;
`];
export const VERSION = 1 + MIGRATIONS.length;

export function openDb(path) {
  const db = new DatabaseSync(path);
  // Rollback journal, not WAL: the database stays one self-contained file.
  db.exec('PRAGMA journal_mode = DELETE; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  const { user_version: version } = db.prepare('PRAGMA user_version').get();
  if (version > VERSION) throw new Error(`Unknown database version ${version}`);
  if (version < VERSION) {
    tx(db, () => {
      if (version === 0) db.exec(SCHEMA);
      for (const sql of MIGRATIONS.slice(Math.max(0, version - 1))) db.exec(sql);
      db.exec(`PRAGMA user_version = ${VERSION}`);
    });
  }
  return db;
}

export function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

export const all = (db, sql, ...p) => db.prepare(sql).all(...p);
export const get = (db, sql, ...p) => db.prepare(sql).get(...p);
export const run = (db, sql, ...p) => db.prepare(sql).run(...p);

export function insert(db, table, row) {
  const keys = Object.keys(row);
  const r = run(db, `INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`, ...Object.values(row));
  return Number(r.lastInsertRowid);
}

export const TABLES = ['product', 'purchase_order', 'purchase_item', 'stock_batch', 'stock_log', 'sale_order', 'sale_item', 'return_order', 'repayment', 'repayment_item', 'dict'];
export function exportAll(db) {
  return { exported_at: nowIso(), schema_version: VERSION, tables: Object.fromEntries(TABLES.map((t) => [t, all(db, `SELECT * FROM ${t}`)])) };
}
