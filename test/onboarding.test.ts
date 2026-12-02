import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { setup, placeOrder, run, get } from './helpers.js';
import { all } from '../src/db/index.js';
import { evaluableOffers, isNewMerchant, onboardingSummary } from '../src/services/onboarding.js';
import { getActiveConfig, saveConfig } from '../src/services/scores.js';
import { createApp } from '../src/web/app.js';

const NEW = 'm-demo-benavidez';

function firstAttempt(ctx: any, orderId: string) {
  return get<any>(ctx.db, 'SELECT * FROM assignment_attempts WHERE order_id = ? ORDER BY attempt_number LIMIT 1', orderId);
}
async function orders(ctx: any, n: number, cp = '1623') {
  const out: string[] = [];
  for (let i = 0; i < n; i++) out.push((await placeOrder(ctx, [['p-silica-lavanda-38', 1]], { ...(await import('./helpers.js')).buyer({ postalCode: cp }) })).id);
  return out;
}
/** Copia de un comercio nuevo, con la misma cobertura y stock. */
function cloneMerchant(ctx: any, from: string, id: string) {
  const cols = all<any>(ctx.db, 'PRAGMA table_info(merchants)').map((c) => c.name).filter((c: string) => c !== 'id');
  run(ctx.db, `INSERT INTO merchants (id, ${cols.join(',')}) SELECT ?, ${cols.join(',')} FROM merchants WHERE id = ?`, id, from);
  run(ctx.db, 'INSERT INTO merchant_coverage (merchant_id, postal_code) SELECT ?, postal_code FROM merchant_coverage WHERE merchant_id = ?', id, from);
  run(ctx.db, 'INSERT INTO merchant_inventory (merchant_id, product_id, quantity, offered, updated_at) SELECT ?, product_id, quantity, offered, updated_at FROM merchant_inventory WHERE merchant_id = ?', id, from);
}

