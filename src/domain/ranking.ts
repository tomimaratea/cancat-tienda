import { AssignmentConfig } from '../config/defaults.js';

export interface CandidateInput {
  merchantId: string;
  status: string;
  coversPostalCode: boolean;
  /** null si no se conoce el centroide del CP (se usa solo la cobertura explícita). */
  distanceKm: number | null;
  coverageRadiusKm: number;
  supportsDeliveryMethod: boolean;
  /** Envío posible: flota propia, o el operador logístico cotiza ese destino. */
  logisticsOk: boolean;
  logisticsDetail?: string;
  items: { productId: string; requested: number; available: number; offered: boolean; updatedAt: string | null }[];
  /** Pedidos aceptados en las últimas 24 h que siguen abiertos (capacidad simultánea). */
  activeOrdersToday: number;
  dailyCapacity: number;
  /** Pedidos aceptados en la franja horaria actual y cupo real de la franja (null: sin límite). */
  slotOrders?: number;
  slotCapacity?: number | null;
  slotLabel?: string;
  alreadyAttempted: boolean;
  score: number;
  scoreSnapshotId: number | null;
  acceptedInRotationWindow: number;
  lastAssignedAt: string | null;
}

export type CheckName =
  | 'estado_activo'
  | 'cobertura_codigo_postal'
  | 'dentro_del_radio'
  | 'metodo_de_entrega'
  | 'logistica_disponible'
  | 'productos_y_cantidades'
  | 'inventario_actualizado'
  | 'capacidad_diaria'
  | 'cupo_franja'
  | 'no_intentado_antes'
  | 'puntaje_minimo';

export interface Evaluation {
  merchantId: string;
  eligible: boolean;
  checks: { name: CheckName; ok: boolean; detail?: string }[];
  score: number;
  scoreSnapshotId: number | null;
  band: number;
  acceptedInRotationWindow: number;
  lastAssignedAt: string | null;
  distanceKm: number | null;
  rank?: number;
}

export function evaluateCandidate(c: CandidateInput, cfg: AssignmentConfig, now: Date): Evaluation {
  const maxAgeMs = cfg.maxInventoryAgeHours * 3600_000;
  const missing = c.items.filter((i) => !i.offered || i.available < i.requested);
  const stale = c.items.filter((i) => !i.updatedAt || now.getTime() - Date.parse(i.updatedAt) > maxAgeMs);
  const checks: Evaluation['checks'] = [
    { name: 'estado_activo', ok: c.status === 'activo', detail: c.status },
    { name: 'cobertura_codigo_postal', ok: c.coversPostalCode },
    {
      name: 'dentro_del_radio',
      ok: c.distanceKm === null || c.distanceKm <= c.coverageRadiusKm,
      detail: c.distanceKm === null ? 'sin centroide para el CP' : `${c.distanceKm.toFixed(1)} km / ${c.coverageRadiusKm} km`,
    },
    { name: 'metodo_de_entrega', ok: c.supportsDeliveryMethod },
    { name: 'logistica_disponible', ok: c.logisticsOk, detail: c.logisticsDetail },
    {
      name: 'productos_y_cantidades',
      ok: missing.length === 0,
      detail: missing.length ? `faltan: ${missing.map((i) => i.productId).join(', ')}` : undefined,
    },
    {
      name: 'inventario_actualizado',
      ok: stale.length === 0,
      detail: stale.length ? `desactualizado: ${stale.map((i) => i.productId).join(', ')}` : undefined,
    },
    {
      name: 'capacidad_diaria',
      ok: c.activeOrdersToday < c.dailyCapacity,
      detail: `${c.activeOrdersToday}/${c.dailyCapacity} pedidos abiertos aceptados en 24 h`,
    },
    {
      name: 'cupo_franja',
      ok: c.slotCapacity == null || (c.slotOrders ?? 0) < c.slotCapacity,
      detail: c.slotCapacity == null ? 'sin cupo por franja cargado' : `${c.slotOrders ?? 0}/${c.slotCapacity} en la franja ${c.slotLabel ?? ''}`,
    },
    { name: 'no_intentado_antes', ok: !c.alreadyAttempted },
    { name: 'puntaje_minimo', ok: c.score >= cfg.minScore, detail: `${c.score} >= ${cfg.minScore}` },
  ];
  return {
    merchantId: c.merchantId,
    eligible: checks.every((x) => x.ok),
    checks,
    score: c.score,
    scoreSnapshotId: c.scoreSnapshotId,
    band: Math.floor(c.score / cfg.equivalenceBandPoints),
    acceptedInRotationWindow: c.acceptedInRotationWindow,
    lastAssignedAt: c.lastAssignedAt,
    distanceKm: c.distanceKm,
  };
}

/**
 * Orden de los candidatos elegibles:
 *  1. Banda de puntaje (desc). Dentro de una banda el desempeño se considera equivalente.
 *  2. Rotación: menos pedidos aceptados en la ventana de rotación primero.
 *  3. Rotación: asignación más antigua (o nunca asignado) primero.
 *  4. Cercanía.
 *  5. Id (desempate determinístico y reproducible).
 */
export function rankCandidates(evals: Evaluation[]): Evaluation[] {
  const eligible = evals.filter((e) => e.eligible);
  eligible.sort(
    (a, b) =>
      b.band - a.band ||
      a.acceptedInRotationWindow - b.acceptedInRotationWindow ||
      (a.lastAssignedAt ? Date.parse(a.lastAssignedAt) : 0) - (b.lastAssignedAt ? Date.parse(b.lastAssignedAt) : 0) ||
      (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity) ||
      a.merchantId.localeCompare(b.merchantId),
  );
  eligible.forEach((e, i) => (e.rank = i + 1));
  return eligible;
}

export function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
