import { NO_RESPONSE_LABEL, REJECTION_REASONS } from '../config/defaults.js';
import { Ctx } from '../context.js';
import { all, get } from '../db/index.js';
import { haversineKm } from '../domain/ranking.js';
import { PILOT_CENTER } from '../db/seed.js';

const minutesBetween = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 60_000;
const avg = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);

export function reasonLabel(code: string | null): string {
  if (!code) return '-';
  if (code === 'sin_respuesta') return NO_RESPONSE_LABEL;
  return (REJECTION_REASONS as any)[code]?.label ?? code;
}

/** Indicadores del tablero de control. Todo se calcula desde las tablas operativas. */
export function dashboard(ctx: Ctx) {
  const db = ctx.db;
  const orders = all<any>(db, 'SELECT * FROM orders');
  const attempts = all<any>(db, 'SELECT * FROM assignment_attempts');
  const byOrder = new Map<string, any[]>();
  for (const a of attempts) byOrder.set(a.order_id, [...(byOrder.get(a.order_id) ?? []), a]);

  const confirmedLike = ['confirmado', 'enviado', 'listo_para_retiro', 'entregado', 'arrepentimiento_solicitado'];
  // Ventas reales: confirmadas con pago capturado. Los recorridos de la demo (is_simulation = 1) se cuentan aparte y nunca como ventas.
  const confirmed = orders.filter((o) => !o.is_simulation && confirmedLike.includes(o.status));
  const demoCompleted = orders.filter((o) => o.is_simulation && o.demo_completed_at);
  const noMerchant = orders.filter((o) => o.cancel_reason === 'sin_comercio_disponible');
  const assigned = orders.filter((o) => (byOrder.get(o.id) ?? []).some((a) => a.outcome === 'aceptado'));
  const firstTry = assigned.filter((o) => (byOrder.get(o.id) ?? []).find((a) => a.attempt_number === 1)?.outcome === 'aceptado');
  const timeToAccept = assigned.map((o) => {
    const acc = byOrder.get(o.id)!.find((a) => a.outcome === 'aceptado');
    return minutesBetween(o.created_at, acc.responded_at);
  });
  const responded = attempts.filter((a) => a.responded_at && a.outcome !== 'sin_respuesta' && a.outcome !== 'anulado');
  const timeToConfirm = confirmed.filter((o) => o.confirmed_at).map((o) => minutesBetween(o.created_at, o.confirmed_at));
  const delivered = orders.filter((o) => o.delivered_at && o.confirmed_at);

  const reasons = new Map<string, number>();
  for (const a of attempts) if (a.reason_code) reasons.set(a.reason_code, (reasons.get(a.reason_code) ?? 0) + 1);

  const tickets = all<any>(db, 'SELECT * FROM support_tickets');
  const resolved = tickets.filter((t) => t.resolved_at);

  const merchants = all<any>(db, 'SELECT * FROM merchants ORDER BY trade_name').map((m) => {
    const mine = attempts.filter((a) => a.merchant_id === m.id && a.outcome !== 'pendiente' && a.outcome !== 'anulado');
    const resp = mine.filter((a) => a.responded_at && a.outcome !== 'sin_respuesta');
    const rej = new Map<string, number>();
    for (const a of mine) if (a.reason_code) rej.set(a.reason_code, (rej.get(a.reason_code) ?? 0) + 1);
    const snap = get<any>(db, 'SELECT score, computed_at FROM merchant_score_snapshots WHERE merchant_id = ? ORDER BY id DESC LIMIT 1', m.id);
    const sold = orders.filter((o) => o.assigned_merchant_id === m.id && !o.is_simulation && confirmedLike.includes(o.status));
    const demos = orders.filter((o) => o.assigned_merchant_id === m.id && o.is_simulation && o.demo_completed_at);
    const onTime = sold.filter((o) => o.delivered_at && (!o.delivery_due_at || o.delivered_at <= o.delivery_due_at)).length;
    const claims = tickets.filter((t) => t.derived_merchant_id === m.id && t.kind === 'reclamo');
    return {
      ...m,
      score: snap?.score ?? null,
      scoreAt: snap?.computed_at ?? null,
      offers: mine.length,
      accepted: mine.filter((a) => a.outcome === 'aceptado').length,
      noResponse: mine.filter((a) => a.outcome === 'sin_respuesta').length,
      rejections: [...rej.entries()].filter(([c]) => c !== 'sin_respuesta').sort((a, b) => b[1] - a[1]),
      avgResponseMin: avg(resp.map((a) => minutesBetween(a.offered_at, a.responded_at))),
      sold: sold.length,
      demos: demos.length,
      delivered: sold.filter((o) => o.delivered_at).length,
      onTime,
      claims: claims.length,
      claimsAttributable: claims.filter((t) => t.attributable_to_merchant === 1).length,
      distanceToCenterKm: haversineKm(m, PILOT_CENTER),
    };
  });

  const origins = all<any>(
    db,
    `SELECT COALESCE(origin,'directo') origin, coupon_code, COUNT(*) pedidos,
            SUM(CASE WHEN is_simulation = 1 AND demo_completed_at IS NOT NULL THEN 1 ELSE 0 END) demos,
            SUM(CASE WHEN status IN (${confirmedLike.map(() => '?').join(',')}) AND is_simulation = 0 THEN 1 ELSE 0 END) confirmados,
            SUM(CASE WHEN status IN (${confirmedLike.map(() => '?').join(',')}) AND is_simulation = 0 THEN total_cents ELSE 0 END) ventas_cents,
            SUM(CASE WHEN status IN (${confirmedLike.map(() => '?').join(',')}) AND is_simulation = 0 AND discount_funded_by = 'cancat' THEN discount_cents ELSE 0 END) descuento_cancat_cents
       FROM orders GROUP BY 1, 2 ORDER BY pedidos DESC`,
    ...confirmedLike, ...confirmedLike, ...confirmedLike,
  );

  const recent = orders
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .slice(0, 25)
    .map((o) => ({
      ...o,
      chain: (byOrder.get(o.id) ?? [])
        .sort((a, b) => a.attempt_number - b.attempt_number)
        .map((a) => ({
          n: a.attempt_number,
          merchant: get<any>(db, 'SELECT trade_name FROM merchants WHERE id = ?', a.merchant_id)!.trade_name,
          outcome: a.outcome,
          reason: reasonLabel(a.reason_code),
          minutes: a.responded_at ? minutesBetween(a.offered_at, a.responded_at) : null,
        })),
    }));

  return {
    now: ctx.clock.now().toISOString(),
    kpis: {
      pedidos: orders.length,
      enCurso: orders.filter((o) => ['buscando_comercio', 'aceptado_por_comercio'].includes(o.status)).length,
      confirmados: confirmed.length,
      demosCompletadas: demoCompleted.length,
      sinComercio: noMerchant.length,
      reservaVencida: orders.filter((o) => o.cancel_reason === 'reserva_vencida_sin_pago').length,
      asignadosPrimerIntento: assigned.length ? firstTry.length / assigned.length : null,
      intentosPromedio: avg(assigned.map((o) => byOrder.get(o.id)!.length)),
      minutosHastaAceptacion: avg(timeToAccept),
      minutosRespuestaComercio: avg(responded.map((a) => minutesBetween(a.offered_at, a.responded_at))),
      minutosHastaConfirmacion: avg(timeToConfirm),
      horasHastaEntrega: avg(delivered.map((o) => minutesBetween(o.confirmed_at, o.delivered_at) / 60)),
      entregados: orders.filter((o) => o.delivered_at && !o.is_simulation).length,
      entregasSimuladas: orders.filter((o) => o.delivered_at && o.is_simulation).length,
      reclamosAbiertos: tickets.filter((t) => !t.resolved_at).length,
      reclamosResueltos: resolved.length,
      horasResolucion: avg(resolved.map((t) => minutesBetween(t.created_at, t.resolved_at) / 60)),
      arrepentimientos: get<any>(db, 'SELECT COUNT(*) n FROM withdrawal_requests')!.n,
      descuentoCanCatCents: confirmed.filter((o) => o.discount_funded_by === 'cancat').reduce((s, o) => s + o.discount_cents, 0),
      ventasCents: confirmed.reduce((s, o) => s + (o.total_cents ?? 0), 0),
    },
    reasons: [...reasons.entries()].map(([code, n]) => ({ code, label: reasonLabel(code), n })).sort((a, b) => b.n - a.n),
    merchants,
    origins,
    recent,
    tickets: all<any>(
      db,
      `SELECT t.*, o.public_code, m.trade_name FROM support_tickets t LEFT JOIN orders o ON o.id = t.order_id
         LEFT JOIN merchants m ON m.id = t.derived_merchant_id ORDER BY t.created_at DESC LIMIT 20`,
    ),
  };
}

export function referenceBusinesses(ctx: Ctx) {
  const adherents = all<any>(ctx.db, "SELECT trade_name, lat, lng FROM merchants WHERE status = 'activo'");
  return all<any>(ctx.db, 'SELECT * FROM reference_businesses').map((r) => {
    const near = adherents
      .map((m) => ({ name: m.trade_name, km: haversineKm(r, m) }))
      .sort((a, b) => a.km - b.km)[0];
    return { ...r, distanceKm: haversineKm(r, PILOT_CENTER), nearestAdherent: near };
  }).sort((a, b) => a.distanceKm - b.distanceKm);
}
