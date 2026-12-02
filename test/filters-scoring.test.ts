import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { setup, placeOrder, pendingAttempt, order, buyer, run, get } from './helpers.js';
import { offerNext, respondToOffer } from '../src/services/assignment.js';
import { merchantUpdateFulfillment, payAndConfirm } from '../src/services/orders.js';
import { activeCatalogFilters, networkStock, searchCatalog } from '../src/services/catalog.js';
import { listReasons, reclassify, registerIssue, saveReason } from '../src/services/issues.js';
import { filterOrders, listIssueEvents, parseOpsFilters, summarizeEvents } from '../src/services/ops-filters.js';
import { collectMetrics, getActiveConfig, recalculateScore, saveConfig } from '../src/services/scores.js';
import { explainScore } from '../src/domain/scoring.js';
import { createApp } from '../src/web/app.js';
import { all } from '../src/db/index.js';

const EQUAL_HISTORY = "UPDATE merchant_metric_history SET offers=100, accepted_in_time=95, stock_failures=2, fulfilled=90, fulfilled_on_time=88, attributable_incidents=1, tickets=10, tickets_resolved_in_sla=10, inventory_days=90, inventory_days_fresh=88 WHERE merchant_id IN ('m-demo-escobar','m-demo-maschwitz')";

async function confirmedOrder(ctx: any) {
  const { id } = await placeOrder(ctx, [['p-silica-lavanda-38', 1]]);
  const a = pendingAttempt(ctx, id);
  await respondToOffer(ctx, a.id, a.merchant_id, 'aceptar');
  await payAndConfirm(ctx, id, true, buyer());
  return { id, merchantId: a.merchant_id as string };
}

describe('catálogo: filtro de precio combinado', () => {
  it('combina búsqueda, especie, categoría, rango de precio y orden', () => {
    const ctx = setup();
    const all1 = searchCatalog(ctx, {}).products;
    const r = searchCatalog(ctx, { especie: 'gato', categoria: 'Piedras sílicas', precio_min: '11000', precio_max: '12000', orden: 'precio_desc' });
    expect(r.products.length).toBeGreaterThan(0);
    expect(r.products.length).toBeLessThan(all1.length);
    for (const p of r.products) {
      expect(p.price_cents).toBeGreaterThanOrEqual(1100000);
      expect(p.price_cents).toBeLessThanOrEqual(1200000);
      expect(p.category).toBe('Piedras sílicas');
      expect(['gato', 'ambos']).toContain(p.species);
    }
    const prices = r.products.map((p: any) => p.price_cents);
    expect([...prices].sort((a, b) => b - a)).toEqual(prices);
    const conQ = searchCatalog(ctx, { q: 'lavanda', precio_max: '12500' }).products;
    expect(conQ.every((p: any) => /lavanda/i.test(p.name) && p.price_cents <= 1250000)).toBe(true);
  });

  it('invierte un rango al revés, avisa valores inválidos y no inventa precios', () => {
    const ctx = setup();
    const r = searchCatalog(ctx, { precio_min: '20000', precio_max: '5000' });
    expect(r.filters.precioMin).toBe(5000);
    expect(r.filters.precioMax).toBe(20000);
    expect(r.notices.join(' ')).toMatch(/invertimos/);
    const bad = searchCatalog(ctx, { precio_min: 'abc' });
    expect(bad.filters.precioMin).toBeNull();
    expect(bad.notices.join(' ')).toMatch(/no es un número válido/);
    const bounds = get<any>(ctx.db, 'SELECT MIN(price_cents) mn, MAX(price_cents) mx FROM products WHERE active = 1');
    expect(r.priceBounds).toEqual({ min: Math.floor(bounds.mn / 100), max: Math.ceil(bounds.mx / 100) });
    expect(searchCatalog(ctx, { precio_max: '1' }).products).toHaveLength(0);
  });

  it('lista filtros activos para quitarlos uno a uno', () => {
    const ctx = setup();
    const { filters } = searchCatalog(ctx, { q: 'piedra', especie: 'gato', precio_max: '12000' });
    const act = activeCatalogFilters(filters, (n) => `$${n}`);
    expect(act.map((a) => a.key)).toEqual(['q', 'especie', 'precio']);
    expect(act[2].label).toBe('Precio: hasta $12000');
  });

  it('HTML: filtros activos con quitar, limpiar todo, estado vacío y "Precio de referencia"', async () => {
    const ctx = setup();
    const app = createApp(ctx);
    const res = await request(app).get('/?especie=gato&precio_min=11000&precio_max=12000&orden=precio_asc');
    expect(res.text).toContain('Filtros activos');
    // Quitar el precio conserva especie y orden.
    expect(res.text).toContain('href="/?especie=gato&amp;orden=precio_asc"');
    expect(res.text).toContain('Limpiar todo');
    expect(res.text).toContain('Precio de referencia');
    const empty = await request(app).get('/?precio_max=1');
    expect(empty.text).toContain('No hay productos que coincidan');
    expect(empty.text).toMatch(/van de \$/);
  });

  it('la disponibilidad solo cuenta inventario de comercios activos y actualizado', async () => {
    const ctx = setup();
    expect(networkStock(ctx).get('p-silica-lavanda-38')).toBeGreaterThan(0);
    run(ctx.db, "UPDATE merchant_inventory SET updated_at = '2020-01-01T00:00:00.000Z' WHERE product_id = 'p-silica-lavanda-38'");
    expect(networkStock(ctx).get('p-silica-lavanda-38')).toBeUndefined();
    const res = await request(createApp(ctx)).get('/producto/p-silica-lavanda-38');
    expect(res.text).toContain('Sin stock por ahora');
    // Nunca se muestran comercios al comprador.
    expect(res.text).not.toMatch(/Pet Shop Demo|Mascotería Demo/);
  });
});

