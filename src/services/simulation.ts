/**
 * Simulador de la demo: genera pedidos ficticios y respuestas de comercios para poblar el
 * tablero. Solo funciona con DEMO_MODE, reloj de demo y pago simulado. Todo lo que crea
 * (compradores, códigos, respuestas) es ficticio.
 */
import { REJECTION_REASONS, RejectionCode } from '../config/defaults.js';
import { registerIssue } from './issues.js';
import { Ctx, DemoClock } from '../context.js';
import { all, get } from '../db/index.js';
import { ORDER_STATUS } from '../domain/states.js';
import { processTimeouts, respondToOffer } from './assignment.js';
import { createTicket, requestWithdrawal, resolveTicket } from './customer-care.js';
import { createOrderFromCart, ensureCart, merchantUpdateFulfillment, payAndConfirm, setCartItem } from './orders.js';

export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class SimulationError extends Error {}

function assertDemo(ctx: Ctx): DemoClock {
  if (!ctx.demoMode || !(ctx.clock instanceof DemoClock) || ctx.payments.name !== 'demo') {
    throw new SimulationError('El simulador solo funciona en modo demo con reloj y pagos simulados.');
  }
  return ctx.clock;
}

/** Perfil simulado del comercio a partir de su historial (más aceptación si históricamente acepta más). */
function profile(ctx: Ctx, merchantId: string) {
  const h = get<any>(ctx.db, 'SELECT SUM(offers) o, SUM(accepted_in_time) a FROM merchant_metric_history WHERE merchant_id = ?', merchantId);
  const acc = h?.o ? h.a / h.o : 0.8;
  return { accept: Math.min(0.8, Math.max(0.3, acc - 0.25)), noResponse: 0.1 };
}

const REASON_WEIGHTS: [RejectionCode, number][] = [
  ['sin_stock', 0.35], ['sin_logistica', 0.2], ['capacidad_completa', 0.15], ['fuera_de_horario', 0.12],
  ['zona_no_cubierta_hoy', 0.06], ['producto_danado_o_vencido', 0.05], ['local_cerrado_imprevisto', 0.04], ['otro', 0.03],
];
function pickReason(rnd: () => number): RejectionCode {
  let x = rnd();
  for (const [c, w] of REASON_WEIGHTS) if ((x -= w) <= 0) return c;
  return 'otro';
}

/**
 * Hace responder a los comercios con ofertas pendientes. Antes de cada respuesta adelanta el
 * reloj de demo unos minutos para que los tiempos de respuesta sean realistas.
 */
export async function simulateResponses(ctx: Ctx, rnd = Math.random, maxSteps = 50) {
  const clock = assertDemo(ctx);
  let steps = 0;
  for (; steps < maxSteps; steps++) {
    const a = get<any>(ctx.db, "SELECT * FROM assignment_attempts WHERE outcome = 'pendiente' ORDER BY offered_at LIMIT 1");
    if (!a) break;
    const p = profile(ctx, a.merchant_id);
    const r = rnd();
    const remaining = (Date.parse(a.deadline_at) - clock.now().getTime()) / 60_000;
    if (r < p.noResponse) {
      clock.advanceMinutes(Math.max(1, remaining + 1));
      await processTimeouts(ctx);
      continue;
    }
    clock.advanceMinutes(Math.max(0.5, Math.min(remaining - 0.5, 1 + rnd() * 9)));
    const decision = r < p.noResponse + p.accept ? 'aceptar' : pickReason(rnd);
    await respondToOffer(ctx, a.id, a.merchant_id, decision, decision === 'otro' ? 'Motivo simulado (demo)' : undefined);
  }
  return steps;
}

const FIRST = ['Lucía', 'Martín', 'Sofía', 'Juan', 'Valentina', 'Tomás', 'Camila', 'Mateo', 'Julieta', 'Bruno'];
const COUPON_MIX: (string | null)[] = ['ELCANTON', 'ELCANTON', 'SANMATIAS', 'PUERTOS', null, null];

/**
 * Genera `n` pedidos ficticios repartidos en los últimos `days` días y los lleva por el
 * circuito completo (asignación, pago simulado, entrega, algunos reclamos y arrepentimientos).
 */
