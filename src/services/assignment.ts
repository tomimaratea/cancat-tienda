import { Ctx } from '../context.js';
import { all, get, run, tx } from '../db/index.js';
import { CandidateInput, evaluateCandidate, Evaluation, haversineKm, rankCandidates } from '../domain/ranking.js';
import { CANCEL_REASON, ORDER_STATUS, PAYMENT_STATUS } from '../domain/states.js';
import { addMinutes, logEvent, money, queueEmailOnce, transition } from './core.js';
import { ActiveConfig, currentScore, getActiveConfig, getConfigVersion } from './scores.js';
import { IssueError, resolveReason } from './issues.js';
import { decideOnboarding, OnboardingDecision } from './onboarding.js';
import { fallbackMinutes } from './onboarding.js';

const OPEN_ASSIGNED = [ORDER_STATUS.ACEPTADO_POR_COMERCIO, ORDER_STATUS.CONFIRMADO, ORDER_STATUS.DEMO_COMPLETADA, ORDER_STATUS.LISTO_PARA_RETIRO];

function orderConfig(ctx: Ctx, orderId: string): ActiveConfig {
  const o = get<{ config_version_id: number }>(ctx.db, 'SELECT config_version_id FROM orders WHERE id = ?', orderId);
  if (!o) throw new Error('Pedido inexistente');
  return getConfigVersion(ctx, o.config_version_id);
}

/** Franja horaria (hora de Argentina, UTC-3) que contiene `now`, para el cupo real por franja. */
export function slotWindow(now: Date, hours: number) {
  const off = 3 * 3600_000;
  const size = hours * 3600_000;
  const start = Math.floor((now.getTime() - off) / size) * size + off;
  const hh = (ms: number) => String(new Date(ms - off).getUTCHours()).padStart(2, '0');
  return { start: new Date(start).toISOString(), end: new Date(start + size).toISOString(), label: `${hh(start)} a ${hh(start + size)} h` };
}

/** Pedidos aceptados por el comercio en la franja actual (cuentan contra su cupo por franja). */
export function slotOrders(ctx: Ctx, merchantId: string, slot: { start: string; end: string }) {
  return get<{ n: number }>(ctx.db,
    `SELECT COUNT(*) n FROM assignment_attempts a JOIN orders o ON o.id = a.order_id
      WHERE a.merchant_id = ? AND a.outcome = 'aceptado' AND a.responded_at >= ? AND a.responded_at < ? AND o.status != 'cancelado'`,
    merchantId, slot.start, slot.end)!.n;
}

