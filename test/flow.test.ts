import { describe, it, expect } from 'vitest';
import { setup, placeOrder, pendingAttempt, order, get, run } from './helpers.js';
import { respondToOffer, processTimeouts } from '../src/services/assignment.js';
import { payAndConfirm, pendingOffersForMerchant, merchantOrderView, customerOrderView } from '../src/services/orders.js';
import { PendingPaymentGateway, DemoPaymentGateway, paymentGatewayFromEnv } from '../src/integrations/payments.js';
import { all } from '../src/db/index.js';

describe('recorrido de compra', () => {
  it('ofrece al mejor candidato y no confirma antes de que acepte y se pague', async () => {
    const ctx = setup();
    const { id } = await placeOrder(ctx);
    expect(order(ctx, id).status).toBe('buscando_comercio');
    const att = pendingAttempt(ctx, id);
    expect(att).toBeTruthy();
    await expect(payAndConfirm(ctx, id, true)).rejects.toThrow(/comercio vendedor/);
    expect(order(ctx, id).payment_status).toBe('no_iniciado');
  });

  it('reintenta con el siguiente comercio sin avisar al cliente y confirma con un único correo', async () => {
    const ctx = setup();
    const { id } = await placeOrder(ctx);
    const first = pendingAttempt(ctx, id);
    await respondToOffer(ctx, first.id, first.merchant_id, 'sin_stock', 'sin unidades');
    const second = pendingAttempt(ctx, id);
    expect(second.merchant_id).not.toBe(first.merchant_id);
    ctx.clock.advanceMinutes(20); // vence la segunda oferta
    await processTimeouts(ctx);
    const third = pendingAttempt(ctx, id);
    expect(third).toBeTruthy();
    expect([first.merchant_id, second.merchant_id]).not.toContain(third.merchant_id);
    // Ningún correo al cliente por los intentos.
    expect(all(ctx.db, 'SELECT * FROM emails WHERE order_id = ?', id)).toHaveLength(0);

    await respondToOffer(ctx, third.id, third.merchant_id, 'aceptar');
    const o = order(ctx, id);
    expect(o.status).toBe('aceptado_por_comercio');
    expect(o.assigned_merchant_id).toBe(third.merchant_id);
    // El cliente ve al vendedor antes de pagar.
    expect(customerOrderView(ctx, id).seller.legal_name).toMatch(/FICTICIO/);

    const r = await payAndConfirm(ctx, id, true);
    expect(r.ok).toBe(true);
    const c = order(ctx, id);
    expect(c.status).toBe('confirmado');
    expect(c.payment_status).toBe('capturado');
    expect(c.invoice_status).toBe('pendiente_emision_por_comercio');
    const emails = all<any>(ctx.db, 'SELECT * FROM emails WHERE order_id = ?', id);
    expect(emails).toHaveLength(1);
    expect(emails[0].kind).toBe('confirmacion_pedido');
    expect(emails[0].status).toBe('en_cola_sin_proveedor');
    expect(emails[0].body).toMatch(/Vendedor/);
    expect(emails[0].body).toMatch(/Factura/);
    expect(emails[0].body).toMatch(/arrepentimiento/i);
    // Reintentar el pago no duplica nada.
    await expect(payAndConfirm(ctx, id, true)).rejects.toThrow();
    expect(all(ctx.db, 'SELECT * FROM emails WHERE order_id = ?', id)).toHaveLength(1);

    const attempts = all<any>(ctx.db, 'SELECT outcome FROM assignment_attempts WHERE order_id = ? ORDER BY attempt_number', id);
    expect(attempts.map((a) => a.outcome)).toEqual(['sin_stock', 'sin_respuesta', 'aceptado']);
  });

  it('cancela sin cobrar si ningún comercio puede tomar el pedido', async () => {
    const ctx = setup();
    const { id } = await placeOrder(ctx);
    for (let i = 0; i < 10; i++) {
      const a = pendingAttempt(ctx, id);
      if (!a) break;
      await respondToOffer(ctx, a.id, a.merchant_id, 'rechazar', 'sin capacidad');
    }
    const o = order(ctx, id);
    expect(o.status).toBe('cancelado');
    expect(o.cancel_reason).toBe('sin_comercio_disponible');
    expect(o.payment_status).toBe('no_iniciado');
    const emails = all<any>(ctx.db, 'SELECT kind FROM emails WHERE order_id = ?', id);
    expect(emails.map((e) => e.kind)).toEqual(['pedido_no_concretado']);
  });

  it('CP sin cobertura: no hay venta', async () => {
    const ctx = setup();
    const { id } = await placeOrder(ctx, undefined, (await import('./helpers.js')).buyer({ postalCode: '9410' }));
    expect(order(ctx, id).status).toBe('cancelado');
  });

  it('con la integración de pagos pendiente no confirma ni dice que cobró', async () => {
    const ctx = setup({ payments: new PendingPaymentGateway() });
    const { id } = await placeOrder(ctx);
    const a = pendingAttempt(ctx, id);
    await respondToOffer(ctx, a.id, a.merchant_id, 'aceptar');
    const r = await payAndConfirm(ctx, id, true);
    expect(r.ok).toBe(false);
    const o = order(ctx, id);
    expect(o.status).toBe('aceptado_por_comercio');
    expect(o.payment_status).toBe('integracion_pendiente');
    expect(all(ctx.db, 'SELECT * FROM emails WHERE order_id = ?', id)).toHaveLength(0);
  });

  it('pago rechazado: no confirma', async () => {
    const ctx = setup();
    // Ajusta el precio para que el total termine en 13 centavos (rechazo simulado).
    run(ctx.db, "UPDATE products SET price_cents = 980013 WHERE id = 'p-bentonita-lavanda-4'");
    const { id } = await placeOrder(ctx, [['p-bentonita-lavanda-4', 1]]);
    const a = pendingAttempt(ctx, id);
    await respondToOffer(ctx, a.id, a.merchant_id, 'aceptar');
    run(ctx.db, 'UPDATE orders SET total_cents = 980013 WHERE id = ?', id);
    const r = await payAndConfirm(ctx, id, true);
    expect(r.ok).toBe(false);
    expect(order(ctx, id).status).toBe('aceptado_por_comercio');
    expect(order(ctx, id).payment_status).toBe('rechazado');
  });

  it('libera la reserva si el cliente no paga a tiempo', async () => {
    const ctx = setup();
    const { id } = await placeOrder(ctx);
    const a = pendingAttempt(ctx, id);
    await respondToOffer(ctx, a.id, a.merchant_id, 'aceptar');
    expect(get(ctx.db, "SELECT COUNT(*) n FROM stock_reservations WHERE order_id = ? AND status = 'activa'", id).n).toBe(1);
    ctx.clock.advanceMinutes(31);
    await processTimeouts(ctx);
    expect(order(ctx, id).status).toBe('cancelado');
    expect(order(ctx, id).cancel_reason).toBe('reserva_vencida_sin_pago');
    expect(get(ctx.db, "SELECT COUNT(*) n FROM stock_reservations WHERE order_id = ? AND status = 'activa'", id).n).toBe(0);
  });
});

