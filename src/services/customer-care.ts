import { STORE_CONFIG } from '../config/defaults.js';
import { Ctx } from '../context.js';
import { all, get, run, tx } from '../db/index.js';
import { canTransition, ORDER_STATUS, PAYMENT_STATUS } from '../domain/states.js';
import { logEvent, newCode, queueEmailOnce, transition } from './core.js';
import { registerIssue } from './issues.js';

// ---------- Botón de arrepentimiento ----------

export interface WithdrawalInput {
  orderCode?: string;
  fullName: string;
  email: string;
  phone?: string;
  reason?: string;
}

/**
 * Registra una solicitud de arrepentimiento. Nunca se rechaza automáticamente:
 * el sistema solo calcula una ESTIMACIÓN del plazo para que la revise una persona.
 */
export async function requestWithdrawal(ctx: Ctx, input: WithdrawalInput) {
  const errs: string[] = [];
  if (!input.fullName?.trim()) errs.push('Ingresá tu nombre.');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(input.email ?? '')) errs.push('Ingresá un correo válido.');
  if (errs.length) return { ok: false as const, errors: errs };

  const now = ctx.clock.now();
  const code = newCode('ARR');
  const email = input.email.trim().toLowerCase();
  const orderCode = input.orderCode?.trim().toUpperCase() || null;

  const result = tx(ctx.db, () => {
    // Solo se vincula al pedido si el correo coincide con el del comprador.
    const order = orderCode
      ? get<any>(
          ctx.db,
          'SELECT o.* FROM orders o JOIN order_buyers b ON b.order_id = o.id WHERE o.public_code = ? AND b.email = ?',
          orderCode, email,
        )
      : undefined;

    let reference: string | null = null;
    let deadline: string | null = null;
    let within: 'si' | 'no' | 'indeterminado' = 'indeterminado';
    const closedAt: string | null = order?.confirmed_at ?? order?.demo_completed_at ?? null;
    if (order && closedAt) {
      // Plazo: desde la celebración del contrato o la entrega, lo último que ocurra.
      reference = order.delivered_at && order.delivered_at > closedAt ? order.delivered_at : closedAt;
      if (order.delivered_at || [ORDER_STATUS.CONFIRMADO, ORDER_STATUS.DEMO_COMPLETADA, ORDER_STATUS.ENVIADO, ORDER_STATUS.LISTO_PARA_RETIRO].includes(order.status)) {
        deadline = new Date(Date.parse(reference!) + STORE_CONFIG.withdrawalDays * 86400_000).toISOString();
        // Si todavía no se entregó, el plazo no empezó a correr desde la entrega: está en término.
        within = !order.delivered_at || now.toISOString() <= deadline ? 'si' : 'no';
      }
    }

    run(
      ctx.db,
      `INSERT INTO withdrawal_requests (code, order_code_input, order_id, merchant_id, full_name, email, phone, reason,
                                        reference_date, deadline_estimate, within_term_estimate, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'recibida', ?)`,
      code, orderCode, order?.id ?? null, order?.assigned_merchant_id ?? null, input.fullName.trim(), email,
      input.phone?.trim() || null, input.reason?.trim() || null, reference, deadline, within, now.toISOString(),
    );

    if (order && canTransition(order.status, ORDER_STATUS.ARREPENTIMIENTO_SOLICITADO)) {
      transition(ctx, order.id, ORDER_STATUS.ARREPENTIMIENTO_SOLICITADO, 'cliente', {
        // Si ya se cobró, el reintegro queda a gestionar: no se simula una devolución.
        payment_status: order.payment_status === PAYMENT_STATUS.CAPTURADO ? PAYMENT_STATUS.DEVOLUCION_PENDIENTE : order.payment_status,
      }, { codigo: code });
    } else if (order) {
      logEvent(ctx, order.id, 'arrepentimiento_registrado', 'cliente', { codigo: code, estado_pedido: order.status });
    }
    return { orderLinked: !!order };
  });

  await queueEmailOnce(
    ctx, { refCode: code }, 'arrepentimiento_recibido', email,
    `CanCat: recibimos tu solicitud de arrepentimiento ${code}`,
    `Hola ${input.fullName.trim()}:\n\nRegistramos tu solicitud de revocación de compra.\nCódigo de gestión: ${code}\n${orderCode ? `Pedido informado: ${orderCode}\n` : ''}\nVamos a contactarte para coordinar la devolución del producto y el reintegro. No necesitás registrarte ni hacer otro trámite para que la solicitud quede registrada.\n\nCanCat`,
  );
  return { ok: true as const, code, orderLinked: result.orderLinked };
}

// ---------- Atención (consultas y reclamos) ----------

export interface TicketInput {
  kind: 'consulta' | 'reclamo';
  orderCode?: string;
  fullName: string;
  email: string;
  message: string;
}

