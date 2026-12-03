import { randomInt } from 'node:crypto';
import { Ctx } from '../context.js';
import { get, run, tx } from '../db/index.js';
import { ORDER_STATUS } from '../domain/states.js';
import { logEvent, transition } from './core.js';
import { createTicket } from './customer-care.js';
import { registerIssue } from './issues.js';

/**
 * Verificación de la entrega.
 *
 * - Entrega por el comercio (reparto propio o retiro en el local): el comprador ve un código de
 *   4 dígitos en su pedido y se lo dicta a quien le entrega. El comercio solo puede marcar
 *   "Entregado" ingresando ese código. Tras MAX_FAILURES intentos fallidos se bloquea y la
 *   entrega la tiene que registrar CanCat con evidencia.
 * - Envío por operador logístico: la entrega la informa el seguimiento del operador (hoy solo
 *   existe el operador simulado de la demo; no hay integración real).
 * - El comprador puede confirmar que recibió o informar un problema. Un problema crea un reclamo
 *   y una falta de entrega "a determinar" para que CanCat la revise. No penaliza al comercio
 *   hasta que CanCat la atribuya.
 */

export const MAX_FAILURES = 5;

export class DeliveryError extends Error {}

export const newDeliveryCode = () => String(randomInt(0, 10000)).padStart(4, '0');

/** ¿La entrega la hace el comercio (y por lo tanto se verifica con código)? */
export function deliveredByMerchant(ctx: Ctx, orderId: string): boolean {
  return !get(ctx.db, 'SELECT 1 FROM shipments WHERE order_id = ?', orderId);
}

/**
 * Valida el código ingresado por el comercio. Devuelve true si coincide. Pedidos anteriores a
 * esta verificación (sin código) se aceptan sin verificar y quedan registrados como tales.
 */
export function checkDeliveryCode(ctx: Ctx, order: any, code: string | undefined, actor: string): boolean {
  if (!order.delivery_code) return false;
  if ((order.delivery_code_failures ?? 0) >= MAX_FAILURES) {
    throw new DeliveryError('Se superó la cantidad de intentos con código incorrecto. Contactá a CanCat para registrar la entrega.');
  }
  const given = String(code ?? '').trim();
  if (!/^\d{4}$/.test(given)) throw new DeliveryError('Ingresá el código de entrega de 4 dígitos que te da el comprador.');
  if (given !== order.delivery_code) {
    run(ctx.db, 'UPDATE orders SET delivery_code_failures = delivery_code_failures + 1 WHERE id = ?', order.id);
    logEvent(ctx, order.id, 'codigo_entrega_incorrecto', actor, { intentos: (order.delivery_code_failures ?? 0) + 1 });
    const left = MAX_FAILURES - (order.delivery_code_failures ?? 0) - 1;
    throw new DeliveryError(left > 0 ? `Código incorrecto. Te quedan ${left} intentos.` : 'Código incorrecto. Se bloqueó: contactá a CanCat.');
  }
  return true;
}

/** CanCat registra una entrega con evidencia (p. ej. si el código quedó bloqueado). */
export function registerVerifiedDelivery(ctx: Ctx, orderId: string, note: string, by: string) {
  if (!note.trim()) throw new DeliveryError('Describí la evidencia de la entrega.');
  tx(ctx.db, () => {
    const o = get<any>(ctx.db, 'SELECT * FROM orders WHERE id = ?', orderId);
    if (!o) throw new DeliveryError('Pedido inexistente');
    if (o.status !== ORDER_STATUS.ENVIADO && o.status !== ORDER_STATUS.LISTO_PARA_RETIRO) {
      throw new DeliveryError('Solo se registra la entrega de un pedido enviado o listo para retirar.');
    }
    transition(ctx, orderId, ORDER_STATUS.ENTREGADO, by, {
      delivered_at: ctx.clock.now().toISOString(), delivery_verified_by: 'cancat', delivery_verification_note: note.trim(),
    }, { verificacion: 'cancat', nota: note.trim(), ...(o.is_simulation ? { simulado: true } : {}) });
  });
}

export function confirmReceipt(ctx: Ctx, orderId: string) {
  const o = get<any>(ctx.db, 'SELECT * FROM orders WHERE id = ?', orderId);
  if (!o || o.status !== ORDER_STATUS.ENTREGADO) throw new DeliveryError('Podés confirmar la recepción cuando el pedido figure como entregado.');
  if (o.buyer_confirmed_at || o.buyer_problem_at) return;
  const now = ctx.clock.now().toISOString();
  run(ctx.db, 'UPDATE orders SET buyer_confirmed_at = ? WHERE id = ?', now, orderId);
  logEvent(ctx, orderId, 'comprador_confirma_recepcion', 'cliente', o.is_simulation ? { simulado: true } : undefined);
}

const PROBLEM_STATES: string[] = [ORDER_STATUS.ENVIADO, ORDER_STATUS.LISTO_PARA_RETIRO, ORDER_STATUS.ENTREGADO];

export async function reportDeliveryProblem(ctx: Ctx, orderId: string, message: string) {
  const o = get<any>(ctx.db, 'SELECT o.*, b.full_name, b.email FROM orders o JOIN order_buyers b ON b.order_id = o.id WHERE o.id = ?', orderId);
  if (!o || !PROBLEM_STATES.includes(o.status)) throw new DeliveryError('Podés informar un problema cuando el pedido está en camino, listo para retirar o entregado.');
  if (o.buyer_problem_at) throw new DeliveryError('Ya nos informaste un problema con este pedido: lo estamos revisando.');
  if (!message.trim()) throw new DeliveryError('Contanos qué pasó con la entrega.');
  const t = await createTicket(ctx, { kind: 'reclamo', orderCode: o.public_code, fullName: o.full_name, email: o.email, message: `Problema con la entrega: ${message.trim()}` });
  if (!t.ok) throw new DeliveryError(t.errors.join(' '));
  run(ctx.db, 'UPDATE orders SET buyer_problem_at = ? WHERE id = ?', ctx.clock.now().toISOString(), orderId);
  registerIssue(ctx, { orderId, kind: 'falta_entrega', reasonCode: 'comprador_informa_no_recibido', detail: `${t.code}: ${message.trim()}`, by: 'cliente' });
  return t.code;
}

export const VERIFICATION_LABEL: Record<string, string> = {
  codigo_comprador: 'Verificada con el código del comprador',
  operador: 'Informada por el operador logístico',
  operador_simulado: 'Informada por el operador logístico (simulado)',
  cancat: 'Registrada por CanCat con evidencia',
};
