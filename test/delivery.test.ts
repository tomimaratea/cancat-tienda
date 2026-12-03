import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { setup, placeOrder, pendingAttempt, order, buyer, run, get } from './helpers.js';
import { respondToOffer, processTimeouts } from '../src/services/assignment.js';
import { merchantUpdateFulfillment, payAndConfirm } from '../src/services/orders.js';
import { confirmReceipt, MAX_FAILURES, registerVerifiedDelivery, reportDeliveryProblem } from '../src/services/delivery.js';
import { createApp } from '../src/web/app.js';
import { collectMetrics, getActiveConfig } from '../src/services/scores.js';

async function confirmed(ctx: any, b = buyer({ deliveryMethod: 'retiro', streetAddress: '' })) {
  const { id } = await placeOrder(ctx, [['p-silica-lavanda-38', 1]], b);
  const a = pendingAttempt(ctx, id);
  await respondToOffer(ctx, a.id, a.merchant_id, 'aceptar');
  await payAndConfirm(ctx, id, true, b);
  return { id, m: a.merchant_id as string };
}

describe('verificación de la entrega', () => {
  it('el comercio solo marca entregado con el código del comprador', async () => {
    const ctx = setup();
    const { id, m } = await confirmed(ctx);
    const code = order(ctx, id).delivery_code;
    expect(code).toMatch(/^\d{4}$/);
    merchantUpdateFulfillment(ctx, m, id, 'listo_para_retiro');
    expect(() => merchantUpdateFulfillment(ctx, m, id, 'entregado')).toThrow(/código de entrega/);
    const wrong = code === '0000' ? '1111' : '0000';
    expect(() => merchantUpdateFulfillment(ctx, m, id, 'entregado', undefined, undefined, wrong)).toThrow(/Te quedan 4/);
    expect(order(ctx, id).delivery_code_failures).toBe(1);
    expect(order(ctx, id).status).toBe('listo_para_retiro');
    merchantUpdateFulfillment(ctx, m, id, 'entregado', undefined, undefined, code);
    const o = order(ctx, id);
    expect(o.status).toBe('entregado');
    expect(o.delivery_verified_by).toBe('codigo_comprador');
  });

  it('tras varios intentos fallidos se bloquea y solo CanCat registra la entrega con evidencia', async () => {
    const ctx = setup();
    const { id, m } = await confirmed(ctx);
    const wrong = order(ctx, id).delivery_code === '0000' ? '1111' : '0000';
    merchantUpdateFulfillment(ctx, m, id, 'listo_para_retiro');
    for (let i = 0; i < MAX_FAILURES; i++) expect(() => merchantUpdateFulfillment(ctx, m, id, 'entregado', undefined, undefined, wrong)).toThrow();
    expect(() => merchantUpdateFulfillment(ctx, m, id, 'entregado', undefined, undefined, order(ctx, id).delivery_code)).toThrow(/Contactá a CanCat/);
    expect(() => registerVerifiedDelivery(ctx, id, '', 'admin')).toThrow(/evidencia/);
    registerVerifiedDelivery(ctx, id, 'Llamada al comprador, confirmó el retiro', 'admin');
    expect(order(ctx, id).delivery_verified_by).toBe('cancat');
  });

  it('en envíos por operador la entrega la informa el seguimiento', async () => {
    const ctx = setup();
    run(ctx.db, "UPDATE merchants SET status = 'suspendido' WHERE delivery_mode = 'propia'");
    const { id, m } = await confirmed(ctx, buyer());
    expect(get<any>(ctx.db, 'SELECT 1 x FROM shipments WHERE order_id = ?', id)).toBeTruthy();
    merchantUpdateFulfillment(ctx, m, id, 'enviado');
    ctx.clock.advanceMinutes(600);
    await processTimeouts(ctx);
    expect(order(ctx, id).status).toBe('entregado');
    expect(order(ctx, id).delivery_verified_by).toBe('operador_simulado');
  });

  it('el comprador confirma la recepción o informa un problema, que no penaliza hasta que CanCat lo atribuya', async () => {
    const ctx = setup();
    const { id, m } = await confirmed(ctx);
    merchantUpdateFulfillment(ctx, m, id, 'listo_para_retiro');
    expect(() => confirmReceipt(ctx, id)).toThrow(/entregado/);
    const before = collectMetrics(ctx, m, getActiveConfig(ctx).cfg);
    const t = await reportDeliveryProblem(ctx, id, 'Fui al local y estaba cerrado');
    expect(t).toMatch(/^ATN-/);
    const issue = get<any>(ctx.db, "SELECT * FROM order_issues WHERE order_id = ? AND kind = 'falta_entrega'", id);
    expect(issue.responsible).toBe('a_determinar');
    expect(collectMetrics(ctx, m, getActiveConfig(ctx).cfg).attributableIncidents).toBe(before.attributableIncidents);
    await expect(reportDeliveryProblem(ctx, id, 'otra vez')).rejects.toThrow(/Ya nos informaste/);

    const b = await confirmed(ctx);
    merchantUpdateFulfillment(ctx, b.m, b.id, 'listo_para_retiro');
    merchantUpdateFulfillment(ctx, b.m, b.id, 'entregado', undefined, undefined, order(ctx, b.id).delivery_code);
    confirmReceipt(ctx, b.id);
    expect(order(ctx, b.id).buyer_confirmed_at).toBeTruthy();
  });

  it('HTTP: el comprador ve su código y los botones; el comercio ve el campo de código', async () => {
    const ctx = setup();
    const { id, m } = await confirmed(ctx);
    const o = order(ctx, id);
    const app = createApp(ctx, { openAdmin: true });
    const page = await request(app).get(`/pedido/${o.public_code}?t=${o.access_token}`);
    expect(page.text).toContain('Tu código de entrega');
    expect(page.text).toContain(o.delivery_code);
    merchantUpdateFulfillment(ctx, m, id, 'listo_para_retiro');
    merchantUpdateFulfillment(ctx, m, id, 'entregado', undefined, undefined, o.delivery_code);
    const after = await request(app).get(`/pedido/${o.public_code}?t=${o.access_token}`);
    expect(after.text).toContain('Recibí mi pedido');
    expect(after.text).toContain('Verificada con el código del comprador');
    const ok = await request(app).post(`/pedido/${o.public_code}/recibido`).type('form').send({ t: o.access_token });
    expect(ok.status).toBe(303);
    expect(order(ctx, id).buyer_confirmed_at).toBeTruthy();
    const adm = await request(app).get(`/admin/pedidos/${id}`);
    expect(adm.text).toContain('confirmó la recepción');
  });
});
