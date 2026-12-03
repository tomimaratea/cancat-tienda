import { Ctx } from '../context.js';
import { all, get } from '../db/index.js';
import { AssignmentConfig, DEFAULT_ASSIGNMENT_CONFIG } from '../config/defaults.js';
import { Evaluation, haversineKm } from '../domain/ranking.js';

/**
 * Regla de arranque para comercios nuevos.
 *
 * Por zona (radio configurable alrededor del domicilio del pedido), 1 de cada `newMerchantOfferEvery` pedidos se ofrece primero a un comercio nuevo
 * elegible (stock confirmado y actualizado, cobertura, modalidad, logística, capacidad y puntaje
 * mínimo: los mismos controles que el ranking general). Si hay varios, rotan. Si ninguno puede,
 * el pedido sigue con el ranking general en la misma corrida, sin esperar.
 *
 * Un comercio deja de ser nuevo cuando acumula `newMerchantThresholdOffers` ofertas con
 * resultado evaluable: entregas, más rechazos o vencimientos atribuibles al local, más
 * cancelaciones atribuibles al local. No cuentan las fallas de CanCat, del comprador ni de la
 * logística externa, ni los pedidos de demostración que no se entregan.
 */

export const OFFER_REASON = {
  ranking: 'Ranking general (puntaje y rotación)',
  arranque: 'Arranque: comercio nuevo (1 de cada N pedidos de la zona)',
  respaldo_cancat: 'Respaldo de última instancia: CanCat vende directo',
} as const;
export type OfferReason = keyof typeof OFFER_REASON;

export function onboardingConfig(cfg: Partial<AssignmentConfig>) {
  return {
    every: cfg.newMerchantOfferEvery ?? DEFAULT_ASSIGNMENT_CONFIG.newMerchantOfferEvery,
    threshold: cfg.newMerchantThresholdOffers ?? DEFAULT_ASSIGNMENT_CONFIG.newMerchantThresholdOffers,
    radiusKm: cfg.newMerchantZoneRadiusKm ?? DEFAULT_ASSIGNMENT_CONFIG.newMerchantZoneRadiusKm,
  };
}

/** Minutos sin que un comercio acepte antes de pasar el pedido a CanCat (0: desactivado). */
export function fallbackMinutes(cfg: Partial<AssignmentConfig>) {
  return cfg.cancatFallbackMinutes ?? DEFAULT_ASSIGNMENT_CONFIG.cancatFallbackMinutes;
}

export interface EvaluableOffers {
  total: number;
  delivered: number;
  attributableRejections: number;
  attributableCancellations: number;
  /** Del historial previo cargado para el comercio (entregas + ofertas no aceptadas a tiempo). */
  history: number;
}

/** Ofertas con resultado evaluable, sin contar fallas ajenas al local. */
export function evaluableOffers(ctx: Ctx, merchantId: string): EvaluableOffers {
  const db = ctx.db;
  const delivered = get<{ n: number }>(db,
    `SELECT COUNT(DISTINCT a.order_id) n FROM assignment_attempts a JOIN orders o ON o.id = a.order_id
      WHERE a.merchant_id = ? AND a.outcome = 'aceptado' AND o.assigned_merchant_id = a.merchant_id AND o.status = 'entregado'`,
    merchantId)!.n;
  const attributableRejections = get<{ n: number }>(db,
    `SELECT COUNT(*) n FROM assignment_attempts a LEFT JOIN issue_reasons r ON r.code = a.reason_code
      WHERE a.merchant_id = ? AND a.outcome IN ('rechazado', 'sin_stock', 'sin_respuesta')
        AND COALESCE(a.responsible, r.responsible, 'comercio') = 'comercio'`,
    merchantId)!.n;
  const attributableCancellations = get<{ n: number }>(db,
    `SELECT COUNT(DISTINCT i.order_id) n FROM order_issues i JOIN orders o ON o.id = i.order_id
      WHERE o.assigned_merchant_id = ? AND i.kind = 'cancelacion' AND i.responsible = 'comercio' AND o.status = 'cancelado'`,
    merchantId)!.n;
  const h = get<{ ful: number | null; offers: number | null; acc: number | null }>(db,
    'SELECT SUM(fulfilled) ful, SUM(offers) offers, SUM(accepted_in_time) acc FROM merchant_metric_history WHERE merchant_id = ?',
    merchantId)!;
  const history = (h.ful ?? 0) + Math.max(0, (h.offers ?? 0) - (h.acc ?? 0));
  return { total: delivered + attributableRejections + attributableCancellations + history, delivered, attributableRejections, attributableCancellations, history };
}

