import { makeCtx } from './context.js';
import { openDb } from './db/index.js';
import { seedDemo } from './db/seed.js';
import { paymentGatewayFromEnv } from './integrations/payments.js';
import { processTimeouts } from './services/assignment.js';
import { createApp } from './web/app.js';

const demoMode = process.env.DEMO_MODE === 'true';
const db = openDb(process.env.DB_PATH ?? './data/cancat.sqlite');
const ctx = makeCtx(db, { demoMode, payments: paymentGatewayFromEnv(process.env.PAYMENT_PROVIDER) });

if (demoMode && seedDemo(ctx)) console.log('Datos de demostración cargados (comercios ficticios).');

const app = createApp(ctx, { adminToken: process.env.ADMIN_TOKEN || undefined });
const port = Number(process.env.PORT ?? 3000);
app.listen(port, () => {
  console.log(`CanCat en http://localhost:${port} (demo=${demoMode}, pagos=${ctx.payments.name})`);
});

// Vencimiento de ofertas y reservas.
setInterval(() => {
  processTimeouts(ctx).catch((e) => console.error('processTimeouts', e));
}, 30_000).unref();
