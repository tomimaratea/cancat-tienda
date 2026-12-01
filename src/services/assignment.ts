import { Ctx } from '../context.js';
import { all, get, run, tx } from '../db/index.js';
import { CandidateInput, evaluateCandidate, Evaluation, haversineKm, rankCandidates } from '../domain/ranking.js';
import { CANCEL_REASON, ORDER_STATUS, PAYMENT_STATUS } from '../domain/states.js';
import { addMinutes, logEvent, money, queueEmailOnce, transition } from './core.js';
import { ActiveConfig, currentScore, getConfigVersion } from './scores.js';

const OPEN_ASSIGNED = [ORDER_STATUS.ACEPTADO_POR_COMERCIO, ORDER_STATUS.CONFIRMADO, ORDER_STATUS.LISTO_PARA_RETIRO];

function orderConfig(ctx: Ctx, orderId: string): ActiveConfig {
  const o = get<{ config_version_id: number }>(ctx.db, 'SELECT config_version_id FROM orders WHERE id = ?', orderId);
  if (!o) throw new Error('Pedido inexistente');
  return getConfigVersion(ctx, o.config_version_id);
}

/** Stock disponible = declarado - reservado por otros pedidos activos. */
export function availableStock(ctx: Ctx, merchantId: string, productId: string, excludeOrderId?: string) {
  const inv = get<any>(
    ctx.db,
    'SELECT quantity, offered, updated_at FROM merchant_inventory WHERE merchant_id = ? AND product_id = ?',
    merchantId, productId,
  );
  if (!inv) return { available: 0, offered: false, updatedAt: null as string | null };
  const res = get<{ q: number }>(
    ctx.db,
    `SELECT COALESCE(SUM(quantity),0) q FROM stock_reservations
      WHERE merchant_id = ? AND product_id = ? AND status = 'activa' AND order_id != ?`,
    merchantId, productId, excludeOrderId ?? '',
  )!;
  return { available: inv.quantity - res.q, offered: !!inv.offered, updatedAt: inv.updated_at as string };
}

/** Evalúa a todos los comercios para un pedido. No modifica nada salvo snapshots de puntaje. */
export function evaluateMerchantsForOrder(ctx: Ctx, orderId: string, active = orderConfig(ctx, orderId)): Evaluation[] {
  const db = ctx.db;
  const now = ctx.clock.now();
  const order = get<any>(db, 'SELECT * FROM orders WHERE id = ?', orderId)!;
  const items = all<any>(db, 'SELECT product_id, quantity FROM order_items WHERE order_id = ?', orderId);
  const pc = get<any>(db, 'SELECT * FROM postal_codes WHERE code = ?', order.postal_code);
  const merchants = all<any>(db, "SELECT * FROM merchants WHERE status != 'baja' ORDER BY id");
  const dayAgo = new Date(now.getTime() - 86400_000).toISOString();
  const rotSince = new Date(now.getTime() - active.cfg.rotationWindowDays * 86400_000).toISOString();

  return merchants.map((m) => {
    const covers = !!get(db, 'SELECT 1 FROM merchant_coverage WHERE merchant_id = ? AND postal_code = ?', m.id, order.postal_code);
    const attempted = !!get(db, 'SELECT 1 FROM assignment_attempts WHERE order_id = ? AND merchant_id = ?', orderId, m.id);
    const load = get<{ n: number }>(
      db,
      `SELECT COUNT(*) n FROM assignment_attempts a JOIN orders o ON o.id = a.order_id
        WHERE a.merchant_id = ? AND a.outcome = 'aceptado' AND a.responded_at >= ?
          AND o.status IN (${OPEN_ASSIGNED.map(() => '?').join(',')})`,
      m.id, dayAgo, ...OPEN_ASSIGNED,
    )!.n;
    const rot = get<{ n: number; last: string | null }>(
      db,
      `SELECT COUNT(*) n, MAX(responded_at) last FROM assignment_attempts
        WHERE merchant_id = ? AND outcome = 'aceptado' AND responded_at >= ?`,
      m.id, rotSince,
    )!;
    const last = get<{ last: string | null }>(
      db, "SELECT MAX(responded_at) last FROM assignment_attempts WHERE merchant_id = ? AND outcome = 'aceptado'", m.id,
    )!;
    const snap = currentScore(ctx, m.id, active);
    const input: CandidateInput = {
      merchantId: m.id,
      status: m.status,
      coversPostalCode: covers,
      distanceKm: pc ? haversineKm(m, pc) : null,
      coverageRadiusKm: m.coverage_radius_km,
      supportsDeliveryMethod: order.delivery_method === 'envio' ? !!m.offers_delivery : !!m.offers_pickup,
      items: items.map((i) => ({ productId: i.product_id, requested: i.quantity, ...availableStock(ctx, m.id, i.product_id, orderId) })),
      activeOrdersToday: load,
      dailyCapacity: m.daily_capacity,
      alreadyAttempted: attempted,
      score: snap.score,
      scoreSnapshotId: snap.id,
      acceptedInRotationWindow: rot.n,
      lastAssignedAt: last.last,
    };
    return evaluateCandidate(input, active.cfg, now);
  });
}

