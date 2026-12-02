import { openDb, get, run } from '../src/db/index.js';
import { makeCtx, Ctx } from '../src/context.js';
import { seedDemo } from '../src/db/seed.js';
import { DemoPaymentGateway, PaymentGateway } from '../src/integrations/payments.js';
import { SimulatedLogisticsProvider } from '../src/integrations/logistics.js';
import { ensureCart, setCartItem, createOrderFromCart, CheckoutInput } from '../src/services/orders.js';

export class TestClock {
  t: number;
  constructor(iso = '2026-12-01T12:00:00.000Z') { this.t = Date.parse(iso); }
  now() { return new Date(this.t); }
  advanceMinutes(m: number) { this.t += m * 60_000; }
}

export function setup(opts: { payments?: PaymentGateway; seed?: boolean } = {}) {
  const db = openDb(':memory:');
  const clock = new TestClock();
  const ctx: Ctx & { clock: TestClock } = makeCtx(db, { clock, payments: opts.payments ?? new DemoPaymentGateway(), logistics: new SimulatedLogisticsProvider(), demoMode: true }) as any;
  if (opts.seed !== false) seedDemo(ctx);
  return ctx;
}

export const buyer = (over: Partial<CheckoutInput> = {}): CheckoutInput => ({
  fullName: 'Compradora Prueba',
  email: 'compradora@ejemplo.invalid',
  phone: '11 5555 0000',
  documentNumber: '00000000',
  postalCode: '1623',
  streetAddress: 'Calle Falsa 123',
  deliveryMethod: 'envio',
  marketingConsent: false,
  privacyAcknowledged: true,
  ...over,
});

export async function placeOrder(ctx: Ctx, items: [string, number][] = [['p-silica-lavanda-38', 2]], b = buyer()) {
  const cart = ensureCart(ctx);
  for (const [p, q] of items) setCartItem(ctx, cart, p, q, true);
  return createOrderFromCart(ctx, cart, b);
}

export function pendingAttempt(ctx: Ctx, orderId: string) {
  return get<any>(ctx.db, "SELECT * FROM assignment_attempts WHERE order_id = ? AND outcome = 'pendiente'", orderId);
}
export function order(ctx: Ctx, id: string) {
  return get<any>(ctx.db, 'SELECT * FROM orders WHERE id = ?', id);
}
export { run, get };