describe('regla de arranque para comercios nuevos', () => {
  it('un local sin historial recibe la oferta en 1 de cada 10 pedidos de la zona, sin cambiar el resto', async () => {
    const ctx = setup();
    const cfg = getActiveConfig(ctx).cfg;
    expect(cfg.newMerchantOfferEvery).toBe(10);
    expect(isNewMerchant(ctx, NEW, cfg)).toBe(true);
    const ids = await orders(ctx, 10);
    const reasons = ids.map((id) => firstAttempt(ctx, id).offer_reason);
    expect(reasons.slice(0, 9).every((r) => r === 'ranking')).toBe(true);
    const tenth = firstAttempt(ctx, ids[9]);
    expect(tenth.offer_reason).toBe('arranque');
    expect(tenth.merchant_id).toBe(NEW);
    const runRow = get<any>(ctx.db, 'SELECT evaluation_json FROM assignment_runs WHERE order_id = ? ORDER BY id LIMIT 1', ids[9]);
    const arr = JSON.parse(runRow.evaluation_json).arranque;
    expect(arr).toMatchObject({ turno: true, pedidoDeLaZona: 10, cadaN: 10, elegido: NEW });
    // Otra zona lleva su propia cuenta.
    const other = await orders(ctx, 1, '1621');
    expect(firstAttempt(ctx, other[0]).offer_reason).toBe('ranking');
  });

  it('si el nuevo rechaza, el pedido sigue con el ranking general', async () => {
    const ctx = setup();
    const ids = await orders(ctx, 10);
    const a = firstAttempt(ctx, ids[9]);
    const { respondToOffer } = await import('../src/services/assignment.js');
    await respondToOffer(ctx, a.id, a.merchant_id, 'capacidad_completa');
    const next = get<any>(ctx.db, "SELECT * FROM assignment_attempts WHERE order_id = ? AND outcome = 'pendiente'", ids[9]);
    expect(next.offer_reason).toBe('ranking');
    expect(next.merchant_id).not.toBe(NEW);
  });

  it('un local sin stock nunca entra en la rotación ni demora el pedido', async () => {
    const ctx = setup();
    run(ctx.db, "UPDATE merchant_inventory SET quantity = 0 WHERE merchant_id = ? AND product_id = 'p-silica-lavanda-38'", NEW);
    const ids = await orders(ctx, 20);
    expect(get<any>(ctx.db, 'SELECT COUNT(*) n FROM assignment_attempts WHERE merchant_id = ?', NEW).n).toBe(0);
    for (const i of [9, 19]) {
      const a = firstAttempt(ctx, ids[i]);
      expect(a.offer_reason).toBe('ranking');
      const arr = JSON.parse(get<any>(ctx.db, 'SELECT evaluation_json FROM assignment_runs WHERE order_id = ? ORDER BY id LIMIT 1', ids[i]).evaluation_json).arranque;
      expect(arr.turno).toBe(true);
      expect(arr.elegido).toBeNull();
    }
    // Ningún pedido quedó sin oferta en la misma corrida.
    expect(ids.every((id) => firstAttempt(ctx, id))).toBe(true);
  });

  it('si hay varios nuevos elegibles, rotan', async () => {
    const ctx = setup();
    cloneMerchant(ctx, NEW, 'm-test-nuevo');
    const ids = await orders(ctx, 20);
    const picks = [9, 19].map((i) => firstAttempt(ctx, ids[i]));
    expect(picks.every((p) => p.offer_reason === 'arranque')).toBe(true);
    expect(new Set(picks.map((p) => p.merchant_id))).toEqual(new Set([NEW, 'm-test-nuevo']));
  });

  it('cuenta solo resultados atribuibles al local y, al llegar al umbral, compite por puntaje', async () => {
    const ctx = setup();
    const cfg = getActiveConfig(ctx).cfg;
    // Pedidos de otra zona (Benavídez no la cubre) solo para colgar intentos de prueba.
    const pool = await orders(ctx, 13, '1667');
    const ins = (outcome: string, responsible: string | null, reason: string) => {
      const oid = pool.pop()!;
      const runId = get<any>(ctx.db, 'SELECT id FROM assignment_runs WHERE order_id = ?', oid).id;
      return run(ctx.db,
      `INSERT INTO assignment_attempts (order_id, merchant_id, run_id, attempt_number, offered_at, deadline_at, responded_at, outcome, reason_code, responsible, offer_reason)
       VALUES (?, ?, ?, 99, ?, ?, ?, ?, ?, ?, 'ranking')`, oid, NEW, runId, '2026-11-01T00:00:00Z', '2026-11-01T00:15:00Z', '2026-11-01T00:05:00Z', outcome, reason, responsible);
    };
    // Ajenas al local: no cuentan.
    ins('rechazado', 'operador_logistico', 'problema_logistico');
    ins('rechazado', 'comprador', 'direccion_incompleta');
    ins('rechazado', 'cancat', 'error_cancat');
    expect(evaluableOffers(ctx, NEW).total).toBe(0);
    // Atribuibles: 9 todavía es nuevo; 10 ya compite por puntaje.
    for (let i = 0; i < 9; i++) ins(i % 2 ? 'sin_respuesta' : 'sin_stock', 'comercio', i % 2 ? 'sin_respuesta' : 'sin_stock');
    expect(evaluableOffers(ctx, NEW).attributableRejections).toBe(9);
    expect(isNewMerchant(ctx, NEW, cfg)).toBe(true);
    ins('rechazado', 'comercio', 'capacidad_completa');
    expect(isNewMerchant(ctx, NEW, cfg)).toBe(false);
    expect(onboardingSummary(ctx, NEW, cfg).isNew).toBe(false);
    // Ya no recibe turnos de arranque: el décimo pedido de la zona va por ranking general.
    const ids = await orders(ctx, 10);
    const a = firstAttempt(ctx, ids[9]);
    expect(a.offer_reason).toBe('ranking');
    const arr = JSON.parse(get<any>(ctx.db, 'SELECT evaluation_json FROM assignment_runs WHERE order_id = ? ORDER BY id LIMIT 1', ids[9]).evaluation_json).arranque;
    expect(arr.turno).toBe(true);
    expect(arr.nuevosElegibles).not.toContain(NEW);
  });

  it('la proporción es configurable (0 la desactiva) y se valida', async () => {
    const ctx = setup();
    const cfg = getActiveConfig(ctx).cfg;
    expect(saveConfig(ctx, { ...cfg, newMerchantOfferEvery: -1 }, 'test', 'x').ok).toBe(false);
    expect(saveConfig(ctx, { ...cfg, newMerchantOfferEvery: 2 }, 'test', 'cada 2').ok).toBe(true);
    const ids = await orders(ctx, 2);
    expect(firstAttempt(ctx, ids[1]).offer_reason).toBe('arranque');
    expect(saveConfig(ctx, { ...getActiveConfig(ctx).cfg, newMerchantOfferEvery: 0 }, 'test', 'apagada').ok).toBe(true);
    const more = await orders(ctx, 10);
    expect(more.every((id) => firstAttempt(ctx, id).offer_reason === 'ranking')).toBe(true);
  });

  it('el panel muestra oportunidades, si es nuevo y por qué se le ofreció cada pedido', async () => {
    const ctx = setup();
    const ids = await orders(ctx, 10);
    const app = createApp(ctx, { openAdmin: true });
    const list = await request(app).get('/admin/comercios');
    expect(list.text).toContain('Regla de arranque: 1 de cada 10 pedidos');
    expect(list.text).toMatch(/1 ofertas \(1 por arranque\)/);
    const ficha = await request(app).get(`/admin/comercios/${NEW}`);
    expect(ficha.text).toContain('Comercio nuevo y oportunidades');
    expect(ficha.text).toContain('Arranque (comercio nuevo)');
    const detail = await request(app).get(`/admin/pedidos/${ids[9]}`);
    expect(detail.text).toContain('Arranque: comercio nuevo');
  });
});