export type OfferResult =
  | { kind: 'offered'; attemptId: number; merchantId: string }
  | { kind: 'no_merchant' }
  | { kind: 'noop' };

/**
 * Ofrece el pedido al siguiente comercio elegible. Si no queda ninguno (o se alcanzó el
 * máximo de intentos), cancela el pedido sin confirmar la venta.
 */
export async function offerNext(ctx: Ctx, orderId: string): Promise<OfferResult> {
  const result = tx(ctx.db, (): OfferResult => {
    const order = get<any>(ctx.db, 'SELECT * FROM orders WHERE id = ?', orderId);
    if (!order || order.status !== ORDER_STATUS.BUSCANDO_COMERCIO) return { kind: 'noop' };
    if (get(ctx.db, "SELECT 1 FROM assignment_attempts WHERE order_id = ? AND outcome = 'pendiente'", orderId)) {
      return { kind: 'noop' };
    }
    const active = orderConfig(ctx, orderId);
    const now = ctx.clock.now();
    const attempts = get<{ n: number }>(ctx.db, 'SELECT COUNT(*) n FROM assignment_attempts WHERE order_id = ?', orderId)!.n;

    const evals = evaluateMerchantsForOrder(ctx, orderId, active);
    const ranked = rankCandidates(evals);
    const chosen = attempts < active.cfg.maxAttempts ? ranked[0] : undefined;
    const runRes = run(
      ctx.db,
      'INSERT INTO assignment_runs (order_id, run_at, config_version_id, evaluation_json, selected_merchant_id) VALUES (?, ?, ?, ?, ?)',
      orderId, now.toISOString(), active.id,
      JSON.stringify({ intentos_previos: attempts, max_intentos: active.cfg.maxAttempts, candidatos: evals }),
      chosen?.merchantId ?? null,
    );

    if (!chosen) {
      cancelWithoutMerchant(ctx, orderId);
      return { kind: 'no_merchant' };
    }
    const a = run(
      ctx.db,
      `INSERT INTO assignment_attempts (order_id, merchant_id, run_id, attempt_number, score_snapshot_id, offered_at, deadline_at, outcome)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'pendiente')`,
      orderId, chosen.merchantId, Number(runRes.lastInsertRowid), attempts + 1, chosen.scoreSnapshotId,
      now.toISOString(), addMinutes(now, active.cfg.offerTimeoutMinutes).toISOString(),
    );
    // Evento interno: el cliente no ve intentos individuales ni recibe correos por ellos.
    logEvent(ctx, orderId, 'oferta_a_comercio', 'sistema', { merchant_id: chosen.merchantId, intento: attempts + 1 });
    return { kind: 'offered', attemptId: Number(a.lastInsertRowid), merchantId: chosen.merchantId };
  });
  if (result.kind === 'no_merchant') await notifyNoMerchant(ctx, orderId);
  return result;
}