describe('motivos estructurados y atribución', () => {
  it('una cancelación del comercio por causa del comprador no cuenta en su puntaje; por stock sí', async () => {
    const ctx = setup();
    const a = await confirmedOrder(ctx);
    const before = collectMetrics(ctx, a.merchantId, getActiveConfig(ctx).cfg);
    merchantUpdateFulfillment(ctx, a.merchantId, a.id, 'cancelar', 'Nadie atiende en el domicilio', 'direccion_incompleta');
    const issue = get<any>(ctx.db, 'SELECT * FROM order_issues WHERE order_id = ?', a.id);
    expect(issue.responsible).toBe('comprador');
    expect(order(ctx, a.id).cancel_reason_code).toBe('direccion_incompleta');
    const mid = collectMetrics(ctx, a.merchantId, getActiveConfig(ctx).cfg);
    expect(mid.attributableIncidents).toBe(before.attributableIncidents);

    const b = await confirmedOrder(ctx);
    const base = collectMetrics(ctx, b.merchantId, getActiveConfig(ctx).cfg);
    merchantUpdateFulfillment(ctx, b.merchantId, b.id, 'cancelar', undefined, 'sin_stock');
    const after = collectMetrics(ctx, b.merchantId, getActiveConfig(ctx).cfg);
    expect(after.attributableIncidents).toBe(base.attributableIncidents + 1);
    expect(after.stockFailures).toBe(base.stockFailures + 1);
    expect(get<any>(ctx.db, 'SELECT responsible FROM order_issues WHERE order_id = ?', b.id).responsible).toBe('comercio');
  });

  it('la cancelación del comercio exige un motivo válido y no puede usar motivos del sistema', async () => {
    const ctx = setup();
    const a = await confirmedOrder(ctx);
    expect(() => merchantUpdateFulfillment(ctx, a.merchantId, a.id, 'cancelar')).toThrow(/Motivo inválido/);
    expect(() => merchantUpdateFulfillment(ctx, a.merchantId, a.id, 'cancelar', undefined, 'sin_comercio_disponible')).toThrow(/sistema/);
    expect(() => merchantUpdateFulfillment(ctx, a.merchantId, a.id, 'cancelar', '', 'otro')).toThrow(/detalle/);
    expect(order(ctx, a.id).status).toBe('confirmado');
  });

  it('un rechazo por fuerza mayor no cuenta como oferta; uno por capacidad sí', async () => {
    const ctx = setup();
    const cfg = getActiveConfig(ctx).cfg;
    const { id } = await placeOrder(ctx);
    const a1 = pendingAttempt(ctx, id);
    const m1 = a1.merchant_id;
    const base = collectMetrics(ctx, m1, cfg);
    await respondToOffer(ctx, a1.id, m1, 'fuerza_mayor', 'Corte de luz en el barrio');
    expect(get<any>(ctx.db, 'SELECT responsible FROM assignment_attempts WHERE id = ?', a1.id).responsible).toBe('fuerza_mayor');
    expect(collectMetrics(ctx, m1, cfg).offers).toBe(base.offers);

    const { id: id2 } = await placeOrder(ctx);
    const a2 = pendingAttempt(ctx, id2);
    const base2 = collectMetrics(ctx, a2.merchant_id, cfg);
    await respondToOffer(ctx, a2.id, a2.merchant_id, 'capacidad_completa');
    const after2 = collectMetrics(ctx, a2.merchant_id, cfg);
    expect(after2.offers).toBe(base2.offers + 1);
    expect(after2.acceptedInTime).toBe(base2.acceptedInTime);
  });

  it('"otro" exige detalle y queda a determinar; CanCat lo reclasifica con evidencia', async () => {
    const ctx = setup();
    const cfg = getActiveConfig(ctx).cfg;
    const { id } = await placeOrder(ctx);
    const a = pendingAttempt(ctx, id);
    await expect(respondToOffer(ctx, a.id, a.merchant_id, 'otro')).rejects.toThrow(/detalle/);
    const base = collectMetrics(ctx, a.merchant_id, cfg);
    await respondToOffer(ctx, a.id, a.merchant_id, 'otro', 'Se rompió la balanza');
    expect(get<any>(ctx.db, 'SELECT responsible FROM assignment_attempts WHERE id = ?', a.id).responsible).toBe('a_determinar');
    expect(collectMetrics(ctx, a.merchant_id, cfg).offers).toBe(base.offers);
    expect(() => reclassify(ctx, 'intento', a.id, 'comercio', '', 'admin')).toThrow(/evidencia/);
    reclassify(ctx, 'intento', a.id, 'comercio', 'Tenía otra balanza disponible', 'admin');
    expect(collectMetrics(ctx, a.merchant_id, cfg).offers).toBe(base.offers + 1);
    expect(get<any>(ctx.db, "SELECT COUNT(*) n FROM order_events WHERE order_id = ? AND type = 'reclasificacion'", id).n).toBe(1);
  });

  it('los motivos son configurables: un motivo nuevo se puede usar y desactivar', async () => {
    const ctx = setup();
    expect(saveReason(ctx, { code: 'X', label: '', responsible: 'comercio', kinds: [], countsAsStock: false, requiresDetail: false, active: true }, 'admin').length).toBeGreaterThan(0);
    expect(saveReason(ctx, { code: 'rotura_en_transito', label: 'Rotura en tránsito', responsible: 'operador_logistico', kinds: ['falta_entrega'], countsAsStock: false, requiresDetail: false, active: true }, 'admin')).toEqual([]);
    expect(listReasons(ctx, { kind: 'falta_entrega' }).map((r) => r.code)).toContain('rotura_en_transito');
    const a = await confirmedOrder(ctx);
    registerIssue(ctx, { orderId: a.id, kind: 'falta_entrega', reasonCode: 'rotura_en_transito', detail: 'Bolsa rota', by: 'admin' });
    expect(get<any>(ctx.db, "SELECT responsible FROM order_issues WHERE reason_code = 'rotura_en_transito'").responsible).toBe('operador_logistico');
    saveReason(ctx, { code: 'rotura_en_transito', label: 'Rotura en tránsito', responsible: 'operador_logistico', kinds: ['falta_entrega'], countsAsStock: false, requiresDetail: false, active: false }, 'admin');
    expect(() => registerIssue(ctx, { orderId: a.id, kind: 'falta_entrega', reasonCode: 'rotura_en_transito', by: 'admin' })).toThrow(/inactivo/);
  });
});

