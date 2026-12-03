import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { setup, pendingAttempt, order, get, run, buyer } from './helpers.js';
import { respondToOffer } from '../src/services/assignment.js';
import { createOrderFromCart, ensureCart, merchantUpdateFulfillment, payAndConfirm, setCartItem } from '../src/services/orders.js';
import {
  firstPurchasesForReview, listCommissions, monthlySettlement, originDashboard, recordPayout, ReferralError, referrerSummary, registerReturn, setDefaultPct,
} from '../src/services/referrals.js';
import { createApp } from '../src/web/app.js';
import { DemoPaymentGateway } from '../src/integrations/payments.js';

async function buy(ctx: any, opts: { code?: string; email?: string; qty?: number; coupon?: string } = {}) {
  const cart = ensureCart(ctx);
  setCartItem(ctx, cart, 'p-silica-lavanda-38', opts.qty ?? 2, true);
  const o = await createOrderFromCart(ctx, cart, { postalCode: '1623', deliveryMethod: 'envio', couponCode: opts.coupon ?? '', originCode: opts.code ?? '' });
  const a = pendingAttempt(ctx, o.id);
  await respondToOffer(ctx, a.id, a.merchant_id, 'aceptar');
  const r = await payAndConfirm(ctx, o.id, true, buyer({ email: opts.email ?? 'compradora@ejemplo.invalid' }));
  expect(r.ok).toBe(true);
  return { id: o.id, merchant: a.merchant_id };
}
function deliver(ctx: any, id: string, merchant: string) {
  merchantUpdateFulfillment(ctx, merchant, id, 'enviado');
  merchantUpdateFulfillment(ctx, merchant, id, 'entregado', undefined, undefined, order(ctx, id).delivery_code);
  expect(order(ctx, id).delivered_at).toBeTruthy();
}
const days = (ctx: any, n: number) => ctx.clock.advanceMinutes(n * 24 * 60);