/** Inicio de la búsqueda de comercio (primera oferta) y minutos que quedan del plazo total. */
export function assignmentWindow(ctx: Ctx, orderId: string, cfg: { assignmentTotalMinutes?: number; offerTimeoutMinutes: number }) {
  const started = get<{ s: string | null }>(ctx.db, 'SELECT assignment_started_at s FROM orders WHERE id = ?', orderId)?.s;
  const first = started ?? get<{ t: string | null }>(ctx.db, 'SELECT MIN(offered_at) t FROM assignment_attempts WHERE order_id = ?', orderId)!.t;
  const now = ctx.clock.now().getTime();
  const totalMs = (cfg.assignmentTotalMinutes ?? 60) * 60_000;
  const start = first ? Date.parse(first) : now;
  return { start, endsAt: new Date(start + totalMs), remainingMs: start + totalMs - now };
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
export function evaluateMerchantsForOrder(ctx: Ctx, orderId: string, active = orderConfig(ctx, orderId), opts: { operator?: boolean; deliveryMethod?: 'envio' | 'retiro'; fresh?: boolean } = {}): Evaluation[] {
  const db = ctx.db;
  const now = ctx.clock.now();
  const stored = get<any>(db, 'SELECT * FROM orders WHERE id = ?', orderId)!;
  // deliveryMethod permite evaluar una alternativa (por ejemplo, retiro) sin tocar el pedido.
  const order = opts.deliveryMethod ? { ...stored, delivery_method: opts.deliveryMethod } : stored;
  const items = all<any>(db, 'SELECT product_id, quantity FROM order_items WHERE order_id = ?', orderId);
  const pc = get<any>(db, 'SELECT * FROM postal_codes WHERE code = ?', order.postal_code);
  // CanCat como vendedor directo no compite: solo entra como respaldo de última instancia.
  const merchants = all<any>(db, `SELECT * FROM merchants WHERE status != 'baja' AND is_operator = ${opts.operator ? 1 : 0} ORDER BY id`);
  const dayAgo = new Date(now.getTime() - 86400_000).toISOString();
  const rotSince = new Date(now.getTime() - active.cfg.rotationWindowDays * 86400_000).toISOString();

  return merchants.map((m) => {
    const covers = !!get(db, 'SELECT 1 FROM merchant_coverage WHERE merchant_id = ? AND postal_code = ?', m.id, order.postal_code);
    const attempted = !opts.fresh && !!get(db, 'SELECT 1 FROM assignment_attempts WHERE order_id = ? AND merchant_id = ?', orderId, m.id);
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
    const slot = slotWindow(now, active.cfg.capacitySlotHours ?? 4);
    const logistics = logisticsFor(ctx, m, order, pc, items);
    const input: CandidateInput = {
      merchantId: m.id,
      status: m.status,
      coversPostalCode: covers,
      distanceKm: pc ? haversineKm(m, pc) : null,
      coverageRadiusKm: m.coverage_radius_km,
      supportsDeliveryMethod: order.delivery_method === 'envio' ? !!m.offers_delivery : !!m.offers_pickup,
      logisticsOk: logistics.ok,
      logisticsDetail: logistics.detail,
      items: items.map((i) => ({ productId: i.product_id, requested: i.quantity, ...availableStock(ctx, m.id, i.product_id, orderId) })),
      activeOrdersToday: load,
      dailyCapacity: m.daily_capacity,
      slotOrders: slotOrders(ctx, m.id, slot),
      slotCapacity: m.orders_per_slot ?? null,
      slotLabel: slot.label,
      alreadyAttempted: attempted,
      score: snap.score,
      scoreSnapshotId: snap.id,
      acceptedInRotationWindow: rot.n,
      lastAssignedAt: last.last,
    };
    return evaluateCandidate(input, active.cfg, now);
  });
}

/**
 * ¿Hay hoy un comercio que pueda preparar estos mismos productos para retiro en la zona?
 * Se usa para ofrecer el retiro solo cuando existe de verdad (no se promete una alternativa vacía).
 */
export function pickupAlternativeAvailable(ctx: Ctx, orderId: string): boolean {
  const o = get<any>(ctx.db, 'SELECT delivery_method FROM orders WHERE id = ?', orderId);
  if (!o || o.delivery_method === 'retiro') return false;
  return evaluateMerchantsForOrder(ctx, orderId, getActiveConfig(ctx), { deliveryMethod: 'retiro', fresh: true }).some((e) => e.eligible);
}

/** Para envíos: flota propia del comercio o cotización del operador logístico. */
export function logisticsFor(ctx: Ctx, m: any, order: any, pc: any, items: { product_id?: string; quantity: number }[], destAddress?: string | null) {
  if (order.delivery_method !== 'envio') return { ok: true, detail: 'retiro en local', costCents: 0 };
  if (m.delivery_mode === 'propia') return { ok: true, detail: 'flota propia del comercio', costCents: m.shipping_cost_cents as number };
  const packages = items.map((i) => {
    const p = get<any>(ctx.db, 'SELECT weight_grams, length_cm, width_cm, height_cm FROM products WHERE id = ?', i.product_id ?? '');
    return { productId: i.product_id ?? '?', quantity: i.quantity, weightGrams: p?.weight_grams ?? null, lengthCm: p?.length_cm ?? null, widthCm: p?.width_cm ?? null, heightCm: p?.height_cm ?? null };
  });
  const q = ctx.logistics.quote({
    originLat: m.lat, originLng: m.lng, destLat: pc?.lat ?? null, destLng: pc?.lng ?? null, destAddress: destAddress ?? null,
    units: items.reduce((a, i) => a + i.quantity, 0), packages,
  });
  if (q.result === 'ok') return { ok: true, detail: `${ctx.logistics.name}: ${q.costCents / 100} ARS`, costCents: q.costCents };
  return { ok: false, detail: `${ctx.logistics.name}: ${q.detail}`, costCents: 0 };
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
    // Plazo TOTAL: los reintentos solo usan el tiempo que queda.
    const win = assignmentWindow(ctx, orderId, active.cfg);
    const timeLeft = win.remainingMs > 0;

    const evals = evaluateMerchantsForOrder(ctx, orderId, active);
    const ranked = rankCandidates(evals);
    // Regla de arranque: solo en la primera oferta del pedido. El ranking general no cambia:
    // si a este pedido le toca el turno, el comercio nuevo elegido va primero y el resto sigue igual.
    const arranque: OnboardingDecision | null = attempts === 0 ? decideOnboarding(ctx, order, evals, active.cfg) : null;
    const onboardingPick = arranque?.elegido ? ranked.find((e) => e.merchantId === arranque.elegido) : undefined;
    const chosen = timeLeft && attempts < active.cfg.maxAttempts && !forceFallback.has(orderId) ? onboardingPick ?? ranked[0] : undefined;
    let offerReason = onboardingPick && chosen === onboardingPick ? 'arranque' : 'ranking';
    // Última instancia: sin comercios disponibles, se ofrece a CanCat como vendedor directo.
    let fallback: Evaluation | undefined;
    if (!chosen && fallbackMinutes(active.cfg) > 0
      && !get(ctx.db, "SELECT 1 FROM assignment_attempts a JOIN merchants m ON m.id = a.merchant_id WHERE a.order_id = ? AND m.is_operator = 1", orderId)) {
      fallback = evaluateMerchantsForOrder(ctx, orderId, active, { operator: true }).find((e) => e.eligible);
      if (fallback) offerReason = 'respaldo_cancat';
    }
    const runRes = run(
      ctx.db,
      'INSERT INTO assignment_runs (order_id, run_at, config_version_id, evaluation_json, selected_merchant_id) VALUES (?, ?, ?, ?, ?)',
      orderId, now.toISOString(), active.id,
      JSON.stringify({ intentos_previos: attempts, max_intentos: active.cfg.maxAttempts, candidatos: evals, arranque, motivo_oferta: offerReason, respaldo_cancat: fallback ?? null }),
      (chosen ?? fallback)?.merchantId ?? null,
    );
    const pick = chosen ?? fallback;

    if (!pick) {
      cancelWithoutMerchant(ctx, orderId, !timeLeft);
      return { kind: 'no_merchant' };
    }
    const a = run(
      ctx.db,
      `INSERT INTO assignment_attempts (order_id, merchant_id, run_id, attempt_number, score_snapshot_id, offered_at, deadline_at, outcome, offer_reason)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'pendiente', ?)`,
      orderId, pick.merchantId, Number(runRes.lastInsertRowid), attempts + 1, pick.scoreSnapshotId,
      now.toISOString(),
      new Date(Math.min(addMinutes(now, active.cfg.offerTimeoutMinutes).getTime(), win.endsAt.getTime())).toISOString(), offerReason,
    );
    // Evento interno: el cliente no ve intentos individuales ni recibe correos por ellos.
    logEvent(ctx, orderId, fallback ? 'respaldo_cancat' : 'oferta_a_comercio', 'sistema', { merchant_id: pick.merchantId, intento: attempts + 1, motivo: offerReason });
    return { kind: 'offered', attemptId: Number(a.lastInsertRowid), merchantId: pick.merchantId };
  });
  if (result.kind === 'no_merchant') await notifyNoMerchant(ctx, orderId);
  return result;
}

