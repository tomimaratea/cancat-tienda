import { AssignmentConfig, SCORE_FACTORS, ScoreFactor } from '../config/defaults.js';

/**
 * Insumos objetivos y verificables del puntaje de un comercio.
 *
 * Deliberadamente NO incluye volumen de compra mayorista ni precios de reventa:
 * la firma de `computeScore` hace imposible que influyan en la asignación.
 */
export interface MerchantMetrics {
  /** Ofertas de pedido recibidas en la ventana. */
  offers: number;
  /** Ofertas aceptadas dentro del plazo. */
  acceptedInTime: number;
  /** Ofertas rechazadas por falta de stock declarado + faltantes detectados tras aceptar. */
  stockFailures: number;
  /**
   * Universo: pedidos que el comercio tenía que cumplir (entregados, más los que tuvieron una
   * falla atribuible). Cada pedido cuenta una sola vez.
   */
  dueOrders: number;
  /** Pedidos entregados o retirados. */
  fulfilled: number;
  /** Pedidos entregados dentro del plazo comprometido. */
  fulfilledOnTime: number;
  /**
   * Pedidos con al menos una falla ATRIBUIBLE al comercio (no entregado, cancelación, faltante o
   * reclamo procedente). Se deduplica por pedido: varios eventos del mismo pedido cuentan una vez.
   */
  attributableIncidents: number;
  /** Consultas/reclamos derivados al comercio. */
  tickets: number;
  /** Derivaciones resueltas dentro del plazo de atención. */
  ticketsResolvedInSla: number;
  /** Días observados de inventario y días en que estuvo actualizado dentro del plazo exigido. */
  inventoryDays: number;
  inventoryDaysFresh: number;
  /** Capacitación obligatoria y auditoría objetiva de presentación de marca. */
  trainingsRequired: number;
  trainingsCompleted: number;
  brandAuditItemsTotal: number;
  brandAuditItemsPassed: number;
}

export interface ScoreBreakdown {
  score: number; // 0-100
  factors: Record<
    ScoreFactor,
    { value: number; weight: number; contribution: number; detail: Record<string, number> }
  >;
  inputs: MerchantMetrics;
}

/** Proporción suavizada: sin datos devuelve `prior`; con muchos datos tiende a successes/n. */
export function smoothedRatio(successes: number, n: number, prior: number, k: number): number {
  if (n < 0 || successes < 0) throw new Error('Métricas negativas');
  const s = Math.min(successes, n);
  return (s + prior * k) / (n + k);
}

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const round4 = (x: number) => Math.round(x * 10000) / 10000;

