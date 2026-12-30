// Stands in for node:sqlite in the browser (see the import map in build.js):
// the part of DatabaseSync the app uses, on top of sql.js.
/* global initSqlJs */
const SQL = await initSqlJs({ locateFile: (f) => new URL(f, import.meta.url).href });

export class DatabaseSync {
  constructor(source) {
    this.db = source instanceof Uint8Array ? new SQL.Database(source) : new SQL.Database();
  }

  exec(sql) { this.db.exec(sql); }

  prepare(sql) {
    const { db } = this;
    const each = (args, fn) => {
      const s = db.prepare(sql);
      try {
        s.bind(args);
        while (s.step()) if (fn(s.getAsObject()) === false) break;
      } finally { s.free(); }
    };
    return {
      all(...args) { const rows = []; each(args, (r) => { rows.push(r); }); return rows; },
      get(...args) { let row; each(args, (r) => { row = r; return false; }); return row; },
      run(...args) {
        each(args, () => {});
        return { lastInsertRowid: db.exec('SELECT last_insert_rowid()')[0].values[0][0] };
      },
    };
  }

  /** The database file. sql.js reopens the connection, which resets its settings. */
  bytes() {
    const out = this.db.export();
    this.db.exec('PRAGMA foreign_keys = ON');
    return out;
  }
}
