import { randomBytes, randomUUID } from 'node:crypto';
import { Ctx } from '../context.js';
import { get, run } from '../db/index.js';
import { canTransition, OrderStatus, ORDER_STATUS, PAYMENT_STATUS } from '../domain/states.js';

export const newId = () => randomUUID();

/** Código legible sin caracteres ambiguos. */
export function newCode(prefix: string, len = 8): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = randomBytes(len);
  let s = '';
  for (const b of bytes) s += alphabet[b % alphabet.length];
  return `${prefix}-${s}`;
}

export const newToken = () => randomBytes(24).toString('base64url');

export function logEvent(
  ctx: Ctx,
  orderId: string,
  type: string,
  actor: string,
  data?: Record<string, unknown>,
  from?: string | null,
  to?: string | null,
) {
  run(
    ctx.db,
    'INSERT INTO order_events (order_id, type, from_status, to_status, actor, data_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    orderId, type, from ?? null, to ?? null, actor, data ? JSON.stringify(data) : null, ctx.clock.now().toISOString(),
  );
}

export class TransitionError extends Error {}

/** Única forma de cambiar orders.status: valida la transición y deja el evento. */
export function transition(
  ctx: Ctx,
  orderId: string,
  to: OrderStatus,
  actor: string,
  extra: Record<string, unknown> = {},
  data?: Record<string, unknown>,
) {
  const o = get<{ status: OrderStatus; payment_status: string; assigned_merchant_id: string | null }>(
    ctx.db, 'SELECT status, payment_status, assigned_merchant_id FROM orders WHERE id = ?', orderId);
  if (!o) throw new TransitionError('Pedido inexistente');
  if (!canTransition(o.status, to)) throw new TransitionError(`Transición inválida ${o.status} -> ${to}`);
  // Una venta solo se confirma con vendedor aceptado y captura confirmada por un procesador.
  if (to === ORDER_STATUS.CONFIRMADO && (!o.assigned_merchant_id || o.payment_status !== PAYMENT_STATUS.CAPTURADO)) {
    throw new TransitionError('No se puede confirmar sin comercio asignado y pago capturado por el procesador.');
  }
  // El cierre de demo solo existe en modo demo y con el paso de pago simulado.
  if (to === ORDER_STATUS.DEMO_COMPLETADA && (!ctx.demoMode || o.payment_status !== PAYMENT_STATUS.SIMULACION_DEMO)) {
    throw new TransitionError('El cierre de demo solo existe en modo demo.');
  }
  const now = ctx.clock.now().toISOString();
  const cols = Object.keys(extra);
  run(
    ctx.db,
    `UPDATE orders SET status = ?, updated_at = ?${cols.map((c) => `, ${c} = ?`).join('')} WHERE id = ?`,
    to, now, ...cols.map((c) => extra[c] as any), orderId,
  );
  logEvent(ctx, orderId, 'cambio_estado', actor, data, o.status, to);
}

/**
 * Registra un correo una sola vez por (pedido, tipo) o (código, tipo).
 * Devuelve false si ya existía: así se garantiza un único correo de confirmación.
 */
export async function queueEmailOnce(
  ctx: Ctx,
  key: { orderId?: string; refCode?: string },
  kind: string,
  to: string,
  subject: string,
  body: string,
): Promise<boolean> {
  const exists = key.orderId
    ? get(ctx.db, 'SELECT 1 FROM emails WHERE order_id = ? AND kind = ?', key.orderId, kind)
    : get(ctx.db, 'SELECT 1 FROM emails WHERE ref_code = ? AND kind = ?', key.refCode, kind);
  if (exists) return false;
  const r = run(
    ctx.db,
    'INSERT INTO emails (order_id, ref_code, kind, to_address, subject, body, status, provider, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    key.orderId ?? null, key.refCode ?? null, kind, to, subject, body, 'registrado', ctx.mailer.name, ctx.clock.now().toISOString(),
  );
  const status = await ctx.mailer.send({ to, subject, body }).catch(() => 'error' as const);
  run(ctx.db, 'UPDATE emails SET status = ? WHERE id = ?', status, Number(r.lastInsertRowid));
  return true;
}

export function money(cents: number | null | undefined): string {
  if (cents === null || cents === undefined) return '-';
  return new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' }).format(cents / 100);
}

export function addMinutes(d: Date, m: number) {
  return new Date(d.getTime() + m * 60_000);
}
