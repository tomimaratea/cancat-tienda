import { DB } from './db/index.js';
import { PaymentGateway, PendingPaymentGateway } from './integrations/payments.js';
import { Mailer, OutboxOnlyMailer } from './integrations/mailer.js';
import { InvoiceVerifier, PendingInvoiceVerifier } from './integrations/invoicing.js';

export interface Clock {
  now(): Date;
}
export const systemClock: Clock = { now: () => new Date() };

export interface Ctx {
  db: DB;
  clock: Clock;
  payments: PaymentGateway;
  mailer: Mailer;
  invoiceVerifier: InvoiceVerifier;
  demoMode: boolean;
}

export function makeCtx(db: DB, over: Partial<Ctx> = {}): Ctx {
  return {
    db,
    clock: systemClock,
    payments: new PendingPaymentGateway(),
    mailer: new OutboxOnlyMailer(),
    invoiceVerifier: new PendingInvoiceVerifier(),
    demoMode: false,
    ...over,
  };
}
