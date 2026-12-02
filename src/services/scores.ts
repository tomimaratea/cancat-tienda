import { AssignmentConfig, STORE_CONFIG } from '../config/defaults.js';
import { Ctx } from '../context.js';
import { all, get, run } from '../db/index.js';
import { computeScore, MerchantMetrics, ScoreBreakdown, validateConfig } from '../domain/scoring.js';

export interface ActiveConfig {
  id: number;
  cfg: AssignmentConfig;
}

export function getActiveConfig(ctx: Ctx): ActiveConfig {
  const row = get<{ id: number; data_json: string }>(
    ctx.db,
    'SELECT id, data_json FROM config_versions WHERE active = 1 ORDER BY id DESC LIMIT 1',
  );
  if (!row) throw new Error('No hay configuración activa');
  return { id: row.id, cfg: JSON.parse(row.data_json) };
}

export function getConfigVersion(ctx: Ctx, id: number): ActiveConfig {
  const row = get<{ id: number; data_json: string }>(ctx.db, 'SELECT id, data_json FROM config_versions WHERE id = ?', id);
  if (!row) throw new Error(`Configuración ${id} inexistente`);
  return { id: row.id, cfg: JSON.parse(row.data_json) };
}

/** Crea y activa una nueva versión de configuración (las anteriores quedan como historial). */
export function saveConfig(ctx: Ctx, cfg: AssignmentConfig, by: string, note: string): { ok: true; id: number } | { ok: false; errors: string[] } {
  const errors = validateConfig(cfg);
  if (errors.length) return { ok: false, errors };
  run(ctx.db, 'UPDATE config_versions SET active = 0 WHERE active = 1');
  const r = run(
    ctx.db,
    'INSERT INTO config_versions (data_json, created_at, created_by, note, active) VALUES (?, ?, ?, ?, 1)',
    JSON.stringify(cfg), ctx.clock.now().toISOString(), by, note,
  );
  return { ok: true, id: Number(r.lastInsertRowid) };
}

/**
 * Reúne métricas objetivas del comercio en la ventana configurada:
 * historial previo (merchant_metric_history) + actividad registrada por la tienda.
 */