export function computeScore(m: MerchantMetrics, cfg: AssignmentConfig): ScoreBreakdown {
  const { prior, priorWeight: k } = cfg;

  const confiabilidadStock = smoothedRatio(m.offers - m.stockFailures, m.offers, prior, k);
  const frescura = smoothedRatio(m.inventoryDaysFresh, m.inventoryDays, prior, k);
  const inventario =
    cfg.subWeights.inventario.confiabilidad_stock * confiabilidadStock +
    cfg.subWeights.inventario.frescura_actualizacion * frescura;

  const aceptacion = smoothedRatio(m.acceptedInTime, m.offers, prior, k);
  const cumplimiento = smoothedRatio(m.fulfilledOnTime, m.fulfilled, prior, k);
  const plazos =
    cfg.subWeights.aceptacion_y_plazos.aceptacion_en_plazo * aceptacion +
    cfg.subWeights.aceptacion_y_plazos.cumplimiento_en_plazo * cumplimiento;

  // Entregas a tiempo: solo sobre lo entregado (una entrega tardía pesa acá).
  // Pedidos con falla: sobre el universo de pedidos que correspondía cumplir (un no entregado
  // pesa acá y no también como "tarde"). Suavizado hacia (1 - prior) * umbral para no castigar
  // a comercios nuevos.
  const universe = Math.max(m.dueOrders ?? m.fulfilled, m.attributableIncidents);
  const incidentRate =
    (m.attributableIncidents + (1 - prior) * cfg.incidentRateForZero * k) / (universe + k);
  const incumplimientos = clamp01(1 - incidentRate / cfg.incidentRateForZero);

  const atencion = smoothedRatio(m.ticketsResolvedInSla, m.tickets, prior, k);

  // Estándares objetivos: proporción simple (sin requisitos cargados se usa el valor neutro).
  const capacitacion = m.trainingsRequired
    ? clamp01(m.trainingsCompleted / m.trainingsRequired)
    : prior;
  const auditoria = m.brandAuditItemsTotal
    ? clamp01(m.brandAuditItemsPassed / m.brandAuditItemsTotal)
    : prior;
  const marca =
    cfg.subWeights.capacitacion_marca.capacitacion * capacitacion +
    cfg.subWeights.capacitacion_marca.auditoria_marca * auditoria;

  const values: Record<ScoreFactor, { value: number; detail: Record<string, number> }> = {
    inventario: {
      value: inventario,
      detail: { confiabilidad_stock: round4(confiabilidadStock), frescura_actualizacion: round4(frescura) },
    },
    aceptacion_y_plazos: {
      value: plazos,
      detail: { aceptacion_en_plazo: round4(aceptacion), cumplimiento_en_plazo: round4(cumplimiento) },
    },
    incumplimientos: {
      value: incumplimientos,
      detail: { tasa_pedidos_con_falla: round4(incidentRate), muestra_pedidos: universe },
    },
    atencion_posventa: {
      value: atencion,
      detail: { resueltos_en_plazo: round4(atencion) },
    },
    capacitacion_marca: {
      value: marca,
      detail: { capacitacion: round4(capacitacion), auditoria_marca: round4(auditoria) },
    },
  };

  let total = 0;
  const factors = {} as ScoreBreakdown['factors'];
  for (const f of SCORE_FACTORS) {
    const weight = cfg.weights[f];
    const contribution = values[f].value * weight * 100;
    total += contribution;
    factors[f] = { value: round4(values[f].value), weight, contribution: round4(contribution), detail: values[f].detail };
  }
  return { score: Math.round(total * 100) / 100, factors, inputs: m };
}

/** Valida una configuración antes de activarla. Devuelve la lista de errores. */
export function validateConfig(cfg: AssignmentConfig): string[] {
  const errs: string[] = [];
  const near1 = (x: number) => Math.abs(x - 1) < 1e-6;
  const sum = SCORE_FACTORS.reduce((a, f) => a + (cfg.weights?.[f] ?? NaN), 0);
  if (!near1(sum)) errs.push(`Los pesos deben sumar 1 (suman ${sum}).`);
  for (const f of SCORE_FACTORS) {
    const w = cfg.weights?.[f];
    if (typeof w !== 'number' || w < 0) errs.push(`Peso inválido para ${f}.`);
  }
  for (const [group, sub] of Object.entries(cfg.subWeights ?? {})) {
    const s = Object.values(sub as Record<string, number>).reduce((a, b) => a + b, 0);
    if (!near1(s)) errs.push(`Los sub-pesos de ${group} deben sumar 1.`);
  }
  const positive: (keyof AssignmentConfig)[] = [
    'offerTimeoutMinutes', 'maxAttempts', 'maxInventoryAgeHours', 'reservationMinutes',
    'equivalenceBandPoints', 'rotationWindowDays', 'metricsWindowDays', 'incidentRateForZero',
  ];
  for (const key of positive) {
    if (!(typeof cfg[key] === 'number' && (cfg[key] as number) > 0)) errs.push(`${key} debe ser mayor que 0.`);
  }
  if (!(cfg.prior >= 0 && cfg.prior <= 1)) errs.push('prior debe estar entre 0 y 1.');
  if (!(cfg.minScore >= 0 && cfg.minScore <= 100)) errs.push('minScore debe estar entre 0 y 100.');
  // Regla de arranque (opcional en versiones guardadas antes de que existiera).
  const every = cfg.newMerchantOfferEvery;
  if (every !== undefined && !(Number.isInteger(every) && every >= 0)) errs.push('newMerchantOfferEvery debe ser un entero mayor o igual a 0 (0 la desactiva).');
  const thr = cfg.newMerchantThresholdOffers;
  if (thr !== undefined && !(Number.isInteger(thr) && thr >= 1)) errs.push('newMerchantThresholdOffers debe ser un entero mayor o igual a 1.');
  const total = cfg.assignmentTotalMinutes;
  if (total !== undefined && !(typeof total === 'number' && total > 0)) errs.push('assignmentTotalMinutes debe ser mayor que 0.');
  if (total !== undefined && cfg.offerTimeoutMinutes > total) errs.push('offerTimeoutMinutes no puede superar assignmentTotalMinutes.');
  const slot = cfg.capacitySlotHours;
  if (slot !== undefined && !(typeof slot === 'number' && slot > 0 && slot <= 24)) errs.push('capacitySlotHours debe estar entre 0 y 24.');
  const rad = cfg.newMerchantZoneRadiusKm;
  if (rad !== undefined && !(typeof rad === 'number' && rad > 0)) errs.push('newMerchantZoneRadiusKm debe ser mayor que 0.');
  const rh = cfg.issueReviewHours;
  if (rh !== undefined && !(typeof rh === 'number' && rh > 0)) errs.push('issueReviewHours debe ser mayor que 0.');
  const fb = cfg.cancatFallbackMinutes;
  if (fb !== undefined && !(typeof fb === 'number' && fb >= 0)) errs.push('cancatFallbackMinutes debe ser mayor o igual a 0 (0 lo desactiva).');
  return errs;
}

