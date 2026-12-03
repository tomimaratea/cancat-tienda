import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { setup, placeOrder, pendingAttempt, order, get, run, buyer } from './helpers.js';
import { all } from '../src/db/index.js';
import { respondToOffer, processTimeouts, assignmentWindow, offerNext, pickupAlternativeAvailable } from '../src/services/assignment.js';
import {
  conditionsKey, escalatePaidCancellation, merchantUpdateFulfillment, payAndConfirm, CONDITIONS_CHANGED_MESSAGE, retryAsPickup,
} from '../src/services/orders.js';
import { registerIssue } from '../src/services/issues.js';
import { collectMetrics, getActiveConfig } from '../src/services/scores.js';
import { createApp } from '../src/web/app.js';

const activeReservations = (ctx: any, orderId: string) =>
  get<any>(ctx.db, "SELECT COUNT(*) n FROM stock_reservations WHERE order_id = ? AND status = 'activa'", orderId).n;

describe('piloto: asignación con plazo total', () => {
  it('los reintentos respetan el plazo total de 5 minutos, no 5 por intento', async () => {
    const ctx = setup();
    const { id } = await placeOrder(ctx);
    const cfg = getActiveConfig(ctx).cfg;
    expect(cfg.assignmentTotalMinutes).toBe(5);
    const win = assignmentWindow(ctx, id, cfg);
    const ends = win.endsAt.getTime();

    // Cada oferta vence a los 2 min, pero ninguna puede pasar del final del plazo total.
    for (let i = 0; i < 5 && order(ctx, id).status === 'buscando_comercio'; i++) {
      const a = pendingAttempt(ctx, id);
      if (!a) break;
      expect(Date.parse(a.deadline_at)).toBeLessThanOrEqual(ends);
      ctx.clock.advanceMinutes(2.1);
      await processTimeouts(ctx);
    }
    const o = order(ctx, id);
    expect(o.status).toBe('cancelado');
    expect(o.cancel_reason).toBe('plazo_confirmacion_vencido');
    expect(o.payment_status).toBe('no_iniciado'); // no se cobra
    expect(ctx.clock.now().getTime() - win.start).toBeLessThan(7 * 60_000);
    const atts = all<any>(ctx.db, 'SELECT deadline_at FROM assignment_attempts WHERE order_id = ?', id);
    expect(atts.length).toBeGreaterThanOrEqual(2);
    expect(atts.every((a) => Date.parse(a.deadline_at) <= ends)).toBe(true);
    // Sin tiempo restante no se abre una oferta nueva.
    expect(await offerNext(ctx, id)).toEqual({ kind: 'noop' });
  });

  it('vencido el plazo, la página ofrece retiro solo si hay un local que puede, y nunca dice "preparando"', async () => {
    const ctx = setup();
    const app = createApp(ctx, { adminToken: 'x' });
    const { id, publicCode, token } = await placeOrder(ctx);
    ctx.clock.advanceMinutes(2.1); await processTimeouts(ctx);
    ctx.clock.advanceMinutes(2.1); await processTimeouts(ctx);
    ctx.clock.advanceMinutes(2.1); await processTimeouts(ctx);
    expect(order(ctx, id).cancel_reason).toBe('plazo_confirmacion_vencido');

    const withPickup = pickupAlternativeAvailable(ctx, id);
    const page = await request(app).get(`/pedido/${publicCode}?t=${token}`);
    expect(page.text).toMatch(/No pudimos confirmar un comercio para el envío dentro del plazo/);
    expect(page.text).toMatch(/No se realizó ningún cargo/);
    expect(page.text).not.toMatch(/preparando/i);
    expect(page.text).not.toMatch(/entrega programada/i); // no existe: no se ofrece
    expect(page.text.includes('Intentar con retiro en local')).toBe(withPickup);
    expect(withPickup).toBe(true); // en la semilla hay locales con retiro en la zona

    // Sin locales con retiro, la opción desaparece.
    run(ctx.db, 'UPDATE merchants SET offers_pickup = 0');
    expect(pickupAlternativeAvailable(ctx, id)).toBe(false);
    const page2 = await request(app).get(`/pedido/${publicCode}?t=${token}`);
    expect(page2.text).not.toMatch(/Intentar con retiro en local/);
    run(ctx.db, 'UPDATE merchants SET offers_pickup = 1');

    const again = await retryAsPickup(ctx, id);
    const n = order(ctx, again.id);
    expect(n.delivery_method).toBe('retiro');
    expect(n.status).toBe('buscando_comercio');
    expect(all(ctx.db, 'SELECT * FROM order_items WHERE order_id = ?', again.id)).toHaveLength(1);
  });
});

