import { describe, it, expect } from 'vitest';
import { setup, placeOrder, pendingAttempt, order, get, buyer } from './helpers.js';
import { respondToOffer } from '../src/services/assignment.js';
import { payAndConfirm, merchantUpdateFulfillment } from '../src/services/orders.js';
import { requestWithdrawal, createTicket, resolveTicket } from '../src/services/customer-care.js';
import { recalculateScore } from '../src/services/scores.js';

async function confirmed(ctx: any) {
  const { id, publicCode } = await placeOrder(ctx);
  const a = pendingAttempt(ctx, id);
  await respondToOffer(ctx, a.id, a.merchant_id, 'aceptar');
  await payAndConfirm(ctx, id, true, buyer());
  return { id, publicCode, merchantId: a.merchant_id as string };
}

describe('botón de arrepentimiento', () => {
  it('registra la solicitud sin registro y genera código', async () => {
    const ctx = setup();
    const { id, publicCode, merchantId } = await confirmed(ctx);
    merchantUpdateFulfillment(ctx, merchantId, id, 'enviado');
    merchantUpdateFulfillment(ctx, merchantId, id, 'entregado', undefined, undefined, order(ctx, id).delivery_code);
    ctx.clock.advanceMinutes(60 * 24 * 3);
    const r = await requestWithdrawal(ctx, { orderCode: publicCode, fullName: 'Compradora', email: 'COMPRADORA@ejemplo.invalid' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.code).toMatch(/^ARR-[A-Z0-9]{8}$/);
    expect(r.orderLinked).toBe(true);
    const w = get<any>(ctx.db, 'SELECT * FROM withdrawal_requests WHERE code = ?', r.code);
    expect(w.within_term_estimate).toBe('si');
    const o = order(ctx, id);
    expect(o.status).toBe('arrepentimiento_solicitado');
    // No se simula un reintegro: queda pendiente de gestión.
    expect(o.payment_status).toBe('devolucion_pendiente');
    expect(get<any>(ctx.db, "SELECT COUNT(*) n FROM emails WHERE ref_code = ? AND kind = 'arrepentimiento_recibido'", r.code).n).toBe(1);
  });

  it('fuera de plazo igual se registra (solo se marca para revisión)', async () => {
    const ctx = setup();
    const { id, publicCode, merchantId } = await confirmed(ctx);
    merchantUpdateFulfillment(ctx, merchantId, id, 'enviado');
    merchantUpdateFulfillment(ctx, merchantId, id, 'entregado', undefined, undefined, order(ctx, id).delivery_code);
    ctx.clock.advanceMinutes(60 * 24 * 11);
    const r = await requestWithdrawal(ctx, { orderCode: publicCode, fullName: 'Compradora', email: 'compradora@ejemplo.invalid' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(get<any>(ctx.db, 'SELECT * FROM withdrawal_requests WHERE code = ?', r.code).within_term_estimate).toBe('no');
  });

  it('sin número de pedido también se registra', async () => {
    const ctx = setup();
    const r = await requestWithdrawal(ctx, { fullName: 'Alguien', email: 'alguien@ejemplo.invalid' });
    expect(r.ok).toBe(true);
  });

  it('un correo que no coincide no vincula ni cambia el pedido', async () => {
    const ctx = setup();
    const { id, publicCode } = await confirmed(ctx);
    const r = await requestWithdrawal(ctx, { orderCode: publicCode, fullName: 'Otro', email: 'otro@ejemplo.invalid' });
    expect(r.ok && r.orderLinked).toBe(false);
    expect(order(ctx, id).status).toBe('confirmado');
  });
});

describe('atención', () => {
  it('deriva al comercio vendedor y solo los reclamos atribuibles afectan el puntaje', async () => {
    const ctx = setup();
    const { publicCode, merchantId } = await confirmed(ctx);
    const before = recalculateScore(ctx, merchantId).breakdown.inputs.attributableIncidents;
    const t = await createTicket(ctx, { kind: 'reclamo', orderCode: publicCode, fullName: 'Compradora', email: 'compradora@ejemplo.invalid', message: 'Llegó roto' });
    expect(t.ok).toBe(true);
    const row = get<any>(ctx.db, 'SELECT * FROM support_tickets WHERE code = ?', (t as any).code);
    expect(row.derived_merchant_id).toBe(merchantId);
    expect(row.status).toBe('derivado');
    resolveTicket(ctx, row.id, 'Se verificó embalaje deficiente del comercio', true, 'admin');
    expect(recalculateScore(ctx, merchantId).breakdown.inputs.attributableIncidents).toBe(before + 1);
  });
});