export function isNewMerchant(ctx: Ctx, merchantId: string, cfg: Partial<AssignmentConfig>) {
  return evaluableOffers(ctx, merchantId).total < onboardingConfig(cfg).threshold;
}

/**
 * Pedidos de la zona: los que ya pasaron por asignación (su primera corrida) con domicilio a
 * menos de `radiusKm` del domicilio de este pedido, más este. Se usa el centroide del código postal.
 */
export function ordersInZone(ctx: Ctx, order: { id: string; postal_code: string }, radiusKm: number) {
  const here = get<{ lat: number; lng: number }>(ctx.db, 'SELECT lat, lng FROM postal_codes WHERE code = ?', order.postal_code);
  const prev = all<{ lat: number | null; lng: number | null; postal_code: string }>(ctx.db,
    `SELECT DISTINCT o.id, o.postal_code, p.lat, p.lng FROM orders o JOIN assignment_runs r ON r.order_id = o.id
       LEFT JOIN postal_codes p ON p.code = o.postal_code WHERE o.id != ?`, order.id);
  const near = prev.filter((o) => here && o.lat !== null && o.lng !== null
    ? haversineKm(here, { lat: o.lat, lng: o.lng! }) <= radiusKm
    : o.postal_code === order.postal_code);
  return near.length + 1;
}

/** Ofertas de arranque recibidas (para rotar entre nuevos y para el panel). */
export function onboardingOffers(ctx: Ctx, merchantId: string) {
  return get<{ n: number; last: string | null }>(ctx.db,
    "SELECT COUNT(*) n, MAX(offered_at) last FROM assignment_attempts WHERE merchant_id = ? AND offer_reason = 'arranque'", merchantId)!;
}

export interface OnboardingDecision {
  zona: string;
  pedidoDeLaZona: number;
  cadaN: number;
  turno: boolean;
  nuevosElegibles: string[];
  elegido: string | null;
  motivo: string;
}

/**
 * Se llama una sola vez por pedido, en su primera oferta. Cuenta el pedido en su zona y, si le
 * toca el turno de arranque, elige al comercio nuevo elegible que menos ofertas de arranque recibió.
 */
export function decideOnboarding(ctx: Ctx, order: { id: string; postal_code: string }, evals: Evaluation[], cfg: Partial<AssignmentConfig>): OnboardingDecision {
  const { every, radiusKm } = onboardingConfig(cfg);
  const zona = `${radiusKm} km alrededor del CP ${order.postal_code}`;
  const n = ordersInZone(ctx, order, radiusKm);
  const turno = every > 0 && n % every === 0;
  const base = { zona, pedidoDeLaZona: n, cadaN: every, turno };
  if (!turno) return { ...base, nuevosElegibles: [], elegido: null, motivo: every > 0 ? `No le toca: pedido ${n} de la zona` : 'Regla de arranque desactivada' };
  const nuevos = evals
    .filter((e) => e.eligible && isNewMerchant(ctx, e.merchantId, cfg))
    .map((e) => ({ id: e.merchantId, ...onboardingOffers(ctx, e.merchantId) }))
    .sort((a, b) => a.n - b.n || (a.last ? Date.parse(a.last) : 0) - (b.last ? Date.parse(b.last) : 0) || a.id.localeCompare(b.id));
  if (!nuevos.length) return { ...base, nuevosElegibles: [], elegido: null, motivo: 'Turno de arranque sin comercios nuevos elegibles: sigue el ranking general' };
  return { ...base, nuevosElegibles: nuevos.map((x) => x.id), elegido: nuevos[0].id, motivo: 'Turno de arranque: se ofrece primero a un comercio nuevo' };
}

/** Resumen por comercio para el panel interno. */
export function onboardingSummary(ctx: Ctx, merchantId: string, cfg: Partial<AssignmentConfig>) {
  const ev = evaluableOffers(ctx, merchantId);
  const { threshold } = onboardingConfig(cfg);
  const offers = all<{ offer_reason: string | null; n: number }>(ctx.db,
    'SELECT offer_reason, COUNT(*) n FROM assignment_attempts WHERE merchant_id = ? GROUP BY offer_reason', merchantId);
  const byReason = (r: string) => offers.filter((o) => (o.offer_reason ?? 'ranking') === r).reduce((a, o) => a + o.n, 0);
  return { evaluable: ev, threshold, isNew: ev.total < threshold, opportunities: byReason('ranking') + byReason('arranque'), ranking: byReason('ranking'), arranque: byReason('arranque') };
}
