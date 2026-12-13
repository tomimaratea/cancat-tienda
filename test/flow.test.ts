import { describe, it, expect } from 'vitest';
import { setup, placeOrder, pendingAttempt, order, get, run, buyer } from './helpers.js';
import { respondToOffer, processTimeouts } from '../src/services/assignment.js';
import { payAndConfirm, pendingOffersForMerchant, merchantOrderView, customerOrderView, merchantReportInvoice, merchantUpdateFulfillment, saveBuyerDetails, requestAlternativeNotice, notifyAlternative } from '../src/services/orders.js';
import { transition } from '../src/services/core.js';
import { PendingPaymentGateway, DemoPaymentGateway, paymentGatewayFromEnv } from '../src/integrations/payments.js';
import { all } from '../src/db/index.js';

describe('recorrido de compra', () => {
  it('ofrece al mejor candidato y no confirma antes de que acepte y se pague', async () => {
    const ctx = setup();
    const { id } = await placeOrder(ctx);
    expect(order(ctx, id).status).toBe('buscando_comercio');
    const att = pendingAttempt(ctx, id);
    expect(att).toBeTruthy();
    await expect(payAndConfirm(ctx, id, true, buyer())).rejects.toThrow(/comercio vendedor/);
    expect(order(ctx, id).payment_status).toBe('no_iniciado');
  });

  it('reintenta con el siguiente comercio sin avisar al cliente y confirma con un único correo', async () => {
    const ctx = setup();
    const { id } = await placeOrder(ctx);
    const first = pendingAttempt(ctx, id);
    await respondToOffer(ctx, first.id, first.merchant_id, 'sin_stock', 'sin unidades');
    const second = pendingAttempt(ctx, id);
    expect(second.merchant_id).not.toBe(first.merchant_id);
    ctx.clock.advanceMinutes(3); // vence la segunda oferta (2 min), dentro del plazo total de 5 min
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

    const r = await payAndConfirm(ctx, id, true, buyer());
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
    await expect(payAndConfirm(ctx, id, true, buyer())).rejects.toThrow();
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
    // Sin datos personales todavía (se piden recién con un comercio que aceptó): el aviso es en pantalla, no por correo.
    expect(emails).toHaveLength(0);
    expect(get(ctx.db, 'SELECT COUNT(*) n FROM order_buyers WHERE order_id = ?', id).n).toBe(0);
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
    const r = await payAndConfirm(ctx, id, true, buyer());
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
    const r = await payAndConfirm(ctx, id, true, buyer());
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
    await payAndConfirm(ctx, id, true, buyer());
    const v = merchantOrderView(ctx, a.merchant_id, id)!;
    expect(v.buyer.full_name).toBe('Compradora Prueba');
    // El correo es de CanCat: el comercio vendedor no lo recibe ni queda en lo compartido.
    expect(v.buyer.email).toBeUndefined();
    expect(JSON.stringify(v)).not.toMatch(/compradora@ejemplo/);
    expect(JSON.stringify(all(ctx.db, 'SELECT fields FROM buyer_data_disclosures WHERE order_id = ?', id))).not.toMatch(/email/);
    expect(v.buyer).not.toHaveProperty("marketing_consent"); // el consentimiento queda en CanCat
    expect(all(ctx.db, 'SELECT * FROM buyer_data_disclosures WHERE order_id = ?', id)).toHaveLength(1);
    // Otro comercio no puede ver el pedido.
    const other = get<any>(ctx.db, 'SELECT id FROM merchants WHERE id != ? LIMIT 1', a.merchant_id).id;
    expect(merchantOrderView(ctx, other, id)).toBeUndefined();
  });

  it('modo demo: termina en demo_completada, sin pago, sin consumir stock, sin factura y sin decir "compra confirmada"', async () => {
    const ctx = setup({ payments: new DemoPaymentGateway() });
    const { id } = await placeOrder(ctx);
    const a = pendingAttempt(ctx, id);
    await respondToOffer(ctx, a.id, a.merchant_id, 'aceptar');
    const stockBefore = all<any>(ctx.db, 'SELECT product_id, quantity FROM merchant_inventory WHERE merchant_id = ? ORDER BY product_id', a.merchant_id);
    const r = await payAndConfirm(ctx, id, true, buyer());
    expect(r.ok).toBe(true);
    const o = order(ctx, id);
    expect(o.status).toBe('demo_completada');
    expect(o.is_simulation).toBe(1);
    expect(o.confirmed_at).toBeNull();
    expect(o.demo_completed_at).not.toBeNull();
    expect(o.payment_status).toBe('simulacion_demo');
    expect(o.payment_reference).toBeNull();
    expect(o.invoice_status).toBe('no_corresponde');
    // No se consume stock: el inventario queda igual y la reserva se libera.
    expect(all<any>(ctx.db, 'SELECT product_id, quantity FROM merchant_inventory WHERE merchant_id = ? ORDER BY product_id', a.merchant_id)).toEqual(stockBefore);
    expect(all<any>(ctx.db, "SELECT * FROM stock_reservations WHERE order_id = ? AND status != 'liberada'", id)).toHaveLength(0);
    expect(all(ctx.db, 'SELECT * FROM invoices WHERE order_id = ?', id)).toHaveLength(0);
    for (const sh of all<any>(ctx.db, 'SELECT is_simulated FROM shipments WHERE order_id = ?', id)) expect(sh.is_simulated).toBe(1);
    const ops = all<any>(ctx.db, 'SELECT operation FROM payment_operations WHERE order_id = ?', id).map((x) => x.operation);
    expect(ops).toEqual(['simulacion_demo']);
    const mails = all<any>(ctx.db, 'SELECT kind, subject, body FROM emails WHERE order_id = ?', id);
    expect(mails.map((m) => m.kind)).toEqual(['demo_completada']);
    expect(mails[0].subject).toMatch(/no es una compra/);
    expect(mails[0].body).toMatch(/ESTO NO ES UNA COMPRA/);
    expect(mails[0].body).not.toMatch(/confirmada|capturado/i);
    const ev = get<any>(ctx.db, "SELECT data_json AS detail FROM order_events WHERE order_id = ? AND to_status = 'demo_completada'", id);
    expect(ev.detail).toMatch(/simulado/);
    const g: { capture(r: string, a: number): Promise<unknown> } = new DemoPaymentGateway();
    expect(await g.capture('x', 1)).toMatchObject({ result: 'unsupported' });
  });

  it('un pedido demo no admite factura y sus pasos siguientes quedan marcados como simulados', async () => {
    const ctx = setup({ payments: new DemoPaymentGateway() });
    const { id } = await placeOrder(ctx);
    const a = pendingAttempt(ctx, id);
    await respondToOffer(ctx, a.id, a.merchant_id, 'aceptar');
    await payAndConfirm(ctx, id, true, buyer());
    expect(() => merchantReportInvoice(ctx, a.merchant_id, id, 'B', '00001-00000001')).toThrow(/demostración/);
    const o = order(ctx, id);
    merchantUpdateFulfillment(ctx, a.merchant_id, id, o.delivery_method === 'envio' ? 'enviado' : 'listo_para_retiro');
    merchantUpdateFulfillment(ctx, a.merchant_id, id, 'entregado', undefined, undefined, order(ctx, id).delivery_code);
    const evs = all<any>(ctx.db, "SELECT data_json AS detail FROM order_events WHERE order_id = ? AND to_status IN ('enviado','listo_para_retiro','entregado')", id);
    expect(evs.length).toBe(2);
    for (const e of evs) expect(e.detail).toMatch(/simulado/);
  });

  it('las transiciones impiden confirmar sin pago capturado o completar una demo fuera del modo demo', async () => {
    const ctx = setup({ payments: new PendingPaymentGateway() });
    const { id } = await placeOrder(ctx);
    const a = pendingAttempt(ctx, id);
    await respondToOffer(ctx, a.id, a.merchant_id, 'aceptar');
    expect(() => transition(ctx, id, 'confirmado', 'test')).toThrow();
    expect(() => transition(ctx, id, 'demo_completada', 'test')).toThrow();
    run(ctx.db, "UPDATE orders SET payment_status = 'simulacion_demo' WHERE id = ?", id);
    expect(() => transition(ctx, id, 'confirmado', 'test')).toThrow();
    (ctx as any).demoMode = false;
    expect(() => transition(ctx, id, 'demo_completada', 'test')).toThrow();
    expect(order(ctx, id).status).toBe('aceptado_por_comercio');
  });

  it('el modo demo de pagos solo se habilita con DEMO_MODE', () => {
    expect(() => paymentGatewayFromEnv('demo', false)).toThrow();
    expect(paymentGatewayFromEnv(undefined, true).mode).toBe('pending');
  });
});