describe('privacidad', () => {
  it('los candidatos no ven datos personales; el vendedor los ve solo tras confirmar', async () => {
    const ctx = setup();
    const { id } = await placeOrder(ctx);
    const a = pendingAttempt(ctx, id);
    const offers = pendingOffersForMerchant(ctx, a.merchant_id);
    const json = JSON.stringify(offers);
    expect(json).not.toMatch(/Compradora|compradora@|Calle Falsa|5555/);
    expect(offers[0].items[0].quantity).toBe(2);

    await respondToOffer(ctx, a.id, a.merchant_id, 'aceptar');
    expect(merchantOrderView(ctx, a.merchant_id, id)!.buyer).toBeUndefined();
    await payAndConfirm(ctx, id, true);
    const v = merchantOrderView(ctx, a.merchant_id, id)!;
    expect(v.buyer.full_name).toBe('Compradora Prueba');
    expect(v.buyer.marketing_consent).toBe(false);
    expect(all(ctx.db, 'SELECT * FROM buyer_data_disclosures WHERE order_id = ?', id)).toHaveLength(1);
    // Otro comercio no puede ver el pedido.
    const other = get<any>(ctx.db, 'SELECT id FROM merchants WHERE id != ? LIMIT 1', a.merchant_id).id;
    expect(merchantOrderView(ctx, other, id)).toBeUndefined();
  });

  it('modo demo: no simula autorización ni captura; registra simulacion_demo y lo dice en el correo', async () => {
    const ctx = setup({ payments: new DemoPaymentGateway() });
    const { id } = await placeOrder(ctx);
    const a = pendingAttempt(ctx, id);
    await respondToOffer(ctx, a.id, a.merchant_id, 'aceptar');
    const r = await payAndConfirm(ctx, id, true);
    expect(r.ok).toBe(true);
    const o = order(ctx, id);
    expect(o.status).toBe('confirmado');
    expect(o.payment_status).toBe('simulacion_demo');
    expect(o.payment_reference).toBeNull();
    const ops = all<any>(ctx.db, 'SELECT operation FROM payment_operations WHERE order_id = ?', id).map((x) => x.operation);
    expect(ops).toEqual(['simulacion_demo']);
    const mail = get<any>(ctx.db, 'SELECT body FROM emails WHERE order_id = ?', id);
    expect(mail.body).toMatch(/no se procesó ningún pago/);
    expect(mail.body).not.toMatch(/capturado/);
    const g: { capture(r: string, a: number): Promise<unknown> } = new DemoPaymentGateway();
    expect(await g.capture('x', 1)).toMatchObject({ result: 'unsupported' });
  });

  it('el modo demo de pagos solo se habilita con DEMO_MODE', () => {
    expect(() => paymentGatewayFromEnv('demo', false)).toThrow();
    expect(paymentGatewayFromEnv(undefined, true).mode).toBe('pending');
  });
});