function cancelWithoutMerchant(ctx: Ctx, orderId: string) {
  releaseReservations(ctx, orderId);
  transition(ctx, orderId, ORDER_STATUS.CANCELADO, 'sistema', { cancel_reason: CANCEL_REASON.SIN_COMERCIO, assigned_merchant_id: null });
}

async function notifyNoMerchant(ctx: Ctx, orderId: string) {
  const o = get<any>(ctx.db, 'SELECT o.public_code, b.email, b.full_name FROM orders o JOIN order_buyers b ON b.order_id = o.id WHERE o.id = ?', orderId);
  if (!o) return;
  await queueEmailOnce(
    ctx, { orderId }, 'pedido_no_concretado', o.email,
    `CanCat: no pudimos concretar tu pedido ${o.public_code}`,
    `Hola ${o.full_name}:\n\nNo encontramos un comercio de nuestra red que pueda vender y entregar tu pedido ${o.public_code} en este momento. La compra no se concretó y no se realizó ningún cargo.\n\nSi querés, podés intentarlo de nuevo más tarde o escribirnos desde /ayuda.\n\nCanCat`,
  );
}

export class OfferError extends Error {}

/**
 * Respuesta del comercio a una oferta. Aceptar implica confirmar stock: se vuelve a
 * verificar y se reserva para este pedido mientras el cliente revisa y paga.
 */
export async function respondToOffer(
  ctx: Ctx,
  attemptId: number,
  merchantId: string,
  decision: 'aceptar' | 'rechazar' | 'sin_stock',
  reason?: string,
): Promise<'aceptado' | 'rechazado' | 'sin_stock'> {
  const outcome = tx(ctx.db, () => {
    const att = get<any>(ctx.db, 'SELECT * FROM assignment_attempts WHERE id = ?', attemptId);
    if (!att || att.merchant_id !== merchantId) throw new OfferError('Oferta inexistente');
    if (att.outcome !== 'pendiente') throw new OfferError('La oferta ya fue respondida o venció');
    const now = ctx.clock.now();
    if (now.getTime() > Date.parse(att.deadline_at)) throw new OfferError('La oferta venció');
    const order = get<any>(ctx.db, 'SELECT * FROM orders WHERE id = ?', att.order_id)!;
    if (order.status !== ORDER_STATUS.BUSCANDO_COMERCIO) throw new OfferError('El pedido ya no está disponible');
    const nowIso = now.toISOString();

    if (decision !== 'aceptar') {
      const out = decision === 'sin_stock' ? 'sin_stock' : 'rechazado';
      run(ctx.db, 'UPDATE assignment_attempts SET outcome = ?, reason = ?, responded_at = ? WHERE id = ?', out, reason ?? null, nowIso, attemptId);
      logEvent(ctx, order.id, 'oferta_respondida', `comercio:${merchantId}`, { merchant_id: merchantId, resultado: out, motivo: reason ?? null });
      return out;
    }

    const items = all<any>(ctx.db, 'SELECT product_id, quantity FROM order_items WHERE order_id = ?', order.id);
    const short = items.filter((i) => availableStock(ctx, merchantId, i.product_id, order.id).available < i.quantity);
    if (short.length) {
      run(
        ctx.db, 'UPDATE assignment_attempts SET outcome = ?, reason = ?, responded_at = ? WHERE id = ?',
        'sin_stock', `Aceptó sin stock suficiente registrado (${short.map((s) => s.product_id).join(', ')})`, nowIso, attemptId,
      );
      logEvent(ctx, order.id, 'oferta_respondida', `comercio:${merchantId}`, { merchant_id: merchantId, resultado: 'sin_stock' });
      return 'sin_stock';
    }

    const active = getConfigVersion(ctx, order.config_version_id);
    const m = get<any>(ctx.db, 'SELECT * FROM merchants WHERE id = ?', merchantId)!;
    const resExpires = addMinutes(now, active.cfg.reservationMinutes).toISOString();
    for (const i of items) {
      run(
        ctx.db,
        `INSERT INTO stock_reservations (order_id, merchant_id, product_id, quantity, expires_at, status) VALUES (?, ?, ?, ?, ?, 'activa')
         ON CONFLICT(order_id, product_id) DO UPDATE SET merchant_id = excluded.merchant_id, quantity = excluded.quantity, expires_at = excluded.expires_at, status = 'activa'`,
        order.id, merchantId, i.product_id, i.quantity, resExpires,
      );
    }
    const shipping = order.delivery_method === 'envio' ? m.shipping_cost_cents : 0;
    const estimate =
      order.delivery_method === 'envio'
        ? `Envío a domicilio: entre ${m.delivery_days_min} y ${m.delivery_days_max} días hábiles desde la confirmación.`
        : `Retiro en ${m.pickup_address}: listo dentro de ${m.pickup_ready_hours} horas desde la confirmación.`;
    run(ctx.db, "UPDATE assignment_attempts SET outcome = 'aceptado', reason = ?, responded_at = ? WHERE id = ?", reason ?? null, nowIso, attemptId);
    logEvent(ctx, order.id, 'oferta_respondida', `comercio:${merchantId}`, { merchant_id: merchantId, resultado: 'aceptado' });
    transition(ctx, order.id, ORDER_STATUS.ACEPTADO_POR_COMERCIO, `comercio:${merchantId}`, {
      assigned_merchant_id: merchantId,
      shipping_cents: shipping,
      total_cents: order.subtotal_cents + shipping,
      delivery_estimate: estimate,
      reservation_expires_at: resExpires,
    });
    return 'aceptado';
  });
  if (outcome !== 'aceptado') {
    const att = get<any>(ctx.db, 'SELECT order_id FROM assignment_attempts WHERE id = ?', attemptId)!;
    await offerNext(ctx, att.order_id);
  }
  return outcome;
}