describe('piloto: stock', () => {
  it('inventario vencido (más de 24 h) no se acepta y la reserva vencida se libera', async () => {
    const ctx = setup();
    const { id } = await placeOrder(ctx);
    const a = pendingAttempt(ctx, id);
    // El inventario de ese comercio quedó sin actualizar hace más de 24 h.
    run(ctx.db, 'UPDATE merchant_inventory SET updated_at = ? WHERE merchant_id = ?', new Date(ctx.clock.now().getTime() - 25 * 3600_000).toISOString(), a.merchant_id);
    expect(await respondToOffer(ctx, a.id, a.merchant_id, 'aceptar')).toBe('sin_stock');
    expect(activeReservations(ctx, id)).toBe(0);

    // Otro comercio acepta: se reserva; si el comprador no paga, al vencer se libera.
    const b = pendingAttempt(ctx, id);
    expect(b.merchant_id).not.toBe(a.merchant_id);
    expect(await respondToOffer(ctx, b.id, b.merchant_id, 'aceptar')).toBe('aceptado');
    expect(activeReservations(ctx, id)).toBeGreaterThan(0);
    const exp = Date.parse(order(ctx, id).reservation_expires_at);
    ctx.clock.t = exp + 60_000;
    await processTimeouts(ctx);
    expect(order(ctx, id).status).toBe('cancelado');
    expect(order(ctx, id).cancel_reason_code).toBe('reserva_vencida_sin_pago');
    expect(activeReservations(ctx, id)).toBe(0);
  });
});