function cancelWithoutMerchant(ctx: Ctx, orderId: string, timedOut = false) {
  releaseReservations(ctx, orderId);
  const reason = timedOut ? CANCEL_REASON.PLAZO_VENCIDO : CANCEL_REASON.SIN_COMERCIO;
  transition(ctx, orderId, ORDER_STATUS.CANCELADO, 'sistema', { cancel_reason: reason, cancel_reason_code: reason, assigned_merchant_id: null });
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
  decision: string,
  reason?: string,
): Promise<'aceptado' | 'rechazado' | 'sin_stock'> {
  // 'rechazar' sin motivo se registra como "otro", que exige detalle.
  const code: string | null = decision === 'aceptar' ? null : decision === 'rechazar' ? 'otro' : decision;
  let reasonDef: ReturnType<typeof resolveReason> | null = null;
  if (code) {
    try {
      reasonDef = resolveReason(ctx, 'rechazo', code, reason, { byMerchant: true });
    } catch (e) {
      if (e instanceof IssueError) throw new OfferError(e.message);
      throw e;
    }
  }
  const outcome = tx(ctx.db, () => {
    const att = get<any>(ctx.db, 'SELECT * FROM assignment_attempts WHERE id = ?', attemptId);
    if (!att || att.merchant_id !== merchantId) throw new OfferError('Oferta inexistente');
    if (att.outcome !== 'pendiente') throw new OfferError('La oferta ya fue respondida o venció');
    const now = ctx.clock.now();
    if (now.getTime() > Date.parse(att.deadline_at)) throw new OfferError('La oferta venció');
    const order = get<any>(ctx.db, 'SELECT * FROM orders WHERE id = ?', att.order_id)!;
    if (order.status !== ORDER_STATUS.BUSCANDO_COMERCIO) throw new OfferError('El pedido ya no está disponible');
    const nowIso = now.toISOString();

    if (reasonDef) {
      const out = reasonDef.countsAsStock ? 'sin_stock' : 'rechazado';
      run(ctx.db, 'UPDATE assignment_attempts SET outcome = ?, reason_code = ?, reason = ?, responsible = ?, responded_at = ? WHERE id = ?',
        out, reasonDef.code, reason ?? null, reasonDef.responsible, nowIso, attemptId);
      logEvent(ctx, order.id, 'oferta_respondida', `comercio:${merchantId}`, { merchant_id: merchantId, resultado: out, motivo: reasonDef.code, responsable: reasonDef.responsible, detalle: reason ?? null });
      return out;
    }

    const items = all<any>(ctx.db, 'SELECT product_id, quantity FROM order_items WHERE order_id = ?', order.id);
    // Al aceptar se vuelve a validar todo: stock completo (sin dividir el carrito), inventario
    // actualizado dentro del plazo, capacidad simultánea y cupo de la franja.
    const cfgNow = getConfigVersion(ctx, order.config_version_id).cfg;
    const maxAge = cfgNow.maxInventoryAgeHours * 3600_000;
    const stale = items.filter((i) => {
      const st = availableStock(ctx, merchantId, i.product_id, order.id);
      return !st.updatedAt || now.getTime() - Date.parse(st.updatedAt) > maxAge;
    });
    if (stale.length) {
      run(ctx.db, "UPDATE assignment_attempts SET outcome = 'sin_stock', reason_code = 'sin_stock', responsible = 'comercio', reason = ?, responded_at = ? WHERE id = ?",
        `Inventario sin actualizar en las últimas ${cfgNow.maxInventoryAgeHours} h (${stale.map((s) => s.product_id).join(', ')})`, nowIso, attemptId);
      logEvent(ctx, order.id, 'oferta_respondida', `comercio:${merchantId}`, { merchant_id: merchantId, resultado: 'sin_stock', motivo: 'inventario_desactualizado' });
      return 'sin_stock';
    }
    const mm = get<any>(ctx.db, 'SELECT * FROM merchants WHERE id = ?', merchantId)!;
    const openLoad = get<{ n: number }>(ctx.db,
      `SELECT COUNT(*) n FROM assignment_attempts a JOIN orders o ON o.id = a.order_id
        WHERE a.merchant_id = ? AND a.outcome = 'aceptado' AND a.responded_at >= ? AND o.status IN (${OPEN_ASSIGNED.map(() => '?').join(',')})`,
      merchantId, new Date(now.getTime() - 86400_000).toISOString(), ...OPEN_ASSIGNED)!.n;
    const slot = slotWindow(now, cfgNow.capacitySlotHours ?? 4);
    const full = openLoad >= mm.daily_capacity ? `capacidad ${openLoad}/${mm.daily_capacity}`
      : mm.orders_per_slot != null && slotOrders(ctx, merchantId, slot) >= mm.orders_per_slot ? `cupo de la franja ${slot.label} completo (${mm.orders_per_slot})` : null;
    if (full) {
      run(ctx.db, "UPDATE assignment_attempts SET outcome = 'rechazado', reason_code = 'capacidad_completa', responsible = 'comercio', reason = ?, responded_at = ? WHERE id = ?", full, nowIso, attemptId);
      logEvent(ctx, order.id, 'oferta_respondida', `comercio:${merchantId}`, { merchant_id: merchantId, resultado: 'rechazado', motivo: 'capacidad_completa' });
      return 'rechazado';
    }
    const short = items.filter((i) => availableStock(ctx, merchantId, i.product_id, order.id).available < i.quantity);
    if (short.length) {
      run(
        ctx.db, "UPDATE assignment_attempts SET outcome = ?, reason_code = 'sin_stock', responsible = 'comercio', reason = ?, responded_at = ? WHERE id = ?",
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
    const pc = get<any>(ctx.db, 'SELECT * FROM postal_codes WHERE code = ?', order.postal_code);
    const log = logisticsFor(ctx, m, order, pc, items);
    if (!log.ok) {
      releaseReservations(ctx, order.id);
      // El operador logístico no cotizó al confirmar: no es responsabilidad del comercio.
      run(ctx.db, "UPDATE assignment_attempts SET outcome = 'rechazado', reason_code = 'problema_logistico', responsible = 'operador_logistico', reason = ?, responded_at = ?, reviewed_by = 'sistema', reviewed_at = ?, review_note = 'El operador logístico no cotizó el envío al confirmar' WHERE id = ?", log.detail, nowIso, nowIso, attemptId);
      logEvent(ctx, order.id, 'oferta_respondida', 'sistema', { merchant_id: merchantId, resultado: 'rechazado', motivo: 'problema_logistico', responsable: 'operador_logistico' });
      return 'rechazado' as const;
    }
    const shipping = log.costCents;
    const estimate =
      order.delivery_method === 'envio'
        ? m.delivery_mode === 'tercerizada'
          ? `Llega dentro de las 24 a 48 horas hábiles desde la confirmación.`
          : `Llega entre ${m.delivery_days_min} y ${m.delivery_days_max} días hábiles desde la confirmación.`
        : `Retiro en ${m.pickup_address}: listo dentro de ${m.pickup_ready_hours} horas desde la confirmación.`;
    run(ctx.db, "UPDATE assignment_attempts SET outcome = 'aceptado', reason = ?, responded_at = ? WHERE id = ?", reason ?? null, nowIso, attemptId);
    logEvent(ctx, order.id, 'oferta_respondida', `comercio:${merchantId}`, { merchant_id: merchantId, resultado: 'aceptado' });
    transition(ctx, order.id, ORDER_STATUS.ACEPTADO_POR_COMERCIO, `comercio:${merchantId}`, {
      assigned_merchant_id: merchantId,
      shipping_cents: shipping,
      total_cents: order.subtotal_cents - order.discount_cents + shipping,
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

/** Ofrece el pedido a CanCat como vendedor directo; si CanCat tampoco puede, se cancela sin comercio. */
async function offerFallback(ctx: Ctx, orderId: string) {
  // Se fuerza el fin de los intentos con comercios: offerNext solo puede elegir el respaldo.
  forceFallback.add(orderId);
  try { await offerNext(ctx, orderId); } finally { forceFallback.delete(orderId); }
}
const forceFallback = new Set<string>();

export function releaseReservations(ctx: Ctx, orderId: string) {
  run(ctx.db, "UPDATE stock_reservations SET status = 'liberada' WHERE order_id = ? AND status = 'activa'", orderId);
}

/**
 * Tarea periódica:
 *  - vence ofertas sin respuesta y pasa al siguiente comercio;
 *  - vence reservas de pedidos aceptados que el cliente no pagó.
 */
export async function processTimeouts(ctx: Ctx): Promise<{ expiredOffers: number; expiredReservations: number; shipmentsAdvanced: number }> {
  const nowIso = ctx.clock.now().toISOString();
  // Respaldo de última instancia: pasado el plazo sin que ningún comercio acepte, deja de
  // ofrecerse a comercios y pasa a CanCat. La oferta en curso se anula sin cargo al comercio.
  const fbOrders = all<any>(ctx.db, `SELECT o.id, o.config_version_id, MIN(a.offered_at) first_offer FROM orders o
      JOIN assignment_attempts a ON a.order_id = o.id
     WHERE o.status = ? GROUP BY o.id`, ORDER_STATUS.BUSCANDO_COMERCIO);
  for (const o of fbOrders) {
    const mins = fallbackMinutes(getConfigVersion(ctx, o.config_version_id).cfg);
    if (!mins || Date.parse(nowIso) - Date.parse(o.first_offer) < mins * 60_000) continue;
    if (get(ctx.db, 'SELECT 1 FROM assignment_attempts a JOIN merchants m ON m.id = a.merchant_id WHERE a.order_id = ? AND m.is_operator = 1', o.id)) continue;
    run(ctx.db, `UPDATE assignment_attempts SET outcome = 'anulado', responsible = 'cancat', responded_at = ?,
        reason = 'Pasó el plazo de respaldo: el pedido pasa a CanCat (no cuenta para el comercio)' WHERE order_id = ? AND outcome = 'pendiente'`, nowIso, o.id);
    await offerFallback(ctx, o.id);
  }

  const expired = all<any>(
    ctx.db, "SELECT id, order_id, merchant_id FROM assignment_attempts WHERE outcome = 'pendiente' AND deadline_at < ?", nowIso,
  );
  for (const a of expired) {
    run(ctx.db, "UPDATE assignment_attempts SET outcome = 'sin_respuesta', reason_code = 'sin_respuesta', responsible = 'comercio', responded_at = ?, reason = 'Plazo vencido' WHERE id = ? AND outcome = 'pendiente'", nowIso, a.id);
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
      transition(ctx, o.id, ORDER_STATUS.CANCELADO, 'sistema', { cancel_reason: CANCEL_REASON.RESERVA_VENCIDA, cancel_reason_code: 'reserva_vencida_sin_pago' });
    });
  }
  const shipped = advanceSimulatedShipments(ctx);
  return { expiredOffers: expired.length, expiredReservations: stale.length, shipmentsAdvanced: shipped };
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

/** Solo con el operador simulado: avanza los envíos según su línea de tiempo ficticia. */
export function advanceSimulatedShipments(ctx: Ctx): number {
  const step = ctx.logistics.nextSimulatedStep?.bind(ctx.logistics);
  if (!step) return 0;
  const now = ctx.clock.now();
  let n = 0;
  for (const s of all<any>(ctx.db, "SELECT * FROM shipments WHERE is_simulated = 1 AND status IN ('retirado','en_camino')")) {
    let status = s.status;
    let at = Date.parse(s.updated_at);
    for (let next = step(status); next && at + next.afterMinutes * 60_000 <= now.getTime(); next = step(status)) {
      at += next.afterMinutes * 60_000;
      status = next.status;
      const iso = new Date(at).toISOString();
      tx(ctx.db, () => {
        run(ctx.db, 'UPDATE shipments SET status = ?, updated_at = ? WHERE order_id = ?', status, iso, s.order_id);
        run(ctx.db, 'INSERT INTO shipment_events (order_id, status, detail, created_at) VALUES (?, ?, ?, ?)', s.order_id, status, 'Evento simulado (demo)', iso);
        if (status === 'entregado') {
          const o = get<any>(ctx.db, 'SELECT status FROM orders WHERE id = ?', s.order_id);
          if (o?.status === ORDER_STATUS.ENVIADO) {
            transition(ctx, s.order_id, ORDER_STATUS.ENTREGADO, `logistica:${ctx.logistics.name}`, { delivered_at: iso, delivery_verified_by: s.is_simulated ? 'operador_simulado' : 'operador' });
          }
        }
      });
      n++;
    }
  }
  return n;
}