export function releaseReservations(ctx: Ctx, orderId: string) {
  run(ctx.db, "UPDATE stock_reservations SET status = 'liberada' WHERE order_id = ? AND status = 'activa'", orderId);
}

/**
 * Tarea periódica:
 *  - vence ofertas sin respuesta y pasa al siguiente comercio;
 *  - vence reservas de pedidos aceptados que el cliente no pagó.
 */
export async function processTimeouts(ctx: Ctx): Promise<{ expiredOffers: number; expiredReservations: number }> {
  const nowIso = ctx.clock.now().toISOString();
  const expired = all<any>(
    ctx.db, "SELECT id, order_id, merchant_id FROM assignment_attempts WHERE outcome = 'pendiente' AND deadline_at < ?", nowIso,
  );
  for (const a of expired) {
    run(ctx.db, "UPDATE assignment_attempts SET outcome = 'sin_respuesta', responded_at = ?, reason = 'Plazo vencido' WHERE id = ? AND outcome = 'pendiente'", nowIso, a.id);
    logEvent(ctx, a.order_id, 'oferta_vencida', 'sistema', { merchant_id: a.merchant_id });
    await offerNext(ctx, a.order_id);
  }

  const stale = all<any>(
    ctx.db,
    `SELECT id, payment_status, payment_reference FROM orders
      WHERE status = ? AND reservation_expires_at < ? AND payment_status NOT IN (?, ?)`,
    ORDER_STATUS.ACEPTADO_POR_COMERCIO, nowIso, PAYMENT_STATUS.CAPTURADO, PAYMENT_STATUS.AUTORIZADO,
  );
  for (const o of stale) {
    tx(ctx.db, () => {
      releaseReservations(ctx, o.id);
      transition(ctx, o.id, ORDER_STATUS.CANCELADO, 'sistema', { cancel_reason: CANCEL_REASON.RESERVA_VENCIDA });
    });
  }
  return { expiredOffers: expired.length, expiredReservations: stale.length };
}

export function describeAttemptsForAdmin(ctx: Ctx, orderId: string) {
  return all<any>(
    ctx.db,
    `SELECT a.*, m.trade_name, s.score FROM assignment_attempts a
       JOIN merchants m ON m.id = a.merchant_id
       LEFT JOIN merchant_score_snapshots s ON s.id = a.score_snapshot_id
      WHERE a.order_id = ? ORDER BY a.attempt_number`,
    orderId,
  );
}

export { money };