describe('piloto: cambio de vendedor o condiciones antes de cobrar', () => {
  it('si cambian las condiciones después de mostrarlas, no cobra y pide confirmar de nuevo', async () => {
    const ctx = setup();
    const { id } = await placeOrder(ctx);
    const a = pendingAttempt(ctx, id);
    await respondToOffer(ctx, a.id, a.merchant_id, 'aceptar');
    const seen = conditionsKey(order(ctx, id));
    run(ctx.db, "UPDATE orders SET delivery_estimate = 'Llega en 5 a 7 días hábiles.' WHERE id = ?", id);
    await expect(payAndConfirm(ctx, id, true, buyer(), seen)).rejects.toThrow(CONDITIONS_CHANGED_MESSAGE);
    expect(order(ctx, id).payment_status).toBe('no_iniciado');
    expect(get<any>(ctx.db, "SELECT COUNT(*) n FROM order_events WHERE order_id = ? AND type = 'condiciones_cambiaron_antes_de_cobrar'", id).n).toBe(1);
    // Con las condiciones vigentes, sí.
    const ok = await payAndConfirm(ctx, id, true, buyer(), conditionsKey(order(ctx, id)));
    expect(ok.ok).toBe(true);
  });

  it('el vendedor cancela antes del cobro: se busca otro, el comprador ve al nuevo y confirma otra vez', async () => {
    const ctx = setup();
    const app = createApp(ctx, { adminToken: 'x' });
    const { id, publicCode, token } = await placeOrder(ctx);
    const a = pendingAttempt(ctx, id);
    await respondToOffer(ctx, a.id, a.merchant_id, 'aceptar');
    const review = await request(app).get(`/pedido/${publicCode}?t=${token}`);
    const seen = /name="cond" value="([^"]+)"/.exec(review.text)![1];
    const firstName = get<any>(ctx.db, 'SELECT trade_name FROM merchants WHERE id = ?', a.merchant_id).trade_name;
    expect(review.text).toContain(`Vende y factura: ${firstName}`);

    const r = merchantUpdateFulfillment(ctx, a.merchant_id, id, 'cancelar', 'se rompió la heladera', 'local_cerrado_imprevisto');
    expect(r).toEqual({ reassign: true, escalate: false });
    await offerNext(ctx, id);
    expect(order(ctx, id).status).toBe('buscando_comercio');
    expect(activeReservations(ctx, id)).toBe(0);
    const b = pendingAttempt(ctx, id);
    expect(b.merchant_id).not.toBe(a.merchant_id);
    await respondToOffer(ctx, b.id, b.merchant_id, 'aceptar');

    // El comprador vuelve con el formulario viejo: no se cobra.
    const pay = await request(app).post(`/pedido/${publicCode}/pagar`).type('form').send({
      t: token, cond: seen, termsAccepted: '1', fullName: 'Ana Prueba', email: 'ana@ejemplo.invalid', phone: '1155550000', streetAddress: 'Calle Falsa 123', privacyAcknowledged: '1',
    });
    expect(pay.status).toBe(400);
    expect(pay.text).toMatch(/Cambió el vendedor o alguna condición/);
    const secondName = get<any>(ctx.db, 'SELECT trade_name FROM merchants WHERE id = ?', b.merchant_id).trade_name;
    expect(pay.text).toContain(`Vende y factura: ${secondName}`);
    expect(order(ctx, id).payment_status).toBe('no_iniciado');
    // La cancelación cuenta una sola vez para el primer comercio.
    expect(get<any>(ctx.db, "SELECT COUNT(*) n FROM order_issues WHERE order_id = ? AND merchant_id = ?", id, a.merchant_id).n).toBe(1);
  });

  it('si ya se cobró, no se reasigna en silencio: se deriva a atención', async () => {
    const ctx = setup();
    const { id } = await placeOrder(ctx);
    const a = pendingAttempt(ctx, id);
    await respondToOffer(ctx, a.id, a.merchant_id, 'aceptar');
    await payAndConfirm(ctx, id, true, buyer());
    expect(order(ctx, id).payment_status).toBe('capturado');
    const r = merchantUpdateFulfillment(ctx, a.merchant_id, id, 'cancelar', 'sin stock real', 'sin_stock');
    expect(r).toEqual({ reassign: false, escalate: true });
    const o = order(ctx, id);
    expect(o.status).toBe('cancelado');
    expect(o.assigned_merchant_id).toBe(a.merchant_id); // no se cambió de vendedor
    expect(o.payment_status).toBe('devolucion_pendiente');
    await escalatePaidCancellation(ctx, id);
    await escalatePaidCancellation(ctx, id); // idempotente
    expect(get<any>(ctx.db, "SELECT COUNT(*) n FROM order_events WHERE order_id = ? AND type = 'derivado_a_soporte'", id).n).toBe(1);
    expect(get<any>(ctx.db, "SELECT COUNT(*) n FROM assignment_attempts WHERE order_id = ?", id).n).toBe(1);
  });
});

describe('piloto: puntaje', () => {
  it('un reclamo duplicado del mismo pedido no castiga dos veces', async () => {
    const ctx = setup();
    const { id } = await placeOrder(ctx);
    const a = pendingAttempt(ctx, id);
    await respondToOffer(ctx, a.id, a.merchant_id, 'aceptar');
    await payAndConfirm(ctx, id, true, buyer());
    const cfg = getActiveConfig(ctx).cfg;
    const before = collectMetrics(ctx, a.merchant_id, cfg);
    registerIssue(ctx, { orderId: id, kind: 'reclamo', reasonCode: 'reclamo_procedente', by: 'cancat' });
    const once = collectMetrics(ctx, a.merchant_id, cfg);
    registerIssue(ctx, { orderId: id, kind: 'reclamo', reasonCode: 'reclamo_procedente', by: 'cancat' });
    registerIssue(ctx, { orderId: id, kind: 'faltante', reasonCode: 'faltante_en_entrega', by: 'cancat' });
    registerIssue(ctx, { orderId: id, kind: 'faltante', reasonCode: 'faltante_en_entrega', by: 'cancat' });
    const twice = collectMetrics(ctx, a.merchant_id, cfg);
    expect(once.attributableIncidents - before.attributableIncidents).toBe(1);
    expect(twice.attributableIncidents).toBe(once.attributableIncidents); // mismo pedido: una vez
    expect(twice.stockFailures - once.stockFailures).toBe(1); // faltante: una vez por pedido y motivo
    expect(twice.dueOrders).toBe(once.dueOrders); // el universo no se infla
    // Un caso "a determinar" no cuenta hasta revisarlo.
    registerIssue(ctx, { orderId: id, kind: 'reclamo', reasonCode: 'otro', detail: 'sin evidencia todavía', by: 'cancat' });
    expect(collectMetrics(ctx, a.merchant_id, cfg).attributableIncidents).toBe(once.attributableIncidents);
  });
});

