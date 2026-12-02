import { DemoClock, makeCtx, systemClock } from './context.js';
import { openDb } from './db/index.js';
import { seedDemo } from './db/seed.js';
import { paymentGatewayFromEnv } from './integrations/payments.js';
import { PendingLogisticsProvider, SimulatedLogisticsProvider } from './integrations/logistics.js';
import { simulateScenario } from './services/simulation.js';
import { processTimeouts } from './services/assignment.js';
import { createApp } from './web/app.js';

const demoMode = process.env.DEMO_MODE === 'true';
const db = openDb(process.env.DB_PATH ?? './data/cancat.sqlite');
const ctx = makeCtx(db, {
  demoMode,
  // En la demo el reloj se puede adelantar desde el tablero para simular el paso del tiempo.
  clock: demoMode ? new DemoClock() : systemClock,
  payments: paymentGatewayFromEnv(process.env.PAYMENT_PROVIDER, demoMode),
  logistics: process.env.LOGISTICS_PROVIDER === 'simulada' ? new SimulatedLogisticsProvider() : new PendingLogisticsProvider(),
});

if (demoMode && seedDemo(ctx)) {
  console.log('Datos de demostración cargados (comercios ficticios).');
  if (process.env.DEMO_SIMULATE === 'true' && ctx.payments.name === 'demo') {
    console.log('Historial simulado:', await simulateScenario(ctx, 30, 14));
  }
}

const app = createApp(ctx, { adminToken: process.env.ADMIN_TOKEN || undefined });
const port = Number(process.env.PORT ?? 3000);
app.listen(port, () => {
  console.log(`CanCat en http://localhost:${port} (demo=${demoMode}, pagos=${ctx.payments.name})`);
});

// Vencimiento de ofertas y reservas.
setInterval(() => {
  processTimeouts(ctx).catch((e) => console.error('processTimeouts', e));
}, 30_000).unref();