describe('datos personales y aviso de alternativa', () => {
  it('los datos del comprador se piden recién con un comercio que aceptó', async () => {
    const ctx = setup();
    const { id } = await placeOrder(ctx);
    expect(() => saveBuyerDetails(ctx, id, buyer())).toThrow(/recién cuando un comercio acepta/);
    expect(get(ctx.db, 'SELECT COUNT(*) n FROM order_buyers WHERE order_id = ?', id).n).toBe(0);
    const a = pendingAttempt(ctx, id);
    await respondToOffer(ctx, a.id, a.merchant_id, 'aceptar');
    await expect(payAndConfirm(ctx, id, true)).rejects.toThrow(/Faltan tus datos/);
    expect(order(ctx, id).status).toBe('aceptado_por_comercio');
    const r = await payAndConfirm(ctx, id, true, buyer());
    expect(r.ok).toBe(true);
  });

  it('con retiro no se guarda domicilio', async () => {
    const ctx = setup();
    const { id } = await placeOrder(ctx, undefined, buyer({ deliveryMethod: 'retiro' }));
    const a = pendingAttempt(ctx, id);
    await respondToOffer(ctx, a.id, a.merchant_id, 'aceptar');
    await payAndConfirm(ctx, id, true, buyer({ streetAddress: 'No debería guardarse 1' }));
    expect(get<any>(ctx.db, 'SELECT street_address FROM order_buyers WHERE order_id = ?', id).street_address).toBeNull();
  });

  it('aviso de alternativa: opcional, único, nunca simulado sin correo verificado y no visible para comercios', async () => {
    const noMail = setup();
    const { id: id1 } = await placeOrder(noMail, undefined, buyer({ postalCode: '9410' }));
    expect(requestAlternativeNotice(noMail, id1, 'a@ejemplo.invalid').ok).toBe(false);
    expect((await notifyAlternative(noMail, id1)).ok).toBe(false);
    expect(all(noMail.db, 'SELECT * FROM emails')).toHaveLength(0);

    const sent: string[] = [];
    const ctx = setup();
    (ctx as any).mailer = { name: 'proveedor_verificado_test', verified: true, send: async (m: any) => { sent.push(m.to); return 'enviado'; } };
    const { id } = await placeOrder(ctx, undefined, buyer({ postalCode: '9410' }));
    expect(order(ctx, id).cancel_reason).toBe('sin_comercio_disponible');
    expect(requestAlternativeNotice(ctx, id, 'no-es-correo').ok).toBe(false);
    expect(requestAlternativeNotice(ctx, id, 'Ana@Ejemplo.invalid').ok).toBe(true);
    expect((await notifyAlternative(ctx, id)).ok).toBe(true);
    expect((await notifyAlternative(ctx, id)).ok).toBe(false);
    expect(sent).toEqual(['ana@ejemplo.invalid']);
    // Ningún comercio puede ver este correo: no está en sus vistas.
    for (const m of all<any>(ctx.db, 'SELECT id FROM merchants')) {
      expect(JSON.stringify(pendingOffersForMerchant(ctx, m.id))).not.toMatch(/ana@ejemplo/);
      expect(JSON.stringify(merchantOrderView(ctx, m.id, id) ?? {})).not.toMatch(/ana@ejemplo/);
    }
  });
});
