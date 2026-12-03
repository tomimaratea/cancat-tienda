import { ISSUE_KINDS, IssueKind, RESPONSIBLES, Responsible } from '../config/defaults.js';
import { Ctx } from '../context.js';
import { all } from '../db/index.js';
import { ORDER_STATUS, STATUS_LABEL } from '../domain/states.js';
import { parsePesos } from './catalog.js';
import { kindLabel, reasonLabel, responsibleLabel } from './issues.js';
import { getActiveConfig } from './scores.js';

/**
 * Filtros internos de CanCat para pedidos y eventos de falta (rechazos, faltantes de stock,
 * ofertas sin respuesta, cancelaciones, faltas de entrega, faltantes en la entrega y reclamos).
 * El filtrado y las métricas usan motivos y responsables estructurados; el texto libre es detalle.
 */

export const DELIVERY_STATES = {
  no_aplica: 'Sin entrega (no confirmado)',
  pendiente: 'Pendiente de despacho',
  en_camino: 'En camino',
  listo_para_retiro: 'Listo para retirar',
  entregado: 'Entregado',
  falta_entrega: 'Falta de entrega',
  cancelada: 'Cancelada tras confirmar',
} as const;
export type DeliveryState = keyof typeof DELIVERY_STATES;

export interface OpsFilters {
  desde: string | null; // YYYY-MM-DD (hora de Argentina)
  hasta: string | null;
  estado: string | null;
  entrega: DeliveryState | null;
  comercio: string | null;
  importeMin: number | null; // pesos
  importeMax: number | null;
  motivo: string | null;
  tipo: IssueKind | null;
  responsable: Responsible | null;
}

export const FILTER_KEYS = ['desde', 'hasta', 'estado', 'entrega', 'comercio', 'importe_min', 'importe_max', 'motivo', 'tipo', 'responsable'] as const;

