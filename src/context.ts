import { DB } from './db/index.js';
import { PaymentGateway, PendingPaymentGateway } from './integrations/payments.js';
import { Mailer, OutboxOnlyMailer } from './integrations/mailer.js';
import { InvoiceVerifier, PendingInvoiceVerifier } from './integrations/invoicing.js';
import { LogisticsProvider, PendingLogisticsProvider } from './integrations/logistics.js';

export interface Clock {
  now(): Date;
}
export const systemClock: Clock = { now: () => new Date() };

/** Reloj de la demo: hora real más un desplazamiento que se puede adelantar. */
export class DemoClock implements Clock {
  offsetMs = 0;
  now() {
    return new Date(Date.now() + this.offsetMs);
  }
  advanceMinutes(m: number) {
    this.offsetMs += m * 60_000;
  }
}

export interface Ctx {
  db: DB;
  clock: Clock;
  payments: PaymentGateway;
  mailer: Mailer;
  invoiceVerifier: InvoiceVerifier;
  logistics: LogisticsProvider;
  demoMode: boolean;
}

export function makeCtx(db: DB, over: Partial<Ctx> = {}): Ctx {
  return {
    db,
    clock: systemClock,
    payments: new PendingPaymentGateway(),
    mailer: new OutboxOnlyMailer(),
    invoiceVerifier: new PendingInvoiceVerifier(),
    logistics: new PendingLogisticsProvider(),
    demoMode: false,
    ...over,
  };
}
