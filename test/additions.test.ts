import { describe, it, expect } from 'vitest';
import { setup, placeOrder, pendingAttempt, order, buyer, get } from './helpers.js';
import { respondToOffer, processTimeouts } from '../src/services/assignment.js';
import { payAndConfirm, merchantUpdateFulfillment, normalizeCouponCode } from '../src/services/orders.js';
import { all } from '../src/db/index.js';
import { makeCtx } from '../src/context.js';

describe('cupones de origen', () => {
  it('normaliza códigos con tildes y espacios', () => {
    expect(normalizeCouponCode('El Cantón')).toBe('ELCANTON');
    expect(normalizeCouponCode('san matías')).toBe('SANMATIAS');
  });

  it('aplica 15% sobre productos, registra el origen y que lo absorbe CanCat', async () => {
    const ctx = setup();
    const { id } = await placeOrder(ctx, [['p-silica-lavanda-38', 1]], buyer({ couponCode: 'El Cantón', deliveryMethod: 'retiro', streetAddress: '' }));
    const o = order(ctx, id);
    expect(o.origin).toBe('El Cantón');
    expect(o.discount_cents).toBe(Math.round(1250000 * 0.15 / 100) * 100);
    expect(o.discount_funded_by).toBe('cancat');
    const a = pendingAttempt(ctx, id);
    await respondToOffer(ctx, a.id, a.merchant_id, 'aceptar');
    expect(order(ctx, id).total_cents).toBe(1250000 - o.discount_cents);
  });

  it('rechaza un cupón inexistente', async () => {
    const ctx = setup();
    await expect(placeOrder(ctx, undefined, buyer({ couponCode: 'NOEXISTE' }))).rejects.toThrow(/no es válido/);
  });
});

describe('motivos de rechazo', () => {
  it('guarda el motivo codificado y solo los de stock afectan inventario', async () => {
    const ctx = setup();
    const { id } = await placeOrder(ctx);
    const a1 = pendingAttempt(ctx, id);
    await respondToOffer(ctx, a1.id, a1.merchant_id, 'sin_logistica', 'sin moto hoy');
    const a2 = pendingAttempt(ctx, id);
    await respondToOffer(ctx, a2.id, a2.merchant_id, 'producto_danado_o_vencido');
    const rows = all<any>(ctx.db, 'SELECT outcome, reason_code, reason FROM assignment_attempts WHERE order_id = ? ORDER BY attempt_number', id);
    expect(rows[0]).toMatchObject({ outcome: 'rechazado', reason_code: 'sin_logistica', reason: 'sin moto hoy' });
    expect(rows[1]).toMatchObject({ outcome: 'sin_stock', reason_code: 'producto_danado_o_vencido' });
  });
});

describe('logística tercerizada', () => {
  it('sin operador contratado, los comercios tercerizados no son elegibles para envío', async () => {
    const base = setup();
    const ctx = makeCtx(base.db, { clock: base.clock, payments: base.payments, demoMode: true }); // logística pendiente
    const { id } = await placeOrder(ctx);
    const run = JSON.parse(get<any>(ctx.db, 'SELECT evaluation_json FROM assignment_runs WHERE order_id = ?', id).evaluation_json);
    const masch = run.candidatos.find((c: any) => c.merchantId === 'm-demo-maschwitz');
    expect(masch.checks.find((c: any) => c.name === 'logistica_disponible').ok).toBe(false);
  });

  it('con el operador simulado cotiza, crea el envío y lo entrega al avanzar el reloj', async () => {
    const ctx = setup();
    // Forzar que el primero sea Maschwitz (tercerizado).
    const { id } = await placeOrder(ctx);
    let a = pendingAttempt(ctx, id);
    while (a && a.merchant_id !== 'm-demo-maschwitz') {
      await respondToOffer(ctx, a.id, a.merchant_id, 'capacidad_completa');
      a = pendingAttempt(ctx, id);
    }
    expect(a.merchant_id).toBe('m-demo-maschwitz');
    await respondToOffer(ctx, a.id, a.merchant_id, 'aceptar');
    expect(order(ctx, id).shipping_cents).toBeGreaterThan(0);
    await payAndConfirm(ctx, id, true, buyer());
    expect(get<any>(ctx.db, 'SELECT status FROM shipments WHERE order_id = ?', id).status).toBe('creado');
    merchantUpdateFulfillment(ctx, a.merchant_id, id, 'enviado');
    ctx.clock.advanceMinutes(200);
    await processTimeouts(ctx);
    expect(get<any>(ctx.db, 'SELECT status FROM shipments WHERE order_id = ?', id).status).toBe('entregado');
    expect(order(ctx, id).status).toBe('entregado');
  });
});
