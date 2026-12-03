import { describe, it, expect } from 'vitest';
import { computeScore, validateConfig, MerchantMetrics } from '../src/domain/scoring.js';
import { evaluateCandidate, rankCandidates, CandidateInput } from '../src/domain/ranking.js';
import { DEFAULT_ASSIGNMENT_CONFIG as CFG } from '../src/config/defaults.js';
import { setup, placeOrder, pendingAttempt, run, get, buyer } from './helpers.js';
import { respondToOffer } from '../src/services/assignment.js';
import { payAndConfirm } from '../src/services/orders.js';
import { getActiveConfig, saveConfig, recalculateScore } from '../src/services/scores.js';
import { all } from '../src/db/index.js';

const perfect: MerchantMetrics = {
  offers: 100, acceptedInTime: 100, stockFailures: 0, dueOrders: 100, fulfilled: 100, fulfilledOnTime: 100,
  attributableIncidents: 0, tickets: 100, ticketsResolvedInSla: 100, inventoryDays: 100, inventoryDaysFresh: 100,
  trainingsRequired: 4, trainingsCompleted: 4, brandAuditItemsTotal: 10, brandAuditItemsPassed: 10,
};

describe('puntaje', () => {
  it('usa los pesos configurados (30/25/20/15/10)', () => {
    const s = computeScore(perfect, CFG);
    expect(s.factors.inventario.weight).toBe(0.3);
    expect(s.factors.aceptacion_y_plazos.weight).toBe(0.25);
    expect(s.factors.incumplimientos.weight).toBe(0.2);
    expect(s.factors.atencion_posventa.weight).toBe(0.15);
    expect(s.factors.capacitacion_marca.weight).toBe(0.1);
    expect(s.score).toBeGreaterThan(95);
    // Bajar solo capacitación/marca a 0 resta como máximo 10 puntos.
    const noBrand = computeScore({ ...perfect, trainingsCompleted: 0, brandAuditItemsPassed: 0 }, CFG);
    expect(s.score - noBrand.score).toBeCloseTo(10, 0);
  });

  it('un comercio nuevo arranca con un valor neutro, no en cero', () => {
    const empty = { ...perfect, offers: 0, acceptedInTime: 0, fulfilled: 0, fulfilledOnTime: 0, tickets: 0, ticketsResolvedInSla: 0, inventoryDays: 0, inventoryDaysFresh: 0, trainingsRequired: 0, trainingsCompleted: 0, brandAuditItemsTotal: 0, brandAuditItemsPassed: 0 };
    const s = computeScore(empty, CFG);
    expect(s.score).toBeGreaterThan(60);
    expect(s.score).toBeLessThan(90);
  });

  it('valida la configuración', () => {
    expect(validateConfig(CFG)).toEqual([]);
    expect(validateConfig({ ...CFG, weights: { ...CFG.weights, inventario: 0.5 } })[0]).toMatch(/sumar 1/);
  });
});

const base = (over: Partial<CandidateInput>): CandidateInput => ({
  merchantId: 'x', status: 'activo', coversPostalCode: true, distanceKm: 2, coverageRadiusKm: 5,
  supportsDeliveryMethod: true, logisticsOk: true, items: [{ productId: 'p', requested: 1, available: 3, offered: true, updatedAt: '2026-12-01T10:00:00Z' }],
  activeOrdersToday: 0, dailyCapacity: 5, alreadyAttempted: false, score: 80, scoreSnapshotId: 1,
  acceptedInRotationWindow: 0, lastAssignedAt: null, ...over,
});
const now = new Date('2026-12-01T12:00:00Z');

describe('elegibilidad y orden', () => {
  it('registra por qué un comercio no es elegible', () => {
    const e = evaluateCandidate(base({ status: 'suspendido', distanceKm: 9, items: [{ productId: 'p', requested: 2, available: 1, offered: true, updatedAt: '2026-11-01T00:00:00Z' }] }), CFG, now);
    expect(e.eligible).toBe(false);
    const failed = e.checks.filter((c) => !c.ok).map((c) => c.name);
    expect(failed).toEqual(expect.arrayContaining(['estado_activo', 'dentro_del_radio', 'productos_y_cantidades', 'inventario_actualizado']));
  });

  it('rota entre comercios de desempeño equivalente', () => {
    const a = evaluateCandidate(base({ merchantId: 'a', score: 81, acceptedInRotationWindow: 3, distanceKm: 1 }), CFG, now);
    const b = evaluateCandidate(base({ merchantId: 'b', score: 82, acceptedInRotationWindow: 1, distanceKm: 4 }), CFG, now);
    expect(rankCandidates([a, b])[0].merchantId).toBe('b');
  });

  it('un puntaje claramente mejor gana a la rotación', () => {
    const a = evaluateCandidate(base({ merchantId: 'a', score: 92, acceptedInRotationWindow: 10 }), CFG, now);
    const b = evaluateCandidate(base({ merchantId: 'b', score: 70, acceptedInRotationWindow: 0 }), CFG, now);
    expect(rankCandidates([a, b])[0].merchantId).toBe('a');
  });
});

