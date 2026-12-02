import { DatabaseSync } from 'node:sqlite';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_ASSIGNMENT_CONFIG } from '../config/defaults.js';

export type DB = DatabaseSync;

const here = dirname(fileURLToPath(import.meta.url));

export function openDb(path: string): DB {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  return migrate(new DatabaseSync(path));
}

/** Crea las tablas que falten y la configuración inicial. */
export function migrate(db: DB): DB {
  db.exec(readFileSync(join(here, 'schema.sql'), 'utf8'));
  // Columnas agregadas después de la primera versión (bases ya creadas).
  const cols = new Set((db.prepare('PRAGMA table_info(products)').all() as { name: string }[]).map((c) => c.name));
  for (const c of ['category', 'image_url', 'source_url']) if (!cols.has(c)) db.exec(`ALTER TABLE products ADD COLUMN ${c} TEXT`);
  const ocols = new Set((db.prepare('PRAGMA table_info(orders)').all() as { name: string }[]).map((c) => c.name));
  if (!ocols.has('is_simulation')) db.exec('ALTER TABLE orders ADD COLUMN is_simulation INTEGER NOT NULL DEFAULT 0');
  if (!ocols.has('demo_completed_at')) db.exec('ALTER TABLE orders ADD COLUMN demo_completed_at TEXT');
  const hasConfig = db.prepare('SELECT COUNT(*) AS n FROM config_versions').get() as { n: number };
  if (hasConfig.n === 0) {
    db.prepare(
      'INSERT INTO config_versions (data_json, created_at, created_by, note, active) VALUES (?, ?, ?, ?, 1)',
    ).run(JSON.stringify(DEFAULT_ASSIGNMENT_CONFIG), new Date().toISOString(), 'sistema', 'Configuración inicial');
  }
  return db;
}

const depth = new WeakMap<DB, number>();

/** Ejecuta fn dentro de una transacción (anidable mediante savepoints). */
export function tx<T>(db: DB, fn: () => T): T {
  const d = depth.get(db) ?? 0;
  const sp = `sp${d}`;
  db.exec(d === 0 ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${sp}`);
  depth.set(db, d + 1);
  try {
    const out = fn();
    db.exec(d === 0 ? 'COMMIT' : `RELEASE ${sp}`);
    return out;
  } catch (e) {
    db.exec(d === 0 ? 'ROLLBACK' : `ROLLBACK TO ${sp}; RELEASE ${sp}`);
    throw e;
  } finally {
    depth.set(db, d);
  }
}

export function all<T = any>(db: DB, sql: string, ...params: any[]): T[] {
  return db.prepare(sql).all(...params) as T[];
}
export function get<T = any>(db: DB, sql: string, ...params: any[]): T | undefined {
  return db.prepare(sql).get(...params) as T | undefined;
}
export function run(db: DB, sql: string, ...params: any[]) {
  return db.prepare(sql).run(...params);
}