const AR_OFFSET = '-03:00';
const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00${AR_OFFSET}`));

export function parseOpsFilters(ctx: Ctx, q: Record<string, unknown>): { filters: OpsFilters; errors: string[] } {
  const errors: string[] = [];
  const str = (k: string) => {
    const v = q[k];
    return typeof v === 'string' && v.trim() ? v.trim() : null;
  };
  let desde = str('desde');
  let hasta = str('hasta');
  if (desde && !isDate(desde)) { errors.push('Fecha "desde" inválida.'); desde = null; }
  if (hasta && !isDate(hasta)) { errors.push('Fecha "hasta" inválida.'); hasta = null; }
  if (desde && hasta && desde > hasta) { [desde, hasta] = [hasta, desde]; errors.push('La fecha "desde" era posterior a "hasta": las invertimos.'); }
  const estado = str('estado');
  const entrega = str('entrega');
  const comercio = str('comercio');
  const motivo = str('motivo');
  const tipo = str('tipo');
  const responsable = str('responsable');
  let importeMin = parsePesos(q.importe_min, 'floor');
  let importeMax = parsePesos(q.importe_max, 'ceil');
  if (str('importe_min') && importeMin === null) errors.push('Importe mínimo inválido.');
  if (str('importe_max') && importeMax === null) errors.push('Importe máximo inválido.');
  if (importeMin !== null && importeMax !== null && importeMin > importeMax) [importeMin, importeMax] = [importeMax, importeMin];
  const merchants = new Set(all<any>(ctx.db, 'SELECT id FROM merchants').map((m) => m.id));
  const reasons = new Set(all<any>(ctx.db, 'SELECT code FROM issue_reasons').map((r) => r.code));
  return {
    filters: {
      desde,
      hasta,
      estado: estado && estado in STATUS_LABEL ? estado : null,
      entrega: entrega && entrega in DELIVERY_STATES ? (entrega as DeliveryState) : null,
      comercio: comercio && merchants.has(comercio) ? comercio : null,
      importeMin,
      importeMax,
      motivo: motivo && reasons.has(motivo) ? motivo : null,
      tipo: tipo && tipo in ISSUE_KINDS ? (tipo as IssueKind) : null,
      responsable: responsable && responsable in RESPONSIBLES ? (responsable as Responsible) : null,
    },
    errors,
  };
}

export function toQuery(f: OpsFilters): Record<string, string> {
  return {
    desde: f.desde ?? '', hasta: f.hasta ?? '', estado: f.estado ?? '', entrega: f.entrega ?? '', comercio: f.comercio ?? '',
    importe_min: f.importeMin === null ? '' : String(f.importeMin), importe_max: f.importeMax === null ? '' : String(f.importeMax),
    motivo: f.motivo ?? '', tipo: f.tipo ?? '', responsable: f.responsable ?? '',
  };
}

/** Filtros activos para mostrar y quitar uno a uno (key = parámetros a vaciar). */
export function activeOpsFilters(ctx: Ctx, f: OpsFilters, fmtPesos: (n: number) => string): { keys: string[]; label: string }[] {
  const out: { keys: string[]; label: string }[] = [];
  if (f.desde || f.hasta) out.push({ keys: ['desde', 'hasta'], label: `Fecha: ${f.desde ?? '…'} a ${f.hasta ?? '…'}` });
  if (f.estado) out.push({ keys: ['estado'], label: `Estado: ${STATUS_LABEL[f.estado as keyof typeof STATUS_LABEL]}` });
  if (f.entrega) out.push({ keys: ['entrega'], label: `Entrega: ${DELIVERY_STATES[f.entrega]}` });
  if (f.comercio) {
    const m = all<any>(ctx.db, 'SELECT trade_name FROM merchants WHERE id = ?', f.comercio)[0];
    out.push({ keys: ['comercio'], label: `Comercio: ${m?.trade_name ?? f.comercio}` });
  }
  if (f.importeMin !== null || f.importeMax !== null) {
    out.push({ keys: ['importe_min', 'importe_max'], label: `Importe: ${f.importeMin === null ? '…' : fmtPesos(f.importeMin)} a ${f.importeMax === null ? '…' : fmtPesos(f.importeMax)}` });
  }
  if (f.motivo) out.push({ keys: ['motivo'], label: `Motivo: ${reasonLabel(ctx, f.motivo)}` });
  if (f.tipo) out.push({ keys: ['tipo'], label: `Tipo: ${kindLabel(f.tipo)}` });
  if (f.responsable) out.push({ keys: ['responsable'], label: `Responsable: ${responsibleLabel(f.responsable)}` });
  return out;
}

const dayStart = (d: string) => new Date(`${d}T00:00:00${AR_OFFSET}`).toISOString();
const dayEnd = (d: string) => new Date(Date.parse(`${d}T00:00:00${AR_OFFSET}`) + 86400_000).toISOString();

export function deliveryState(o: { status: string; confirmed_at: string | null; demo_completed_at: string | null }, hasDeliveryFailure: boolean): DeliveryState {
  if (hasDeliveryFailure) return 'falta_entrega';
  switch (o.status) {
    case ORDER_STATUS.ENTREGADO: return 'entregado';
    case ORDER_STATUS.ENVIADO: return 'en_camino';
    case ORDER_STATUS.LISTO_PARA_RETIRO: return 'listo_para_retiro';
    case ORDER_STATUS.CONFIRMADO:
    case ORDER_STATUS.DEMO_COMPLETADA: return 'pendiente';
    case ORDER_STATUS.CANCELADO: return o.confirmed_at || o.demo_completed_at ? 'cancelada' : 'no_aplica';
    case ORDER_STATUS.ARREPENTIMIENTO_SOLICITADO: return 'entregado';
    default: return 'no_aplica';
  }
}

const amount = (o: any) => o.total_cents ?? o.subtotal_cents;

/** Pedidos con sus motivos asociados (cancelación, intentos e incidencias) y estado de entrega. */
function ordersWithContext(ctx: Ctx) {
  const db = ctx.db;
  const orders = all<any>(db, 'SELECT o.*, m.trade_name FROM orders o LEFT JOIN merchants m ON m.id = o.assigned_merchant_id ORDER BY o.created_at DESC');
  const reasonsByOrder = new Map<string, Set<string>>();
  const add = (id: string, code: string | null) => {
    if (!code) return;
    if (!reasonsByOrder.has(id)) reasonsByOrder.set(id, new Set());
    reasonsByOrder.get(id)!.add(code);
  };
  for (const a of all<any>(db, "SELECT order_id, reason_code FROM assignment_attempts WHERE outcome IN ('rechazado','sin_stock','sin_respuesta')")) add(a.order_id, a.reason_code);
  const failures = new Set<string>();
  for (const i of all<any>(db, 'SELECT order_id, reason_code, kind FROM order_issues')) {
    add(i.order_id, i.reason_code);
    if (i.kind === 'falta_entrega') failures.add(i.order_id);
  }
  return orders.map((o) => {
    add(o.id, o.cancel_reason_code);
    return { ...o, amount_cents: amount(o), reasons: [...(reasonsByOrder.get(o.id) ?? [])], delivery_state: deliveryState(o, failures.has(o.id)) as DeliveryState };
  });
}

export function filterOrders(ctx: Ctx, f: OpsFilters) {
  return ordersWithContext(ctx).filter((o) =>
    (!f.desde || o.created_at >= dayStart(f.desde))
    && (!f.hasta || o.created_at < dayEnd(f.hasta))
    && (!f.estado || o.status === f.estado)
    && (!f.entrega || o.delivery_state === f.entrega)
    && (!f.comercio || o.assigned_merchant_id === f.comercio)
    && (f.importeMin === null || o.amount_cents >= f.importeMin * 100)
    && (f.importeMax === null || o.amount_cents <= f.importeMax * 100)
    && (!f.motivo || o.reasons.includes(f.motivo)));
}

export interface IssueEvent {
  source: 'intento' | 'incidencia' | 'pedido';
  id: number | string;
  at: string;
  kind: IssueKind;
  orderId: string;
  publicCode: string;
  merchantId: string | null;
  merchantName: string | null;
  reasonCode: string | null;
  responsible: Responsible;
  /** El comercio declaró una causa ajena y CanCat todavía no lo revisó. */
  pendingReview: boolean;
  reviewed: { by: string; at: string; note: string } | null;
  /** Caso sin responsable firme (a determinar, o causa ajena declarada) que CanCat debe revisar. */
  needsReview: boolean;
  /** Revisor interno asignado y plazo de revisión (issueReviewHours desde el evento). */
  assignee: string | null;
  dueAt: string | null;
  overdue: boolean;
  /** Reclasificaciones con evidencia, autor y fecha. */
  history: { before: string | null; after: string; evidence: string; reviewer: string; at: string }[];
  detail: string | null;
  amountCents: number;
  orderStatus: string;
  deliveryState: DeliveryState;
  isSimulation: boolean;
}

/** Todos los eventos de falta con motivo y responsable estructurados. */
export function listIssueEvents(ctx: Ctx, f: OpsFilters): IssueEvent[] {
  const db = ctx.db;
  const orders = new Map(ordersWithContext(ctx).map((o) => [o.id, o]));
  const merchants = new Map(all<any>(db, 'SELECT id, trade_name FROM merchants').map((m) => [m.id, m.trade_name]));
  const reasonResp = new Map(all<any>(db, 'SELECT code, responsible FROM issue_reasons').map((r) => [r.code, r.responsible as Responsible]));
  const events: IssueEvent[] = [];
  const reviewHours = getActiveConfig(ctx).cfg.issueReviewHours ?? 48;
  const nowMs = ctx.clock.now().getTime();
  const hist = new Map<string, IssueEvent['history']>();
  for (const h of all<any>(db, 'SELECT * FROM issue_reviews ORDER BY id')) {
    const k = `${h.source}:${h.ref_id}`;
    hist.set(k, [...(hist.get(k) ?? []), { before: h.before, after: h.after, evidence: h.evidence, reviewer: h.reviewer, at: h.created_at }]);
  }
  const review = (source: 'intento' | 'incidencia', id: number, at: string, responsible: Responsible, pending: boolean, reviewedAt: string | null, assignee: string | null) => {
    const needs = !reviewedAt && (pending || responsible === 'a_determinar');
    const due = needs ? new Date(Date.parse(at) + reviewHours * 3600_000).toISOString() : null;
    return { needsReview: needs, assignee: assignee ?? null, dueAt: due, overdue: !!due && nowMs > Date.parse(due), history: hist.get(`${source}:${id}`) ?? [] };
  };
  const base = (o: any) => ({
    orderId: o.id, publicCode: o.public_code, amountCents: o.amount_cents, orderStatus: o.status,
    deliveryState: o.delivery_state, isSimulation: !!o.is_simulation,
  });

  for (const a of all<any>(db, "SELECT * FROM assignment_attempts WHERE outcome IN ('rechazado','sin_stock','sin_respuesta')")) {
    const o = orders.get(a.order_id);
    if (!o) continue;
    const responsible = (a.responsible ?? reasonResp.get(a.reason_code) ?? 'comercio') as Responsible;
    events.push({
      source: 'intento', id: a.id, at: a.responded_at ?? a.offered_at,
      kind: a.outcome === 'rechazado' ? 'rechazo' : a.outcome,
      merchantId: a.merchant_id, merchantName: merchants.get(a.merchant_id) ?? a.merchant_id,
      reasonCode: a.reason_code, responsible,
      pendingReview: a.outcome !== 'sin_respuesta' && responsible !== 'comercio' && !a.reviewed_at,
      reviewed: a.reviewed_at ? { by: a.reviewed_by, at: a.reviewed_at, note: a.review_note } : null,
      ...review('intento', a.id, a.responded_at ?? a.offered_at, responsible, a.outcome !== 'sin_respuesta' && responsible !== 'comercio' && !a.reviewed_at, a.reviewed_at, a.review_assignee),
      detail: a.reason ?? null, ...base(o),
    });
  }
  const withIssueCancel = new Set<string>();
  for (const i of all<any>(db, 'SELECT * FROM order_issues')) {
    const o = orders.get(i.order_id);
    if (!o) continue;
    if (i.kind === 'cancelacion') withIssueCancel.add(i.order_id);
    events.push({
      source: 'incidencia', id: i.id, at: i.created_at, kind: i.kind,
      merchantId: i.merchant_id, merchantName: i.merchant_id ? merchants.get(i.merchant_id) ?? i.merchant_id : null,
      reasonCode: i.reason_code, responsible: i.responsible,
      pendingReview: String(i.declared_by).startsWith('comercio:') && i.responsible !== 'comercio' && !i.reviewed_at,
      reviewed: i.reviewed_at ? { by: i.reviewed_by, at: i.reviewed_at, note: i.review_note } : null,
      ...review('incidencia', i.id, i.created_at, i.responsible, String(i.declared_by).startsWith('comercio:') && i.responsible !== 'comercio' && !i.reviewed_at, i.reviewed_at, i.review_assignee),
      detail: i.detail, ...base(o),
    });
  }
  // Cancelaciones del sistema o del comprador (sin incidencia registrada): sin comercio
  // disponible, reserva vencida sin pago, cancelación del comprador. Nunca se atribuyen al comercio.
  for (const o of orders.values()) {
    if (o.status !== ORDER_STATUS.CANCELADO || withIssueCancel.has(o.id)) continue;
    const code = o.cancel_reason_code ?? (o.cancel_reason === 'sin_comercio_disponible' ? 'sin_comercio_disponible'
      : o.cancel_reason === 'reserva_vencida_sin_pago' ? 'reserva_vencida_sin_pago'
        : o.cancel_reason === 'cancelado_por_cliente' ? 'cancelacion_comprador' : null);
    const responsible = (code ? reasonResp.get(code) : undefined) ?? 'a_determinar';
    events.push({
      source: 'pedido', id: o.id, at: o.updated_at, kind: 'cancelacion',
      merchantId: o.assigned_merchant_id, merchantName: o.trade_name ?? null,
      reasonCode: code, responsible: responsible === 'comercio' ? 'a_determinar' : responsible,
      pendingReview: false, reviewed: null, needsReview: false, assignee: null, dueAt: null, overdue: false, history: [], detail: null, ...base(o),
    });
  }

  return events
    .filter((e) =>
      (!f.desde || e.at >= dayStart(f.desde))
      && (!f.hasta || e.at < dayEnd(f.hasta))
      && (!f.estado || e.orderStatus === f.estado)
      && (!f.entrega || e.deliveryState === f.entrega)
      && (!f.comercio || e.merchantId === f.comercio)
      && (f.importeMin === null || e.amountCents >= f.importeMin * 100)
      && (f.importeMax === null || e.amountCents <= f.importeMax * 100)
      && (!f.motivo || e.reasonCode === f.motivo)
      && (!f.tipo || e.kind === f.tipo)
      && (!f.responsable || e.responsible === f.responsable))
    .sort((a, b) => b.at.localeCompare(a.at));
}

/** Métricas sobre los eventos ya filtrados: por motivo, por responsable y por comercio. */
export function summarizeEvents(ctx: Ctx, events: IssueEvent[]) {
  const count = <K extends string>(key: (e: IssueEvent) => K | null) => {
    const m = new Map<K, number>();
    for (const e of events) {
      const k = key(e);
      if (k) m.set(k, (m.get(k) ?? 0) + 1);
    }
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  };
  const byMerchant = new Map<string, { name: string; attributable: number; other: number; pending: number }>();
  for (const e of events) {
    if (!e.merchantId) continue;
    const row = byMerchant.get(e.merchantId) ?? { name: e.merchantName ?? e.merchantId, attributable: 0, other: 0, pending: 0 };
    if (e.responsible === 'comercio') row.attributable++;
    else row.other++;
    if (e.pendingReview) row.pending++;
    byMerchant.set(e.merchantId, row);
  }
  return {
    total: events.length,
    byReason: count((e) => e.reasonCode).map(([code, n]) => ({ code, label: reasonLabel(ctx, code), n })),
    byResponsible: count((e) => e.responsible).map(([code, n]) => ({ code, label: responsibleLabel(code), n })),
    byKind: count((e) => e.kind).map(([code, n]) => ({ code, label: kindLabel(code), n })),
    byMerchant: [...byMerchant.entries()].map(([id, r]) => ({ id, ...r })).sort((a, b) => b.attributable - a.attributable || b.other - a.other),
    needsReview: events.filter((e) => e.needsReview).length,
    overdue: events.filter((e) => e.overdue).length,
    pendingReview: events.filter((e) => e.pendingReview).length,
  };
}