describe('filtros internos de pedidos y eventos', () => {
  it('combina comercio, estado, importe, motivo y fecha', async () => {
    const ctx = setup();
    const a = await confirmedOrder(ctx);
    const b = await confirmedOrder(ctx);
    merchantUpdateFulfillment(ctx, b.merchantId, b.id, 'cancelar', undefined, 'sin_stock');
    const amount = order(ctx, a.id).total_cents / 100;
    const f = (q: Record<string, string>) => filterOrders(ctx, parseOpsFilters(ctx, q).filters).map((o) => o.id);
    expect(f({ comercio: a.merchantId, estado: 'confirmado' })).toContain(a.id);
    expect(f({ estado: 'cancelado' })).toEqual([b.id]);
    expect(f({ motivo: 'sin_stock' })).toEqual([b.id]);
    expect(f({ importe_min: String(amount + 1) })).not.toContain(a.id);
    expect(f({ importe_min: String(amount - 1), importe_max: String(amount + 1), estado: 'confirmado' })).toContain(a.id);
    expect(f({ desde: '2030-01-01' })).toEqual([]);
    expect(f({ desde: '2026-12-01', hasta: '2026-12-01' })).toContain(a.id);
    expect(f({ entrega: 'cancelada' })).toEqual([b.id]);
    const bad = parseOpsFilters(ctx, { desde: 'ayer', comercio: 'no-existe' });
    expect(bad.errors.join(' ')).toMatch(/inválida/);
    expect(bad.filters.comercio).toBeNull();
  });

  it('faltas de entrega por responsable: solo las del comercio son atribuibles', async () => {
    const ctx = setup();
    const a = await confirmedOrder(ctx);
    registerIssue(ctx, { orderId: a.id, kind: 'falta_entrega', reasonCode: 'direccion_incompleta', detail: 'Sin número de puerta', by: 'admin' });
    registerIssue(ctx, { orderId: a.id, kind: 'falta_entrega', reasonCode: 'sin_logistica', detail: 'No salió el reparto', by: 'admin' });
    const ev = (q: Record<string, string>) => listIssueEvents(ctx, parseOpsFilters(ctx, q).filters);
    expect(ev({ tipo: 'falta_entrega' })).toHaveLength(2);
    expect(ev({ tipo: 'falta_entrega', responsable: 'comercio' }).map((e) => e.reasonCode)).toEqual(['sin_logistica']);
    expect(filterOrders(ctx, parseOpsFilters(ctx, { entrega: 'falta_entrega' }).filters).map((o) => o.id)).toEqual([a.id]);
    const sum = summarizeEvents(ctx, ev({ comercio: a.merchantId }));
    const row = sum.byMerchant.find((m) => m.id === a.merchantId)!;
    expect(row.attributable).toBe(1);
    expect(row.other).toBe(1);
  });

  it('un pedido sin comercio disponible se registra como responsabilidad de CanCat, no de un comercio', async () => {
    const ctx = setup();
    run(ctx.db, "UPDATE merchants SET status = 'suspendido'");
    const { id } = await placeOrder(ctx);
    expect(order(ctx, id).cancel_reason_code).toBe('sin_comercio_disponible');
    const ev = listIssueEvents(ctx, parseOpsFilters(ctx, { tipo: 'cancelacion' }).filters).find((e) => e.orderId === id)!;
    expect(ev.responsible).toBe('cancat');
    expect(ev.merchantId).toBeNull();
  });

  it('HTTP: filtros activos, limpiar y estados vacíos en pedidos, incidencias y motivos', async () => {
    const ctx = setup();
    const a = await confirmedOrder(ctx);
    registerIssue(ctx, { orderId: a.id, kind: 'falta_entrega', reasonCode: 'fuerza_mayor', detail: 'Temporal', by: 'admin' });
    const app = createApp(ctx, { openAdmin: true });
    const p = await request(app).get(`/admin/pedidos?comercio=${a.merchantId}&estado=confirmado`);
    expect(p.text).toContain('Filtros activos');
    expect(p.text).toContain('Limpiar filtros');
    expect(p.text).toContain(order(ctx, a.id).public_code);
    expect(p.text).toContain(`href="/admin/pedidos?comercio=${a.merchantId}"`); // quitar el estado conserva el comercio
    const vacio = await request(app).get('/admin/pedidos?desde=2030-01-01');
    expect(vacio.text).toContain('No hay pedidos con estos filtros');
    const inc = await request(app).get('/admin/incidencias?responsable=fuerza_mayor');
    expect(inc.text).toContain('Fuerza mayor (clima');
    expect(inc.text).toContain('Reclasificar');
    const mot = await request(app).get('/admin/motivos');
    expect(mot.text).toContain('Dirección incompleta o comprador ausente');
    const save = await request(app).post('/admin/motivos').type('form').send({ code: 'nuevo_motivo', label: 'Nuevo motivo', responsible: 'cancat', kinds: 'cancelacion', active: '1' });
    expect(save.headers.location).toBe('/admin/motivos');
    expect(listReasons(ctx, { kind: 'cancelacion' }).map((r) => r.code)).toContain('nuevo_motivo');
  });
});