export async function createTicket(ctx: Ctx, input: TicketInput) {
  const errs: string[] = [];
  if (input.kind !== 'consulta' && input.kind !== 'reclamo') errs.push('Elegí consulta o reclamo.');
  if (!input.fullName?.trim()) errs.push('Ingresá tu nombre.');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(input.email ?? '')) errs.push('Ingresá un correo válido.');
  if (!input.message?.trim()) errs.push('Contanos tu consulta.');
  if (errs.length) return { ok: false as const, errors: errs };

  const code = newCode('ATN');
  const email = input.email.trim().toLowerCase();
  const orderCode = input.orderCode?.trim().toUpperCase() || null;
  const order = orderCode
    ? get<any>(ctx.db, 'SELECT o.* FROM orders o JOIN order_buyers b ON b.order_id = o.id WHERE o.public_code = ? AND b.email = ?', orderCode, email)
    : undefined;
  const derived = order?.assigned_merchant_id ?? null;
  run(
    ctx.db,
    `INSERT INTO support_tickets (code, kind, order_code_input, order_id, derived_merchant_id, full_name, email, message, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    code, input.kind, orderCode, order?.id ?? null, derived, input.fullName.trim(), email, input.message.trim(),
    derived ? 'derivado' : 'abierto', ctx.clock.now().toISOString(),
  );
  if (order) logEvent(ctx, order.id, input.kind === 'reclamo' ? 'reclamo_recibido' : 'consulta_recibida', 'cliente', { codigo: code });
  await queueEmailOnce(
    ctx, { refCode: code }, 'atencion_recibida', email,
    `CanCat: recibimos tu ${input.kind} ${code}`,
    `Hola ${input.fullName.trim()}:\n\nRecibimos tu ${input.kind}. Código: ${code}.\nCanCat la gestiona${derived ? ' junto con el comercio vendedor' : ''} y te vamos a responder a este correo.\n\nCanCat`,
  );
  return { ok: true as const, code };
}

/**
 * Cierre de una derivación. `attributable` lo define una persona de CanCat con evidencia:
 * solo los reclamos procedentes y atribuibles al comercio cuentan en su puntaje.
 */
export function resolveTicket(ctx: Ctx, ticketId: number, note: string, attributable: boolean, by: string) {
  tx(ctx.db, () => {
    const t = get<any>(ctx.db, 'SELECT * FROM support_tickets WHERE id = ?', ticketId);
    if (!t || t.status === 'resuelto') throw new Error('Ticket inexistente o ya resuelto');
    run(
      ctx.db,
      "UPDATE support_tickets SET status = 'resuelto', resolved_at = ?, resolution_note = ?, attributable_to_merchant = ? WHERE id = ?",
      ctx.clock.now().toISOString(), note, attributable ? 1 : 0, ticketId,
    );
    if (attributable && t.kind === 'reclamo' && t.order_id && t.derived_merchant_id) {
      registerIssue(ctx, { orderId: t.order_id, kind: 'reclamo', reasonCode: 'reclamo_procedente', responsible: 'comercio', detail: `${t.code}: ${note}`, by });
    }
  });
}

/**
 * Compatibilidad: incumplimiento verificado y atribuible al comercio (faltante, cancelación o
 * reclamo procedente). Para registrar cualquier caso con motivo y responsable, usar registerIssue.
 */
export function registerAttributableIncident(ctx: Ctx, orderId: string, tipo: 'faltante' | 'cancelacion' | 'reclamo', note: string, by: string) {
  const o = get<any>(ctx.db, 'SELECT assigned_merchant_id FROM orders WHERE id = ?', orderId);
  if (!o?.assigned_merchant_id) throw new Error('El pedido no tiene comercio asignado');
  if (!note.trim()) throw new Error('Describí la evidencia del incumplimiento');
  const reasonCode = tipo === 'faltante' ? 'faltante_en_entrega' : tipo === 'reclamo' ? 'reclamo_procedente' : 'otro';
  registerIssue(ctx, { orderId, kind: tipo, reasonCode, responsible: 'comercio', detail: note, by });
}

export function ticketsForMerchant(ctx: Ctx, merchantId: string) {
  return all<any>(
    ctx.db,
    `SELECT t.code, t.kind, t.message, t.status, t.created_at, o.public_code FROM support_tickets t
       LEFT JOIN orders o ON o.id = t.order_id WHERE t.derived_merchant_id = ? ORDER BY t.created_at DESC`,
    merchantId,
  );
}

export function withdrawalsForMerchant(ctx: Ctx, merchantId: string) {
  return all<any>(
    ctx.db,
    `SELECT w.code, w.status, w.created_at, w.within_term_estimate, o.public_code FROM withdrawal_requests w
       LEFT JOIN orders o ON o.id = w.order_id WHERE w.merchant_id = ? ORDER BY w.created_at DESC`,
    merchantId,
  );
}