export async function simulateScenario(ctx: Ctx, n = 30, days = 14, seed = 42) {
  const clock = assertDemo(ctx);
  const rnd = mulberry32(seed);
  const pick = <T>(xs: T[]) => xs[Math.floor(rnd() * xs.length)];
  const products = all<any>(ctx.db, 'SELECT id FROM products WHERE active = 1').map((p) => p.id);
  const cps = all<any>(ctx.db, 'SELECT code FROM postal_codes').map((p) => p.code);
  // El comprador ficticio le dicta su código de entrega al comercio.
  const codeOf = (oid: string) => get<any>(ctx.db, 'SELECT delivery_code FROM orders WHERE id = ?', oid)?.delivery_code as string | undefined;
  const startOffset = clock.offsetMs;
  clock.offsetMs = startOffset - days * 86400_000;
  const step = (days * 24 * 60) / n;
  const summary = { pedidos: 0, demosCompletadas: 0, sinComercio: 0, reclamos: 0, arrepentimientos: 0, faltasEntrega: 0 };

  // Acciones futuras (entregas, reclamos, arrepentimientos) en orden temporal.
  type Job = { at: number; run: () => Promise<void> | void };
  const queue: Job[] = [];
  const later = (minutes: number, run: Job['run']) => queue.push({ at: clock.offsetMs + minutes * 60_000, run });
  const drainUntil = async (offset: number) => {
    queue.sort((a, b) => a.at - b.at);
    while (queue.length && queue[0].at <= offset) {
      const job = queue.shift()!;
      if (clock.offsetMs < job.at) clock.offsetMs = job.at;
      await processTimeouts(ctx);
      try { await job.run(); } catch { /* el estado cambió (p. ej. arrepentimiento): se omite */ }
      queue.sort((a, b) => a.at - b.at);
    }
  };

  for (let i = 0; i < n; i++) {
    const target = startOffset - days * 86400_000 + i * step * 60_000 + rnd() * step * 30_000;
    await drainUntil(target);
    if (clock.offsetMs < target) clock.offsetMs = target;
    await processTimeouts(ctx);

    const cart = ensureCart(ctx);
    const k = 1 + Math.floor(rnd() * 2);
    for (let j = 0; j < k; j++) setCartItem(ctx, cart, pick(products), 1 + Math.floor(rnd() * 2), true);
    const name = `${pick(FIRST)} Demo ${String(i + 1).padStart(3, '0')}`;
    const email = `cliente${String(i + 1).padStart(3, '0')}@ejemplo.invalid`;
    const delivery = rnd() < 0.75 ? 'envio' : 'retiro';
    const { id, publicCode } = await createOrderFromCart(ctx, cart, {
      postalCode: pick(cps), deliveryMethod: delivery, couponCode: pick(COUPON_MIX) ?? undefined,
    });
    // Los datos personales (ficticios) se cargan recién en la revisión, con un comercio que aceptó.
    const buyerData = {
      fullName: name, email, phone: '11 0000 0000', streetAddress: delivery === 'envio' ? 'Domicilio ficticio 123' : '',
      marketingConsent: rnd() < 0.3, privacyAcknowledged: true,
    };
    summary.pedidos++;
    await simulateResponses(ctx, rnd);
    let o = get<any>(ctx.db, 'SELECT * FROM orders WHERE id = ?', id)!;
    if (o.status === ORDER_STATUS.ACEPTADO_POR_COMERCIO) {
      clock.advanceMinutes(2 + rnd() * 10);
      if (rnd() < 0.95) await payAndConfirm(ctx, id, true, buyerData);
      else later(45, () => undefined); // la reserva vence sola en el próximo processTimeouts
    }
    o = get<any>(ctx.db, 'SELECT * FROM orders WHERE id = ?', id)!;
    if (o.status === ORDER_STATUS.CANCELADO && o.cancel_reason === 'sin_comercio_disponible') summary.sinComercio++;
    if (o.status !== ORDER_STATUS.DEMO_COMPLETADA) continue;

    summary.demosCompletadas++;
    const m = o.assigned_merchant_id;
    let doneAt: number;
    if (o.delivery_method === 'envio') {
      const t1 = 60 + rnd() * 600;
      later(t1, () => { merchantUpdateFulfillment(ctx, m, id, 'enviado'); });
      const ownFleet = get<any>(ctx.db, 'SELECT delivery_mode FROM merchants WHERE id = ?', m).delivery_mode === 'propia';
      doneAt = t1 + (ownFleet ? 120 + rnd() * 1800 : 160);
      // Algunos intentos de entrega fallan (simulado) con motivos de distintos responsables.
      if (rnd() < 0.18) {
        const code = pick(ownFleet ? ['direccion_incompleta', 'sin_logistica', 'fuerza_mayor'] : ['direccion_incompleta', 'problema_logistico', 'fuerza_mayor']);
        summary.faltasEntrega++;
        later(t1 + 30, () => { registerIssue(ctx, { orderId: id, kind: 'falta_entrega', reasonCode: code, detail: 'Intento de entrega fallido (simulado)', by: `comercio:${m}`, byMerchant: true }); });
      }
      if (ownFleet) later(doneAt, () => { merchantUpdateFulfillment(ctx, m, id, 'entregado', undefined, undefined, codeOf(id)); });
    } else {
      const t1 = 60 + rnd() * 240;
      later(t1, () => { merchantUpdateFulfillment(ctx, m, id, 'listo_para_retiro'); });
      doneAt = t1 + 120 + rnd() * 1200;
      later(doneAt, () => { merchantUpdateFulfillment(ctx, m, id, 'entregado', undefined, undefined, codeOf(id)); });
    }
    const x = rnd();
    if (x < 0.22) {
      const isClaim = x < 0.12;
      summary.reclamos++;
      later(doneAt + 60 + rnd() * 1440, async () => {
        const t = await createTicket(ctx, {
          kind: isClaim ? 'reclamo' : 'consulta', orderCode: publicCode, fullName: name, email,
          message: isClaim ? pick(['El paquete llegó con la bolsa rota (simulado).', 'Faltó una unidad (simulado).', 'Llegó tarde (simulado).'])
            : pick(['¿Puedo cambiar el sabor? (simulado)', '¿Cuándo me llega la factura? (simulado)']),
        });
        if (t.ok && rnd() < 0.75) {
          later(60 + rnd() * 3000, () => {
            const tk = get<any>(ctx.db, 'SELECT id, kind FROM support_tickets WHERE code = ?', t.code)!;
            resolveTicket(ctx, tk.id, 'Resuelto con el comercio (simulado).', tk.kind === 'reclamo' && rnd() < 0.5, 'simulador');
          });
        }
      });
    } else if (x < 0.27) {
      summary.arrepentimientos++;
      later(doneAt + 60 * 24 * (1 + rnd() * 5), async () => {
        await requestWithdrawal(ctx, { orderCode: publicCode, fullName: name, email, reason: 'Arrepentimiento simulado (demo)' });
      });
    }
  }
  // Ejecutar lo que ya "pasó"; lo posterior a ahora queda en curso (pedidos aún en camino).
  await drainUntil(startOffset);
  if (clock.offsetMs < startOffset) clock.offsetMs = startOffset;
  await processTimeouts(ctx);
  return summary;
}
