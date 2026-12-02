// Reemplazo de node:sqlite para el navegador, sobre sql.js (SQLite compilado a WebAssembly).
let SQL: any;
export function setSqlJs(s: any) {
  SQL = s;
}

class Statement {
  constructor(private db: any, private sql: string) {}
  private bind(params: any[]) {
    return params.map((p) => (p === undefined ? null : typeof p === 'boolean' ? (p ? 1 : 0) : p));
  }
  run(...params: any[]) {
    this.db.run(this.sql, this.bind(params));
    const id = this.db.exec('SELECT last_insert_rowid()')[0]?.values[0][0] ?? 0;
    return { lastInsertRowid: id, changes: this.db.getRowsModified() };
  }
  get(...params: any[]) {
    return this.all(...params)[0];
  }
  all(...params: any[]) {
    const st = this.db.prepare(this.sql);
    try {
      st.bind(this.bind(params));
      const out: any[] = [];
      while (st.step()) out.push(st.getAsObject());
      return out;
    } finally {
      st.free();
    }
  }
}

export class DatabaseSync {
  db: any;
  constructor(_path: string, data?: Uint8Array) {
    if (!SQL) throw new Error('sql.js no inicializado');
    this.db = data ? new SQL.Database(data) : new SQL.Database();
  }
  exec(sql: string) {
    this.db.exec(sql);
  }
  prepare(sql: string) {
    return new Statement(this.db, sql);
  }
  export(): Uint8Array {
    return this.db.export();
  }
}