describe('calificación y asignación', () => {
  it('los incumplimientos atribuibles bajan el puntaje y el comercio pierde prioridad; los ajenos no', async () => {
    const ctx = setup();
    run(ctx.db, EQUAL_HISTORY);
    // Sin la regla de arranque, para mirar solo el efecto del puntaje.
    saveConfig(ctx, { ...getActiveConfig(ctx).cfg, newMerchantOfferEvery: 0 }, 'test', 'sin arranque');
    const a = await confirmedOrder(ctx);
    const loser = a.merchantId;
    const other = loser === 'm-demo-escobar' ? 'm-demo-maschwitz' : 'm-demo-escobar';
    const s0 = recalculateScore(ctx, loser).score;
    for (let i = 0; i < 3; i++) registerIssue(ctx, { orderId: a.id, kind: 'falta_entrega', reasonCode: 'direccion_incompleta', detail: `ajeno ${i}`, by: 'admin' });
    expect(recalculateScore(ctx, loser).score).toBe(s0);
    // Ocho eventos del mismo pedido cuentan como un solo pedido con falla.
    for (let i = 0; i < 8; i++) registerIssue(ctx, { orderId: a.id, kind: 'falta_entrega', reasonCode: 'sin_logistica', detail: `propio ${i}`, by: 'admin' });
    const once = collectMetrics(ctx, loser, getActiveConfig(ctx).cfg);
    expect(once.attributableIncidents).toBe(1 + 1); // 1 del historial + 1 pedido
    // Más pedidos del mismo comercio con falla sí bajan el puntaje.
    for (let i = 0; i < 8; i++) {
      const o = await confirmedOrder(ctx);
      if (o.merchantId === loser) registerIssue(ctx, { orderId: o.id, kind: 'falta_entrega', reasonCode: 'sin_logistica', detail: 'propio', by: 'admin' });
    }
    const s1 = recalculateScore(ctx, loser);
    const s2 = recalculateScore(ctx, other);
    expect(s1.score).toBeLessThan(s0);
    expect(s2.score).toBeGreaterThan(s1.score);
    expect(explainScore(s1.breakdown, getActiveConfig(ctx).cfg).incumplimientos[0]).toMatch(/^\d+ de \d+ pedidos que correspondía cumplir/);
    // El próximo pedido se ofrece primero al comercio con mejor desempeño (con stock repuesto).
    run(ctx.db, "UPDATE merchant_inventory SET quantity = 50, updated_at = ? WHERE product_id = 'p-silica-lavanda-38'", ctx.clock.now().toISOString());
    const { id } = await placeOrder(ctx);
    expect(pendingAttempt(ctx, id).merchant_id).toBe(other);
  });

  it('el puntaje usa solo insumos objetivos: ni precio de reventa ni volumen mayorista', async () => {
    const ctx = setup();
    const m = 'm-demo-escobar';
    const inputs = collectMetrics(ctx, m, getActiveConfig(ctx).cfg);
    expect(Object.keys(inputs).sort()).toEqual([
      'acceptedInTime', 'attributableIncidents', 'brandAuditItemsPassed', 'brandAuditItemsTotal', 'dueOrders', 'fulfilled', 'fulfilledOnTime',
      'inventoryDays', 'inventoryDaysFresh', 'offers', 'stockFailures', 'tickets', 'ticketsResolvedInSla', 'trainingsCompleted', 'trainingsRequired',
    ]);
    const before = recalculateScore(ctx, m).score;
    run(ctx.db, 'UPDATE products SET price_cents = price_cents * 3');
    run(ctx.db, "UPDATE merchants SET wholesale_volume_12m_cents = 999999999999 WHERE id = ?", m);
    expect(recalculateScore(ctx, m).score).toBe(before);
  });

  it('con desempeño equivalente rota y cada intento guarda el puntaje y el orden de la corrida', async () => {
    const ctx = setup();
    run(ctx.db, EQUAL_HISTORY);
    const first: string[] = [];
    for (let i = 0; i < 4; i++) {
      const o = await confirmedOrder(ctx);
      first.push(o.merchantId);
      ctx.clock.advanceMinutes(1);
    }
    expect(new Set(first).size).toBe(2);
    const att = all<any>(ctx.db, 'SELECT a.score_snapshot_id, r.evaluation_json FROM assignment_attempts a JOIN assignment_runs r ON r.id = a.run_id');
    for (const a of att) {
      expect(a.score_snapshot_id).toBeTruthy();
      expect(JSON.parse(a.evaluation_json).candidatos.some((c: any) => c.rank === 1)).toBe(true);
    }
  });

  it('el comprador nunca ve puntajes, intentos ni la lista de comercios', async () => {
    const ctx = setup();
    const { id } = await placeOrder(ctx);
    await offerNext(ctx, id);
    const o = order(ctx, id);
    const res = await request(createApp(ctx)).get(`/pedido/${o.public_code}?t=${o.access_token}`);
    expect(res.status).toBe(200);
    expect(res.text).toContain(o.public_code);
    expect(res.text).not.toMatch(/puntaje|intento|Mascotería Demo|Pet Shop Demo Escobar/i);
  });
});