describe('piloto: envío con peso y medidas', () => {
  it('sin peso y medidas no se inventa el envío por operador; las piedras arrancan con retiro', async () => {
    const ctx = setup();
    const app = createApp(ctx, { adminToken: 'x' });
    // Con datos (simulados y rotulados) el operador cotiza por peso facturable.
    const p = get<any>(ctx.db, "SELECT * FROM products WHERE id = 'p-silica-lavanda-38'");
    expect(p.package_source).toBe('simulado');
    const prod = await request(app).get('/producto/p-silica-lavanda-38');
    expect(prod.text).toMatch(/Peso y medidas<\/dt><dd>1,8 kg · 30 × 20 × 12 cm <span class="badge sim">simulado/);

    // Piedras: el checkout arranca con retiro seleccionado.
    const add = await request(app).post('/carrito/agregar').type('form').send({ productId: 'p-silica-lavanda-38', quantity: 1 });
    const cart = ([] as string[]).concat(add.headers['set-cookie']).find((c) => c.startsWith('cart='))!.split(';')[0];
    const co = await request(app).get('/checkout').set('Cookie', cart);
    expect(co.text).toMatch(/value="retiro" checked/);
    expect(co.text).toMatch(/te sugerimos retiro en local/);

    // Sin peso ni medidas, ningún comercio tercerizado es elegible para envío.
    run(ctx.db, 'UPDATE products SET weight_grams = NULL, package_source = NULL');
    const { id } = await placeOrder(ctx);
    const run1 = get<any>(ctx.db, 'SELECT evaluation_json FROM assignment_runs WHERE order_id = ? ORDER BY id LIMIT 1', id);
    const cands = JSON.parse(run1.evaluation_json).candidatos as any[];
    const terc = all<any>(ctx.db, "SELECT id FROM merchants WHERE delivery_mode = 'tercerizada' AND is_operator = 0").map((m) => m.id);
    expect(terc.length).toBeGreaterThan(0);
    for (const c of cands.filter((c) => terc.includes(c.merchantId))) {
      const chk = c.checks.find((k: any) => k.name === 'logistica_disponible');
      expect(chk.ok).toBe(false); expect(chk.detail).toMatch(/Faltan peso y medidas/);
    }
    const a = pendingAttempt(ctx, id);
    if (a) expect(terc).not.toContain(a.merchant_id);
  });
});