/**
 * Explicación en palabras de cada factor, con los números que lo producen. Cuando hay pocas
 * observaciones lo dice: el valor se acerca al neutro por el suavizado.
 */
export function explainScore(b: ScoreBreakdown, cfg: AssignmentConfig): Record<ScoreFactor, string[]> {
  const m = b.inputs;
  const few = (n: number) => (n < cfg.priorWeight ? ` Con ${n} ${n === 1 ? 'caso' : 'casos'} el valor todavía se acerca al neutro (${Math.round(cfg.prior * 100)} %).` : '');
  const offersOk = Math.max(0, m.offers - m.stockFailures);
  return {
    inventario: [
      `Stock confirmado en ${offersOk} de ${m.offers} ofertas atribuibles (${m.stockFailures} faltantes de stock o de entrega atribuibles).${few(m.offers)}`,
      `Inventario actualizado a tiempo ${m.inventoryDaysFresh} de ${m.inventoryDays} días observados.${few(m.inventoryDays)}`,
    ],
    aceptacion_y_plazos: [
      `Aceptó a tiempo ${m.acceptedInTime} de ${m.offers} ofertas atribuibles. Los rechazos por causas ajenas (operador logístico, fuerza mayor, CanCat, comprador o a determinar) no cuentan.${few(m.offers)}`,
      `Entregó en plazo ${m.fulfilledOnTime} de ${m.fulfilled} pedidos entregados (${m.fulfilled - m.fulfilledOnTime} tarde).${few(m.fulfilled)}`,
    ],
    incumplimientos: [
      `${m.attributableIncidents} de ${m.dueOrders ?? m.fulfilled} pedidos que correspondía cumplir tuvieron una falla atribuible (no entregado, cancelación, faltante o reclamo procedente). Cada pedido cuenta una vez aunque tenga varios eventos. El factor llega a 0 con una tasa de ${Math.round(cfg.incidentRateForZero * 100)} %.${few(m.dueOrders ?? m.fulfilled)}`,
      `Muestra: ${m.offers} ofertas, ${m.dueOrders ?? m.fulfilled} pedidos a cumplir, ${m.fulfilled} entregados, ${m.tickets} derivaciones. Los casos sin responsable quedan afuera hasta revisarlos.`,
    ],
    atencion_posventa: [
      `Resolvió en plazo ${m.ticketsResolvedInSla} de ${m.tickets} consultas y reclamos derivados.${few(m.tickets)}`,
    ],
    capacitacion_marca: [
      m.trainingsRequired ? `Capacitaciones completas: ${m.trainingsCompleted} de ${m.trainingsRequired}.` : `Sin capacitaciones exigidas cargadas: se usa el valor neutro.`,
      m.brandAuditItemsTotal ? `Auditoría de marca: ${m.brandAuditItemsPassed} de ${m.brandAuditItemsTotal} puntos aprobados.` : `Sin auditoría de marca cargada: se usa el valor neutro.`,
    ],
  };
}
