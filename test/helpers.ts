import { openDb, get, run } from '../src/db/index.js';
import { makeCtx, Ctx } from '../src/context.js';
import { seedDemo } from '../src/db/seed.js';
import { PaymentGateway, PaymentRequest, PaymentResult } from '../src/integrations/payments.js';
import { SimulatedLogisticsProvider } from '../src/integrations/logistics.js';
import { ensureCart, setCartItem, createOrderFromCart, CheckoutInput } from '../src/services/orders.js';

export class TestClock {
  t: number;
  constructor(iso = '2026-12-01T12:00:00.000Z') { this.t = Date.parse(iso); }
  now() { return new Date(this.t); }
  advanceMinutes(m: number) { this.t += m * 60_000; }
}

/**
 * Procesador FALSO solo para tests: ejercita el camino de un procesador real
 * (autorizar, capturar, anular). No existe fuera de la carpeta de tests.
 * Un total terminado en 13 centavos se rechaza.
 */
export class TestProcessorGateway implements PaymentGateway {
  readonly name = 'procesador-de-prueba';
  readonly mode = 'processor' as const;
  readonly live = false;
  readonly supportsDeferredCapture = true;
  readonly customerNotice = 'Procesador de prueba (tests).';
  ops: string[] = [];
  private seq = 0;
  async authorize(req: PaymentRequest): Promise<PaymentResult> {
    this.ops.push('authorize');
    if (req.amountCents % 100 === 13) return { result: 'rejected', detail: 'rechazo de prueba' };
    return { result: 'ok', reference: `TEST-${++this.seq}` };
  }
  async capture(reference: string): Promise<PaymentResult> { this.ops.push('capture'); return { result: 'ok', reference }; }
  async voidAuthorization(reference: string): Promise<PaymentResult> { this.ops.push('void'); return { result: 'ok', reference }; }
  async refund(): Promise<PaymentResult> { return { result: 'unsupported', detail: 'manual' }; }
}

export function setup(opts: { payments?: PaymentGateway; seed?: boolean } = {}) {
  const db = openDb(':memory:');
  const clock = new TestClock();
  const ctx: Ctx & { clock: TestClock } = makeCtx(db, { clock, payments: opts.payments ?? new TestProcessorGateway(), logistics: new SimulatedLogisticsProvider(), demoMode: true }) as any;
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
