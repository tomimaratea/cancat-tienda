import { DatabaseSync } from 'node:sqlite';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_ASSIGNMENT_CONFIG, DEFAULT_ISSUE_REASONS } from '../config/defaults.js';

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
  // Peso y medidas del bulto por SKU (para cotizar el envío). null = pendiente de cargar.
  for (const c of ['weight_grams', 'length_cm', 'width_cm', 'height_cm']) if (!cols.has(c)) db.exec(`ALTER TABLE products ADD COLUMN ${c} INTEGER`);
  // Origen del dato: 'fabricante' (verificado), 'simulado' (demo) o null (pendiente).
  if (!cols.has('package_source')) db.exec('ALTER TABLE products ADD COLUMN package_source TEXT');
  const ocols = new Set((db.prepare('PRAGMA table_info(orders)').all() as { name: string }[]).map((c) => c.name));
  if (!ocols.has('is_simulation')) db.exec('ALTER TABLE orders ADD COLUMN is_simulation INTEGER NOT NULL DEFAULT 0');
  if (!ocols.has('demo_completed_at')) db.exec('ALTER TABLE orders ADD COLUMN demo_completed_at TEXT');
  for (const [c, def] of [['delivery_code', 'TEXT'], ['delivery_code_failures', 'INTEGER NOT NULL DEFAULT 0'], ['delivery_verified_by', 'TEXT'],
    ['delivery_verification_note', 'TEXT'], ['buyer_confirmed_at', 'TEXT'], ['buyer_problem_at', 'TEXT']] as const) {
    if (!ocols.has(c)) db.exec(`ALTER TABLE orders ADD COLUMN ${c} ${def}`);
  }
  // Inicio del plazo total de asignación (se reinicia si hay que reasignar antes de cobrar).
  if (!ocols.has('assignment_started_at')) db.exec('ALTER TABLE orders ADD COLUMN assignment_started_at TEXT');
  // Atribución de origen (un solo referente por pedido) y porcentaje de comisión vigente al comprar.
  if (!ocols.has('origin_code')) db.exec('ALTER TABLE orders ADD COLUMN origin_code TEXT');
  if (!ocols.has('commission_pct')) db.exec('ALTER TABLE orders ADD COLUMN commission_pct REAL');
  if (!ocols.has('cancel_reason_code')) db.exec('ALTER TABLE orders ADD COLUMN cancel_reason_code TEXT');
  const mcols = new Set((db.prepare('PRAGMA table_info(merchants)').all() as { name: string }[]).map((c) => c.name));
  // Vendedor directo CanCat (respaldo de última instancia): no compite en el ranking.
  // Cupo real por franja horaria (null: sin límite por franja).
  if (!mcols.has('orders_per_slot')) db.exec('ALTER TABLE merchants ADD COLUMN orders_per_slot INTEGER');
  // Cómo se avisa al comercio de un pedido nuevo: cartel que interrumpe o aviso en una esquina.
  if (!mcols.has('alert_style')) db.exec("ALTER TABLE merchants ADD COLUMN alert_style TEXT NOT NULL DEFAULT 'cartel'");
  if (!mcols.has('alert_sound')) db.exec('ALTER TABLE merchants ADD COLUMN alert_sound INTEGER NOT NULL DEFAULT 1');
  if (!mcols.has('is_operator')) db.exec('ALTER TABLE merchants ADD COLUMN is_operator INTEGER NOT NULL DEFAULT 0');
  const acols = new Set((db.prepare('PRAGMA table_info(assignment_attempts)').all() as { name: string }[]).map((c) => c.name));
  for (const c of ['responsible', 'reviewed_by', 'reviewed_at', 'review_note', 'offer_reason', 'review_assignee']) if (!acols.has(c)) db.exec(`ALTER TABLE assignment_attempts ADD COLUMN ${c} TEXT`);
  const icols = new Set((db.prepare('PRAGMA table_info(order_issues)').all() as { name: string }[]).map((c) => c.name));
  if (!icols.has('review_assignee')) db.exec('ALTER TABLE order_issues ADD COLUMN review_assignee TEXT');
  // Motivos: se agregan los que falten; los ya existentes conservan lo que haya editado CanCat.
  const now = new Date().toISOString();
  const ins = db.prepare(
    `INSERT OR IGNORE INTO issue_reasons (code, label, responsible, kinds, counts_as_stock, system_only, requires_detail, active, updated_at, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, 'sistema')`,
  );
  for (const r of DEFAULT_ISSUE_REASONS) {
    ins.run(r.code, r.label, r.responsible, r.kinds.join(','), r.countsAsStock ? 1 : 0, r.systemOnly ? 1 : 0, r.requiresDetail ? 1 : 0, now);
  }
  // Bases anteriores: los incidentes atribuibles registrados como eventos pasan a order_issues.
  const nIssues = (db.prepare('SELECT COUNT(*) AS n FROM order_issues').get() as { n: number }).n;
  if (nIssues === 0) {
    db.exec(`INSERT INTO order_issues (order_id, merchant_id, kind, reason_code, responsible, detail, declared_by, created_at)
      SELECT order_id, json_extract(data_json,'$.merchant_id'),
             CASE json_extract(data_json,'$.tipo') WHEN 'faltante' THEN 'faltante' WHEN 'reclamo' THEN 'reclamo' ELSE 'cancelacion' END,
             CASE json_extract(data_json,'$.tipo') WHEN 'faltante' THEN 'faltante_en_entrega' WHEN 'reclamo' THEN 'reclamo_procedente' ELSE 'otro' END,
             'comercio', json_extract(data_json,'$.nota'), actor, created_at
        FROM order_events WHERE type = 'incidente_atribuible'`);
  }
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