describe('piloto: revisión de casos sin responsable', () => {
  it('se asigna revisor, vence a las 48 h y cada reclasificación guarda evidencia, autor y fecha', async () => {
    const ctx = setup();
    const app = createApp(ctx, { adminToken: 'tok' });
    const login = await request(app).post('/admin/entrar').type('form').send({ token: 'tok' });
    const admin = ([] as string[]).concat(login.headers['set-cookie']).map((c) => c.split(';')[0]).join('; ');
    const { id } = await placeOrder(ctx);
    const a = pendingAttempt(ctx, id);
    await respondToOffer(ctx, a.id, a.merchant_id, 'aceptar');
    await payAndConfirm(ctx, id, true, buyer());
    const issueId = registerIssue(ctx, { orderId: id, kind: 'reclamo', reasonCode: 'otro', detail: 'el comprador dice que faltó una bolsa', by: 'cancat' });

    let page = await request(app).get('/admin/incidencias').set('Cookie', admin);
    expect(page.text).toMatch(/A revisar · plazo/);
    expect(page.text).toMatch(/Revisor: <em>sin asignar<\/em>/);

    await request(app).post('/admin/incidencias/asignar').set('Cookie', admin).type('form').send({ source: 'incidencia', id: issueId, assignee: 'Revisora Demo' });
    expect(get<any>(ctx.db, 'SELECT review_assignee FROM order_issues WHERE id = ?', issueId).review_assignee).toBe('Revisora Demo');
    ctx.clock.advanceMinutes(49 * 60);
    page = await request(app).get('/admin/incidencias').set('Cookie', admin);
    expect(page.text).toMatch(/Revisión vencida/);
    expect(page.text).toMatch(/Revisor: Revisora Demo/);

    const cfg = getActiveConfig(ctx).cfg;
    const before = collectMetrics(ctx, a.merchant_id, cfg).attributableIncidents;
    // Sin autor no se puede reclasificar.
    await request(app).post('/admin/incidencias/reclasificar').set('Cookie', admin).type('form').send({ source: 'incidencia', id: issueId, responsible: 'comercio', note: 'foto del remito', by: '' });
    expect(get<any>(ctx.db, 'SELECT COUNT(*) n FROM issue_reviews').n).toBe(0);
    await request(app).post('/admin/incidencias/reclasificar').set('Cookie', admin).type('form').send({ source: 'incidencia', id: issueId, responsible: 'comercio', note: 'foto del remito', by: 'Revisora Demo' });
    await request(app).post('/admin/incidencias/reclasificar').set('Cookie', admin).type('form').send({ source: 'incidencia', id: issueId, responsible: 'operador_logistico', note: 'el operador reconoció la pérdida', by: 'Otro Revisor' });
    const hist = all<any>(ctx.db, 'SELECT * FROM issue_reviews WHERE ref_id = ? ORDER BY id', issueId);
    expect(hist.map((h) => [h.before, h.after, h.reviewer])).toEqual([['a_determinar', 'comercio', 'Revisora Demo'], ['comercio', 'operador_logistico', 'Otro Revisor']]);
    expect(hist.every((h) => h.evidence && h.created_at)).toBe(true);
    expect(collectMetrics(ctx, a.merchant_id, cfg).attributableIncidents).toBe(before); // terminó sin cargo al comercio
    page = await request(app).get('/admin/incidencias').set('Cookie', admin);
    expect(page.text).toMatch(/Evidencia: el operador reconoció la pérdida/);
    expect(page.text).not.toMatch(/Revisión vencida/);
  });

  it('el cupo por franja se edita desde el panel, queda auditado y se puede quitar', async () => {
    const ctx = setup();
    const app = createApp(ctx, { adminToken: 'tok' });
    const login = await request(app).post('/admin/entrar').type('form').send({ token: 'tok' });
    const admin = ([] as string[]).concat(login.headers['set-cookie']).map((c) => c.split(';')[0]).join('; ');
    const ficha = await request(app).get('/admin/comercios/m-demo-garin').set('Cookie', admin);
    expect(ficha.text).toMatch(/Pedidos abiertos a la vez:/);
    expect(ficha.text).toMatch(/Cupo por franja de 4 h:<\/strong> 3/);
    await request(app).post('/admin/comercios/m-demo-garin/cupo').set('Cookie', admin).type('form').send({ ordersPerSlot: '1' });
    expect(get<any>(ctx.db, "SELECT orders_per_slot FROM merchants WHERE id = 'm-demo-garin'").orders_per_slot).toBe(1);
    expect(get<any>(ctx.db, "SELECT COUNT(*) n FROM admin_audit WHERE action = 'cupo_por_franja'").n).toBe(1);
    await request(app).post('/admin/comercios/m-demo-garin/cupo').set('Cookie', admin).type('form').send({ ordersPerSlot: '' });
    expect(get<any>(ctx.db, "SELECT orders_per_slot FROM merchants WHERE id = 'm-demo-garin'").orders_per_slot).toBeNull();
  });

  it('al aceptar se revalida el cupo de la franja: con el cupo lleno la oferta pasa al siguiente', async () => {
    const ctx = setup();
    const { id } = await placeOrder(ctx);
    const a = pendingAttempt(ctx, id);
    run(ctx.db, 'UPDATE merchants SET orders_per_slot = 0 WHERE id = ?', a.merchant_id);
    expect(await respondToOffer(ctx, a.id, a.merchant_id, 'aceptar')).toBe('rechazado');
    const row = get<any>(ctx.db, 'SELECT * FROM assignment_attempts WHERE id = ?', a.id);
    expect(row.reason_code).toBe('capacidad_completa');
    expect(row.reason).toMatch(/cupo de la franja/);
    expect(activeReservations(ctx, id)).toBe(0);
    expect(pendingAttempt(ctx, id).merchant_id).not.toBe(a.merchant_id);
  });
});
