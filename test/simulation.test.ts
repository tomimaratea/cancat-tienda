import { describe, it, expect } from 'vitest';
import { openDb, all } from '../src/db/index.js';
import { makeCtx, DemoClock } from '../src/context.js';
import { seedDemo } from '../src/db/seed.js';
import { DemoPaymentGateway } from '../src/integrations/payments.js';
import { SimulatedLogisticsProvider } from '../src/integrations/logistics.js';
import { simulateScenario } from '../src/services/simulation.js';

describe('simulador de demo', () => {
  it('genera pedidos por todo el circuito sin violar las reglas', async () => {
    const ctx = makeCtx(openDb(':memory:'), { clock: new DemoClock(), payments: new DemoPaymentGateway(), logistics: new SimulatedLogisticsProvider(), demoMode: true });
    seedDemo(ctx);
    const s = await simulateScenario(ctx, 25, 10, 7);
    expect(s.pedidos).toBe(25);
    expect(s.demosCompletadas).toBeGreaterThan(10);
    // En la demo no hay procesador: ningún pedido llega a "confirmado" ni se presenta como venta.
    expect(all(ctx.db, "SELECT * FROM orders WHERE status = 'confirmado' OR confirmed_at IS NOT NULL")).toHaveLength(0);
    expect(all(ctx.db, "SELECT * FROM emails WHERE kind = 'confirmacion_pedido'")).toHaveLength(0);
    expect(all(ctx.db, "SELECT * FROM invoices")).toHaveLength(0);
    expect(all(ctx.db, "SELECT * FROM stock_reservations WHERE status = 'consumida'")).toHaveLength(0);
    // Todo recorrido completado tiene comercio, está marcado como simulado y no tiene pago real.
    const bad = all(ctx.db, "SELECT * FROM orders WHERE demo_completed_at IS NOT NULL AND (assigned_merchant_id IS NULL OR is_simulation != 1 OR payment_status != 'simulacion_demo')");
    expect(bad).toHaveLength(0);
    // A lo sumo un correo de cierre por pedido.
    const dup = all(ctx.db, "SELECT order_id, COUNT(*) n FROM emails WHERE kind = 'demo_completada' GROUP BY order_id HAVING n > 1");
    expect(dup).toHaveLength(0);
    const reasons = all<any>(ctx.db, "SELECT DISTINCT reason_code FROM assignment_attempts WHERE reason_code IS NOT NULL");
    expect(reasons.length).toBeGreaterThan(1);
    expect(all(ctx.db, "SELECT * FROM orders WHERE origin != 'directo'").length).toBeGreaterThan(0);
  });

  it('se niega a correr fuera del modo demo', async () => {
    const ctx = makeCtx(openDb(':memory:'));
    await expect(simulateScenario(ctx, 1)).rejects.toThrow(/modo demo/);
  });
});