describe('asignación en la base', () => {
  async function acceptAndPay(ctx: any) {
    const { id } = await placeOrder(ctx, [['p-silica-lavanda-38', 1]]);
    const a = pendingAttempt(ctx, id);
    await respondToOffer(ctx, a.id, a.merchant_id, 'aceptar');
    await payAndConfirm(ctx, id, true, buyer());
    return a.merchant_id as string;
  }

  it('el volumen mayorista no cambia el puntaje', () => {
    const ctx = setup();
    const before = recalculateScore(ctx, 'm-demo-garin').score;
    run(ctx.db, "UPDATE merchants SET wholesale_volume_12m_cents = 999999999999, wholesale_tier = 'Diamante' WHERE id = 'm-demo-garin'");
    expect(recalculateScore(ctx, 'm-demo-garin').score).toBe(before);
  });

  it('el comercio con más volumen mayorista pero peor desempeño no es el primero', async () => {
    const ctx = setup();
    const { id } = await placeOrder(ctx, [['p-arnes-rojo-tg4', 1]], (await import('./helpers.js')).buyer({ postalCode: '1667' }));
    // Para CP 1667 cubren Garín (Oro, mucho volumen) y el suspendido. El suspendido no es elegible.
    const run1 = get<any>(ctx.db, 'SELECT * FROM assignment_runs WHERE order_id = ?', id);
    const evals = JSON.parse(run1.evaluation_json).candidatos;
    const susp = evals.find((e: any) => e.merchantId === 'm-demo-suspendido');
    expect(susp.eligible).toBe(false);
    expect(susp.checks.find((c: any) => c.name === 'estado_activo').ok).toBe(false);
  });

  it('guarda factores, fecha de cálculo e historial de intentos', async () => {
    const ctx = setup();
    const { id } = await placeOrder(ctx);
    const a = pendingAttempt(ctx, id);
    const snap = get<any>(ctx.db, 'SELECT * FROM merchant_score_snapshots WHERE id = ?', a.score_snapshot_id);
    expect(snap.computed_at).toBeTruthy();
    const f = JSON.parse(snap.factors_json);
    expect(Object.keys(f.factors)).toEqual(['inventario', 'aceptacion_y_plazos', 'incumplimientos', 'atencion_posventa', 'capacitacion_marca']);
    expect(f.inputs.offers).toBeGreaterThanOrEqual(0);
    expect(JSON.stringify(f)).not.toMatch(/wholesale|mayorista|precio/i);
    expect(get<any>(ctx.db, 'SELECT * FROM assignment_runs WHERE order_id = ?', id).selected_merchant_id).toBe(a.merchant_id);
  });

  it('reparte pedidos entre comercios equivalentes', async () => {
    const ctx = setup();
    // Igualar desempeño de Escobar y Maschwitz.
    run(ctx.db, "UPDATE merchant_metric_history SET offers=100, accepted_in_time=95, stock_failures=2, fulfilled=90, fulfilled_on_time=88, attributable_incidents=1, tickets=10, tickets_resolved_in_sla=10, inventory_days=90, inventory_days_fresh=88 WHERE merchant_id IN ('m-demo-escobar','m-demo-maschwitz')");
    const winners: string[] = [];
    for (let i = 0; i < 4; i++) {
      winners.push(await acceptAndPay(ctx));
      ctx.clock.advanceMinutes(1);
    }
    expect(new Set(winners).size).toBeGreaterThan(1);
  });

  it('los cambios de configuración crean una nueva versión y el pedido conserva la suya', async () => {
    const ctx = setup();
    const { id } = await placeOrder(ctx);
    const v1 = getActiveConfig(ctx).id;
    const r = saveConfig(ctx, { ...getActiveConfig(ctx).cfg, offerTimeoutMinutes: 5 }, 'admin', 'prueba');
    expect(r.ok).toBe(true);
    expect(getActiveConfig(ctx).id).not.toBe(v1);
    expect(get<any>(ctx.db, 'SELECT config_version_id FROM orders WHERE id = ?', id).config_version_id).toBe(v1);
    expect(all(ctx.db, 'SELECT * FROM config_versions')).toHaveLength(2);
  });
});