export function collectMetrics(ctx: Ctx, merchantId: string, cfg: AssignmentConfig): MerchantMetrics {
  const now = ctx.clock.now();
  const since = new Date(now.getTime() - cfg.metricsWindowDays * 86400_000).toISOString();
  const db = ctx.db;

  const h = get<any>(
    db,
    `SELECT COALESCE(SUM(offers),0) offers, COALESCE(SUM(accepted_in_time),0) accepted_in_time,
            COALESCE(SUM(stock_failures),0) stock_failures, COALESCE(SUM(fulfilled),0) fulfilled,
            COALESCE(SUM(fulfilled_on_time),0) fulfilled_on_time,
            COALESCE(SUM(attributable_incidents),0) attributable_incidents,
            COALESCE(SUM(tickets),0) tickets, COALESCE(SUM(tickets_resolved_in_sla),0) tickets_resolved_in_sla,
            COALESCE(SUM(inventory_days),0) inventory_days, COALESCE(SUM(inventory_days_fresh),0) inventory_days_fresh
       FROM merchant_metric_history WHERE merchant_id = ? AND period_end >= ?`,
    merchantId, since,
  );

  // Intentos de asignación. Un rechazo cuyo responsable no es el comercio (operador logístico,
  // fuerza mayor, CanCat, comprador) o que está "a determinar" NO cuenta: ni como oferta ni
  // como falla. Los registros anteriores sin responsable toman el del catálogo de motivos.
  const att = get<any>(
    db,
    `SELECT SUM(CASE WHEN a.outcome = 'aceptado' OR eff = 'comercio' THEN 1 ELSE 0 END) offers,
            SUM(CASE WHEN a.outcome = 'aceptado' THEN 1 ELSE 0 END) accepted,
            SUM(CASE WHEN a.outcome = 'sin_stock' AND eff = 'comercio' THEN 1 ELSE 0 END) no_stock
       FROM (SELECT a.*, COALESCE(a.responsible, r.responsible, 'comercio') eff
               FROM assignment_attempts a LEFT JOIN issue_reasons r ON r.code = a.reason_code
              WHERE a.merchant_id = ? AND a.offered_at >= ?
                AND a.outcome IN ('aceptado','rechazado','sin_stock','sin_respuesta')) a`,
    merchantId, since,
  );

  const ful = get<any>(
    db,
    `SELECT COUNT(*) fulfilled,
            SUM(CASE WHEN delivery_due_at IS NULL OR delivered_at <= delivery_due_at THEN 1 ELSE 0 END) on_time
       FROM orders WHERE assigned_merchant_id = ? AND delivered_at IS NOT NULL AND delivered_at >= ?`,
    merchantId, since,
  );

  // Cancelaciones, faltas de entrega, faltantes y reclamos ATRIBUIBLES al comercio
  // (order_issues con responsable "comercio"). Los de otros responsables o "a determinar" no
  // cuentan. Se deduplica: un pedido con varios eventos cuenta como un pedido con falla, y los
  // faltantes se cuentan una vez por pedido y motivo.
  const inc = get<any>(
    db,
    `SELECT COUNT(DISTINCT i.order_id) n,
            COUNT(DISTINCT CASE WHEN r.counts_as_stock = 1 THEN i.order_id || '|' || i.reason_code END) faltantes
       FROM order_issues i JOIN issue_reasons r ON r.code = i.reason_code
      WHERE i.merchant_id = ? AND i.responsible = 'comercio' AND i.created_at >= ?`,
    merchantId, since,
  );
  // Universo: pedidos entregados más pedidos con falla atribuible, cada uno una sola vez.
  const due = get<{ n: number }>(
    db,
    `SELECT COUNT(*) n FROM (
       SELECT id FROM orders WHERE assigned_merchant_id = ? AND delivered_at IS NOT NULL AND delivered_at >= ?
       UNION
       SELECT order_id FROM order_issues WHERE merchant_id = ? AND responsible = 'comercio' AND created_at >= ?)`,
    merchantId, since, merchantId, since,
  )!;

  const slaMs = STORE_CONFIG.support.slaHours * 3600_000;
  const tk = all<any>(
    db,
    `SELECT created_at, resolved_at FROM support_tickets WHERE derived_merchant_id = ? AND created_at >= ?`,
    merchantId, since,
  );
  const ticketsResolvedInSla = tk.filter(
    (t) => t.resolved_at && Date.parse(t.resolved_at) - Date.parse(t.created_at) <= slaMs,
  ).length;
  // Derivaciones abiertas que todavía están dentro del plazo no cuentan aún.
  const ticketsCounted = tk.filter(
    (t) => t.resolved_at || now.getTime() - Date.parse(t.created_at) > slaMs,
  ).length;

  // Frescura actual del inventario: cuenta como un día observado.
  const inv = get<any>(
    db,
    `SELECT COUNT(*) n, SUM(CASE WHEN updated_at >= ? THEN 1 ELSE 0 END) fresh
       FROM merchant_inventory WHERE merchant_id = ? AND offered = 1`,
    new Date(now.getTime() - cfg.maxInventoryAgeHours * 3600_000).toISOString(), merchantId,
  );
  const todayObserved = inv.n > 0 ? 1 : 0;
  const todayFresh = inv.n > 0 && inv.fresh === inv.n ? 1 : 0;

  const comp = get<any>(db, 'SELECT * FROM merchant_compliance WHERE merchant_id = ?', merchantId);

  return {
    offers: h.offers + (att.offers ?? 0),
    acceptedInTime: h.accepted_in_time + (att.accepted ?? 0),
    stockFailures: h.stock_failures + (att.no_stock ?? 0) + (inc.faltantes ?? 0),
    // Historial previo: se asume que sus incidentes fueron pedidos no entregados (aproximación).
    dueOrders: h.fulfilled + h.attributable_incidents + due.n,
    fulfilled: h.fulfilled + ful.fulfilled,
    fulfilledOnTime: h.fulfilled_on_time + (ful.on_time ?? 0),
    attributableIncidents: h.attributable_incidents + inc.n,
    tickets: h.tickets + ticketsCounted,
    ticketsResolvedInSla: h.tickets_resolved_in_sla + ticketsResolvedInSla,
    inventoryDays: h.inventory_days + todayObserved,
    inventoryDaysFresh: h.inventory_days_fresh + todayFresh,
    trainingsRequired: comp?.trainings_required ?? 0,
    trainingsCompleted: comp?.trainings_completed ?? 0,
    brandAuditItemsTotal: comp?.brand_audit_items_total ?? 0,
    brandAuditItemsPassed: comp?.brand_audit_items_passed ?? 0,
  };
}

export interface ScoreSnapshot {
  id: number;
  merchantId: string;
  score: number;
  computedAt: string;
  breakdown: ScoreBreakdown;
}

export function recalculateScore(ctx: Ctx, merchantId: string, active = getActiveConfig(ctx)): ScoreSnapshot {
  const metrics = collectMetrics(ctx, merchantId, active.cfg);
  const breakdown = computeScore(metrics, active.cfg);
  const computedAt = ctx.clock.now().toISOString();
  const r = run(
    ctx.db,
    'INSERT INTO merchant_score_snapshots (merchant_id, config_version_id, computed_at, score, factors_json) VALUES (?, ?, ?, ?, ?)',
    merchantId, active.id, computedAt, breakdown.score, JSON.stringify(breakdown),
  );
  return { id: Number(r.lastInsertRowid), merchantId, score: breakdown.score, computedAt, breakdown };
}

/** Último puntaje vigente (misma versión de configuración y no vencido) o uno nuevo. */
export function currentScore(ctx: Ctx, merchantId: string, active = getActiveConfig(ctx)): ScoreSnapshot {
  const minDate = new Date(ctx.clock.now().getTime() - active.cfg.scoreMaxAgeHours * 3600_000).toISOString();
  const row = get<any>(
    ctx.db,
    `SELECT * FROM merchant_score_snapshots
      WHERE merchant_id = ? AND config_version_id = ? AND computed_at >= ?
      ORDER BY id DESC LIMIT 1`,
    merchantId, active.id, minDate,
  );
  if (row) {
    return { id: row.id, merchantId, score: row.score, computedAt: row.computed_at, breakdown: JSON.parse(row.factors_json) };
  }
  return recalculateScore(ctx, merchantId, active);
}

export function recalculateAll(ctx: Ctx): ScoreSnapshot[] {
  const active = getActiveConfig(ctx);
  return all<{ id: string }>(ctx.db, "SELECT id FROM merchants WHERE status != 'baja' AND is_operator = 0").map((m) =>
    recalculateScore(ctx, m.id, active),
  );
}