describe('origen y comisiones de referentes', () => {
  it('el enlace /r/CODIGO atribuye el pedido sin cambiar el precio; el código escrito tiene prioridad', async () => {
    const ctx = setup();
    const app = createApp(ctx, { adminToken: 'x' });
    const r = await request(app).get('/r/paseo-demo1');
    expect(r.status).toBe(303);
    const origen = ([] as string[]).concat(r.headers['set-cookie']).find((c) => c.startsWith('origen='))!.split(';')[0];
    expect(origen).toBe('origen=PASEO-DEMO1');
    const add = await request(app).post('/carrito/agregar').type('form').send({ productId: 'p-silica-lavanda-38', quantity: 1 });
    const cart = ([] as string[]).concat(add.headers['set-cookie']).find((c) => c.startsWith('cart='))!.split(';')[0];
    const form = await request(app).get('/checkout').set('Cookie', `${cart}; ${origen}`);
    expect(form.text).toMatch(/name="originCode" value="PASEO-DEMO1"/);
    expect(form.text).toMatch(/No cambia el precio/);
    await request(app).post('/checkout').set('Cookie', `${cart}; ${origen}`).type('form').send({ deliveryMethod: 'envio', postalCode: '1623' });
    const o = get<any>(ctx.db, 'SELECT * FROM orders ORDER BY created_at DESC LIMIT 1');
    expect(o.origin_code).toBe('PASEO-DEMO1');
    expect(o.discount_cents).toBe(0); // no es un descuento
    expect(o.coupon_code).toBeNull();

    // El código escrito en el checkout gana (un solo referente por pedido).
    const add2 = await request(app).post('/carrito/agregar').type('form').send({ productId: 'p-silica-lavanda-38', quantity: 1 });
    const cart2 = ([] as string[]).concat(add2.headers['set-cookie']).find((c) => c.startsWith('cart='))!.split(';')[0];
    await request(app).post('/checkout').set('Cookie', `${cart2}; ${origen}`).type('form').send({ deliveryMethod: 'envio', postalCode: '1623', originCode: 'adiestra-demo1' });
    expect(get<any>(ctx.db, 'SELECT origin_code FROM orders ORDER BY rowid DESC LIMIT 1').origin_code).toBe('ADIESTRA-DEMO1');
    // Un código inexistente no se acepta en silencio.
    const add3 = await request(app).post('/carrito/agregar').type('form').send({ productId: 'p-silica-lavanda-38', quantity: 1 });
    const cart3 = ([] as string[]).concat(add3.headers['set-cookie']).find((c) => c.startsWith('cart='))!.split(';')[0];
    const bad = await request(app).post('/checkout').set('Cookie', cart3).type('form').send({ deliveryMethod: 'envio', postalCode: '1623', originCode: 'NO-EXISTE' });
    expect(bad.status).toBe(400);
    expect(bad.text).toMatch(/no existe/);
  });

  it('guarda el % vigente al comprar y calcula la base sin descuento, IVA, envío ni devoluciones', async () => {
    const ctx = setup();
    setDefaultPct(ctx, 10, 'test');
    const { id, merchant } = await buy(ctx, { code: 'PASEO-DEMO1', coupon: 'ELCANTON' });
    setDefaultPct(ctx, 3, 'test'); // cambio posterior: no afecta este pedido
    const o = order(ctx, id);
    expect(o.commission_pct).toBe(10);
    let c = listCommissions(ctx).find((x) => x.orderId === id)!;
    expect(c.status).toBe('pendiente');
    expect(c.why).toMatch(/no se entregó/);
    const net = o.subtotal_cents - o.discount_cents;
    expect(o.discount_cents).toBeGreaterThan(0);
    expect(c.baseCents).toBe(Math.round(net / 1.21));
    expect(c.amountCents).toBe(Math.round((Math.round(net / 1.21) * 10) / 100));
    expect(c.baseCents).toBeLessThan(o.total_cents - o.shipping_cents); // sin envío ni IVA

    deliver(ctx, id, merchant);
    c = listCommissions(ctx).find((x) => x.orderId === id)!;
    expect(c.status).toBe('pendiente'); // espera el plazo de devolución
    days(ctx, 11);
    c = listCommissions(ctx).find((x) => x.orderId === id)!;
    expect(c.status).toBe('liquidable');

    // Devolución parcial: ajusta la base.
    const before = c.baseCents;
    registerReturn(ctx, id, [{ productId: 'p-silica-lavanda-38', quantity: 1 }], 'bolsa rota, foto en el caso', 'test');
    c = listCommissions(ctx).find((x) => x.orderId === id)!;
    expect(c.baseCents).toBe(Math.round(before / 2));
    expect(c.status).toBe('liquidable');
    // Total: anula.
    registerReturn(ctx, id, [{ productId: 'p-silica-lavanda-38', quantity: 1 }], 'devolvió la otra', 'test');
    c = listCommissions(ctx).find((x) => x.orderId === id)!;
    expect(c.status).toBe('anulada');
    expect(c.amountCents).toBe(0);
    expect(() => registerReturn(ctx, id, [{ productId: 'p-silica-lavanda-38', quantity: 1 }], 'otra más', 'test')).toThrow(ReferralError);
  });

  it('la recompra por el mismo enlace vuelve a contar; liquidación mensual manual y sin doble pago', async () => {
    const ctx = setup();
    const a = await buy(ctx, { code: 'PASEO-DEMO2' });
    const b = await buy(ctx, { code: 'PASEO-DEMO2' }); // recompra
    const c = await buy(ctx, { code: '' }); // compra directa: sin referente
    for (const x of [a, b, c]) deliver(ctx, x.id, x.merchant);
    expect(listCommissions(ctx, { code: 'PASEO-DEMO2' })).toHaveLength(2);
    expect(listCommissions(ctx).some((x) => x.orderId === c.id)).toBe(false);
    days(ctx, 11);
    const month = ctx.clock.now().toISOString().slice(0, 7);
    const row = monthlySettlement(ctx, month).find((r) => r.code === 'PASEO-DEMO2')!;
    expect(row.orders).toHaveLength(2);
    expect(() => recordPayout(ctx, 'PASEO-DEMO2', month, '', 'admin')).toThrow(/referencia/);
    recordPayout(ctx, 'PASEO-DEMO2', month, 'TRF-0001 (prueba)', 'admin');
    expect(listCommissions(ctx, { code: 'PASEO-DEMO2' }).every((x) => x.status === 'pagada')).toBe(true);
    expect(() => recordPayout(ctx, 'PASEO-DEMO2', month, 'TRF-0002', 'admin')).toThrow(/No hay comisiones liquidables/);
    const s = referrerSummary(ctx).find((r) => r.code === 'PASEO-DEMO2')!;
    expect(s.ordersStarted).toBe(2);
    expect(s.paidCents).toBeGreaterThan(0);
    expect(s.liquidableCents).toBe(0);
    // Ninguna transferencia: solo el registro manual.
    expect(get<any>(ctx.db, 'SELECT COUNT(*) n FROM commission_payouts').n).toBe(1);
  });

  it('peluquería y barrio miden el origen pero no cobran comisión', async () => {
    const ctx = setup();
    const x = await buy(ctx, { code: 'PELU-DEMO1' });
    expect(order(ctx, x.id).origin_code).toBe('PELU-DEMO1');
    expect(order(ctx, x.id).commission_pct).toBeNull();
    expect(listCommissions(ctx)).toHaveLength(0);
    const dash = originDashboard(ctx, 'origen');
    expect(dash.find((d) => d.key === 'PELU-DEMO1')!.confirmed).toBe(1);
  });

  it('referido cuya compra se devuelve: sale de la lista de primeras compras y la comisión se anula', async () => {
    const ctx = setup();
    const keep = await buy(ctx, { code: 'PASEO-DEMO1', email: 'nueva@ejemplo.invalid' });
    const back = await buy(ctx, { code: 'PASEO-DEMO1', email: 'otra@ejemplo.invalid' });
    const second = await buy(ctx, { code: 'PASEO-DEMO1', email: 'nueva@ejemplo.invalid' }); // no es primera compra
    for (const x of [keep, back, second]) deliver(ctx, x.id, x.merchant);
    registerReturn(ctx, back.id, [{ productId: 'p-silica-lavanda-38', quantity: 2 }], 'devolución total', 'test');
    const first = firstPurchasesForReview(ctx).map((f) => f.id);
    expect(first).toEqual([keep.id]);
    expect(JSON.stringify(firstPurchasesForReview(ctx))).not.toMatch(/@ejemplo/); // sin correos en la lista
    days(ctx, 11);
    expect(listCommissions(ctx).find((c) => c.orderId === back.id)!.status).toBe('anulada');
    const dash = originDashboard(ctx, 'origen').find((d) => d.key === 'PASEO-DEMO1')!;
    expect(dash).toMatchObject({ started: 3, confirmed: 3, delivered: 3, returned: 1 });
    expect(dash.onTime).toBe(3);
    expect(dash.medianConfirmMinutes).not.toBeNull();
  });

  it('pedidos simulados de la demo quedan rotulados y no se pueden registrar como pagados', async () => {
    const ctx = setup({ payments: new DemoPaymentGateway() });
    const x = await buy(ctx, { code: 'PASEO-DEMO1' });
    expect(order(ctx, x.id).is_simulation).toBe(1);
    run(ctx.db, 'UPDATE orders SET delivered_at = ? WHERE id = ?', ctx.clock.now().toISOString(), x.id);
    days(ctx, 11);
    const c = listCommissions(ctx).find((y) => y.orderId === x.id)!;
    expect(c.isSimulation).toBe(true);
    expect(() => recordPayout(ctx, 'PASEO-DEMO1', ctx.clock.now().toISOString().slice(0, 7), 'TRF', 'admin')).toThrow(/simulados/);
  });

  it('el panel muestra origen, referentes, liquidación y devoluciones', async () => {
    const ctx = setup();
    const app = createApp(ctx, { adminToken: 'tok' });
    const login = await request(app).post('/admin/entrar').type('form').send({ token: 'tok' });
    const admin = ([] as string[]).concat(login.headers['set-cookie']).map((c) => c.split(';')[0]).join('; ');
    const x = await buy(ctx, { code: 'PASEO-DEMO1' });
    deliver(ctx, x.id, x.merchant);
    const o = await request(app).get('/admin/origenes').set('Cookie', admin);
    expect(o.text).toMatch(/PASEO-DEMO1/);
    expect(o.text).toMatch(/No se paga ninguna recompensa automáticamente/);
    for (const por of ['comercio', 'producto']) expect((await request(app).get(`/admin/origenes?por=${por}`).set('Cookie', admin)).status).toBe(200);
    const ref = await request(app).get('/admin/referentes').set('Cookie', admin);
    expect(ref.text).toMatch(/La comisión la paga CanCat/);
    expect(ref.text).toMatch(/\/r\/PASEO-DEMO1/);
    const one = await request(app).get('/admin/referentes/PASEO-DEMO1').set('Cookie', admin);
    expect(one.text).toMatch(/Pendiente/);
    await request(app).post('/admin/referentes/PASEO-DEMO1/porcentaje').set('Cookie', admin).type('form').send({ pct: '7.5' });
    expect(get<any>(ctx.db, "SELECT commission_pct FROM origin_codes WHERE code = 'PASEO-DEMO1'").commission_pct).toBe(7.5);
    expect(order(ctx, x.id).commission_pct).toBe(5); // el pedido conserva el de la compra
    const liq = await request(app).get('/admin/referentes/liquidacion').set('Cookie', admin);
    expect(liq.text).toMatch(/Para revisión manual/);
    const det = await request(app).get(`/admin/pedidos/${x.id}`).set('Cookie', admin);
    expect(det.text).toMatch(/Registrar devolución/);
    await request(app).post(`/admin/pedidos/${x.id}/devolucion`).set('Cookie', admin).type('form').send({ 'q_p-silica-lavanda-38': '1', nota: 'una bolsa rota', by: 'Revisora Demo' });
    expect(get<any>(ctx.db, 'SELECT COUNT(*) n FROM order_returns WHERE order_id = ?', x.id).n).toBe(1);
    const nw = await request(app).post('/admin/referentes/nuevo').set('Cookie', admin).type('form').send({ code: 'ELCANTON', kind: 'paseador', holder: 'x' });
    expect(nw.headers.location).toMatch(/cup%C3%B3n|cupón/);
  });
});
