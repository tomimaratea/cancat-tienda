import { STORE_CONFIG } from '../config/defaults.js';
import { Ctx } from '../context.js';
import { all, get, run, tx } from '../db/index.js';
import { CANCEL_REASON, INVOICE_STATUS, ORDER_STATUS, PAYMENT_STATUS } from '../domain/states.js';
import { logisticsFor, offerNext, releaseReservations } from './assignment.js';
import { logEvent, money, newCode, newId, newToken, queueEmailOnce, transition } from './core.js';
import { registerIssue, resolveReason } from './issues.js';
import { checkDeliveryCode, newDeliveryCode } from './delivery.js';
import { getActiveConfig } from './scores.js';
import { findOriginCode, snapshotCommission } from './referrals.js';
import { DemoPaymentGateway } from '../integrations/payments.js';

export const PRIVACY_NOTICE_VERSION = '2026-12-01-demo';

// ---------- Carrito ----------

export function ensureCart(ctx: Ctx, cartId?: string): string {
  if (cartId && get(ctx.db, 'SELECT 1 FROM carts WHERE id = ?', cartId)) return cartId;
  const id = newId();
  run(ctx.db, 'INSERT INTO carts (id, created_at) VALUES (?, ?)', id, ctx.clock.now().toISOString());
  return id;
}

export function setCartItem(ctx: Ctx, cartId: string, productId: string, quantity: number, add = false) {
  const p = get(ctx.db, 'SELECT 1 FROM products WHERE id = ? AND active = 1', productId);
  if (!p) throw new Error('Producto inexistente');
  const q = Math.floor(quantity);
  if (add) {
    run(
      ctx.db,
      `INSERT INTO cart_items (cart_id, product_id, quantity) VALUES (?, ?, ?)
       ON CONFLICT(cart_id, product_id) DO UPDATE SET quantity = MIN(quantity + excluded.quantity, 99)`,
      cartId, productId, Math.max(1, Math.min(q, 99)),
    );
  } else if (q <= 0) {
    run(ctx.db, 'DELETE FROM cart_items WHERE cart_id = ? AND product_id = ?', cartId, productId);
  } else {
    run(ctx.db, 'UPDATE cart_items SET quantity = ? WHERE cart_id = ? AND product_id = ?', Math.min(q, 99), cartId, productId);
  }
}

export function getCart(ctx: Ctx, cartId: string | undefined) {
  if (!cartId) return { items: [] as any[], subtotal: 0 };
  const items = all<any>(
    ctx.db,
    `SELECT p.id, p.name, p.presentation, p.price_cents, p.category, c.quantity, p.price_cents * c.quantity AS line_cents
       FROM cart_items c JOIN products p ON p.id = c.product_id WHERE c.cart_id = ? ORDER BY p.name`,
    cartId,
  );
  return { items, subtotal: items.reduce((a, i) => a + i.line_cents, 0) };
}

// ---------- Pedido ----------

/**
 * Paso "Entrega": solo lo necesario para comprobar cobertura y disponibilidad.
 * Ningún dato personal se pide ni se guarda hasta que un comercio acepta el pedido.
 */
export interface SearchInput {
  /** Código de origen (referente). Solo atribuye el pedido: no es un descuento. */
  originCode?: string;
  postalCode: string;
  deliveryMethod: 'envio' | 'retiro';
  couponCode?: string;
}

/** Paso "Revisión": datos del comprador, solo después de que un comercio aceptó. */
export interface BuyerInput {
  fullName: string;
  email: string;
  phone: string;
  documentNumber?: string;
  streetAddress?: string;
  addressNotes?: string;
  marketingConsent: boolean;
  privacyAcknowledged: boolean;
}

export type CheckoutInput = SearchInput & BuyerInput;

// ---------- Cupones ----------

/** "El Cantón", "el canton", "ELCANTON" -> "ELCANTON". */
export function normalizeCouponCode(code: string): string {
  return code.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
}

export function findCoupon(ctx: Ctx, code: string | undefined) {
  if (!code?.trim()) return undefined;
  return get<any>(ctx.db, 'SELECT * FROM coupons WHERE code = ? AND active = 1', normalizeCouponCode(code));
}

/** Descuento sobre los productos (no sobre el envío), redondeado al peso. */
export function couponDiscount(coupon: { percent_off: number } | undefined, subtotalCents: number): number {
  if (!coupon) return 0;
  return Math.round((subtotalCents * coupon.percent_off) / 100 / 100) * 100;
}

export class ValidationError extends Error {
  constructor(public errors: string[]) {
    super(errors.join(' '));
  }
}

export function validateSearch(i: SearchInput): string[] {
  const e: string[] = [];
  if (!/^[A-Za-z]?\d{4}[A-Za-z]{0,3}$/.test((i.postalCode ?? '').trim())) e.push('Ingresá un código postal válido.');
  if (i.deliveryMethod !== 'envio' && i.deliveryMethod !== 'retiro') e.push('Elegí envío o retiro.');
  return e;
}

export function validateBuyer(i: BuyerInput, deliveryMethod: 'envio' | 'retiro'): string[] {
  const e: string[] = [];
  if (!i.fullName?.trim()) e.push('Ingresá tu nombre y apellido.');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(i.email ?? '')) e.push('Ingresá un correo válido.');
  if (!/^[0-9+()\s-]{6,20}$/.test(i.phone ?? '')) e.push('Ingresá un teléfono válido.');
  if (deliveryMethod === 'envio' && !i.streetAddress?.trim()) e.push('Ingresá el domicilio de entrega.');
  if (!i.privacyAcknowledged) e.push('Necesitamos que leas el aviso de privacidad.');
  return e;
}

/** Normaliza CP argentino: acepta "1425" o CPA "C1425ABC" y usa los 4 dígitos para cobertura. */
export function normalizePostalCode(pc: string): string {
  const m = pc.trim().toUpperCase().match(/(\d{4})/);
  return m ? m[1] : pc.trim();
}

/**
 * Crea el pedido a partir del carrito y arranca la búsqueda de comercio.
 * Solo usa carrito, CP, modalidad y cupón: no recibe ni guarda datos personales.
 * No se cobra nada en este paso.
 */
export async function createOrderFromCart(ctx: Ctx, cartId: string, input: SearchInput) {
  const errors = validateSearch(input);
  const cart = getCart(ctx, cartId);
  if (!cart.items.length) errors.push('El carrito está vacío.');
  const coupon = findCoupon(ctx, input.couponCode);
  if (input.couponCode?.trim() && !coupon) errors.push('El código de descuento no es válido.');
  const discount = couponDiscount(coupon, cart.subtotal);
  const origin = input.originCode?.trim() ? findOriginCode(ctx, input.originCode) : undefined;
  if (input.originCode?.trim() && !origin) errors.push('El código de quien te recomendó no existe.');
  if (errors.length) throw new ValidationError(errors);

  const now = ctx.clock.now().toISOString();
  const id = newId();
  const publicCode = newCode('CC');
  const token = newToken();
  const pc = normalizePostalCode(input.postalCode);
  const active = getActiveConfig(ctx);
  tx(ctx.db, () => {
    const loc = get<any>(ctx.db, 'SELECT locality FROM postal_codes WHERE code = ?', pc);
    run(
      ctx.db,
      `INSERT INTO orders (id, public_code, access_token, status, postal_code, locality, delivery_method, config_version_id,
                           subtotal_cents, coupon_code, origin, discount_cents, discount_funded_by,
                           payment_status, invoice_status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, publicCode, token, ORDER_STATUS.RECIBIDO, pc, loc?.locality ?? null, input.deliveryMethod, active.id,
      cart.subtotal, coupon?.code ?? null, coupon?.origin ?? 'directo', discount, coupon?.funded_by ?? null,
      PAYMENT_STATUS.NO_INICIADO, INVOICE_STATUS.NO_CORRESPONDE, now, now,
    );
    if (origin) run(ctx.db, 'UPDATE orders SET origin_code = ? WHERE id = ?', origin.code, id);
    for (const it of cart.items) {
      run(
        ctx.db,
        'INSERT INTO order_items (order_id, product_id, name_snapshot, presentation_snapshot, unit_price_cents, quantity) VALUES (?, ?, ?, ?, ?, ?)',
        id, it.id, it.name, it.presentation, it.price_cents, it.quantity,
      );
    }
    logEvent(ctx, id, 'pedido_creado', 'cliente', { cupon: coupon?.code ?? null, datos_personales: 'no solicitados todavía' }, null, ORDER_STATUS.RECIBIDO);
    transition(ctx, id, ORDER_STATUS.BUSCANDO_COMERCIO, 'sistema');
    run(ctx.db, 'DELETE FROM cart_items WHERE cart_id = ?', cartId);
  });
  await offerNext(ctx, id);
  return { id, publicCode, token };
}

/**
 * Pedido no concretado por envío: vuelve a intentar los mismos productos con retiro en local.
 * Crea un pedido nuevo (el anterior queda cancelado, sin cargo). Solo se ofrece si hay un
 * comercio que hoy puede prepararlo (ver pickupAlternativeAvailable).
 */
export async function retryAsPickup(ctx: Ctx, orderId: string) {
  const o = get<any>(ctx.db, 'SELECT * FROM orders WHERE id = ?', orderId);
  if (!o || o.status !== ORDER_STATUS.CANCELADO || o.delivery_method !== 'envio') throw new ValidationError(['Este pedido no se puede reintentar con retiro.']);
  const cartId = ensureCart(ctx);
  for (const it of all<any>(ctx.db, 'SELECT product_id, quantity FROM order_items WHERE order_id = ?', orderId)) {
    setCartItem(ctx, cartId, it.product_id, it.quantity, true);
  }
  const out = await createOrderFromCart(ctx, cartId, { postalCode: o.postal_code, deliveryMethod: 'retiro', couponCode: o.coupon_code ?? '', originCode: o.origin_code ?? '' });
  logEvent(ctx, orderId, 'reintento_con_retiro', 'cliente', { pedido_nuevo: out.publicCode });
  return out;
}

/**
 * Guarda los datos del comprador. Solo se permite con un comercio que ya aceptó el pedido:
 * antes de eso no se piden ni se guardan datos personales.
 */
export function saveBuyerDetails(ctx: Ctx, orderId: string, input: BuyerInput) {
  const order = get<any>(ctx.db, 'SELECT * FROM orders WHERE id = ?', orderId);
  if (!order) throw new PaymentFlowError('Pedido inexistente');
  if (order.status !== ORDER_STATUS.ACEPTADO_POR_COMERCIO || !order.assigned_merchant_id) {
    throw new PaymentFlowError('Tus datos se piden recién cuando un comercio acepta el pedido.');
  }
  const errors = validateBuyer(input, order.delivery_method);
  if (errors.length) throw new ValidationError(errors);
  const now = ctx.clock.now().toISOString();
  run(
    ctx.db,
    `INSERT INTO order_buyers (order_id, full_name, email, phone, document_number, street_address, address_notes,
                               marketing_consent, marketing_consent_at, privacy_notice_version)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(order_id) DO UPDATE SET full_name = excluded.full_name, email = excluded.email, phone = excluded.phone,
       document_number = excluded.document_number, street_address = excluded.street_address, address_notes = excluded.address_notes,
       marketing_consent = excluded.marketing_consent, marketing_consent_at = excluded.marketing_consent_at,
       privacy_notice_version = excluded.privacy_notice_version`,
    orderId, input.fullName.trim(), input.email.trim().toLowerCase(), input.phone.trim(), input.documentNumber?.trim() || null,
    order.delivery_method === 'envio' ? input.streetAddress!.trim() : null,
    order.delivery_method === 'envio' ? input.addressNotes?.trim() || null : null,
    input.marketingConsent ? 1 : 0, input.marketingConsent ? now : null, PRIVACY_NOTICE_VERSION,
  );
  logEvent(ctx, orderId, 'datos_comprador_cargados', 'cliente', { consentimiento_marketing: input.marketingConsent });
}

export function findOrderByToken(ctx: Ctx, publicCode: string, token: string) {
  const o = get<any>(ctx.db, 'SELECT * FROM orders WHERE public_code = ?', publicCode);
  if (!o || o.access_token !== token) return undefined;
  return o;
}

/** Vista del pedido para el comprador: sin intentos internos de asignación. */
export function customerOrderView(ctx: Ctx, orderId: string) {
  const order = get<any>(ctx.db, 'SELECT * FROM orders WHERE id = ?', orderId)!;
  const items = all<any>(ctx.db, 'SELECT * FROM order_items WHERE order_id = ?', orderId);
  const buyer = get<any>(ctx.db, 'SELECT * FROM order_buyers WHERE order_id = ?', orderId);
  const seller = order.assigned_merchant_id
    ? get<any>(
        ctx.db,
        `SELECT trade_name, legal_name, cuit, iva_condition, legal_address, contact_email, contact_phone, pickup_address, is_demo
           FROM merchants WHERE id = ?`,
        order.assigned_merchant_id,
      )
    : undefined;
  const invoice = get<any>(ctx.db, 'SELECT * FROM invoices WHERE order_id = ?', orderId);
  return { order, items, buyer, seller, invoice };
}

export class PaymentFlowError extends Error {}

/**
 * Último paso de compra. Solo es posible con comercio asignado y stock reservado.
 * La venta queda confirmada únicamente si el procesador confirma el pago.
 */
export const CONDITIONS_CHANGED_MESSAGE = 'Cambió el vendedor o alguna condición del pedido (precio, envío o plazo). Revisá los datos actualizados y confirmá de nuevo. No se cobró nada.';

export async function payAndConfirm(ctx: Ctx, orderId: string, termsAccepted: boolean, buyer?: BuyerInput, expectedConditions?: string) {
  const order = get<any>(ctx.db, 'SELECT * FROM orders WHERE id = ?', orderId);
  if (!order) throw new PaymentFlowError('Pedido inexistente');
  if (order.status !== ORDER_STATUS.ACEPTADO_POR_COMERCIO || !order.assigned_merchant_id) {
    throw new PaymentFlowError('El pedido todavía no tiene un comercio vendedor confirmado.');
  }
  // Lo que el comprador vio (vendedor, precio, envío, modalidad y plazo) tiene que coincidir con
  // lo que se va a cobrar. Si cambió algo, no se cobra: se le pide que revise y confirme de nuevo.
  if (expectedConditions !== undefined && expectedConditions !== conditionsKey(order)) {
    logEvent(ctx, orderId, 'condiciones_cambiaron_antes_de_cobrar', 'sistema', { vistas: expectedConditions, vigentes: conditionsKey(order) });
    throw new PaymentFlowError(CONDITIONS_CHANGED_MESSAGE);
  }
  if (!termsAccepted) throw new PaymentFlowError('Tenés que aceptar las condiciones de la compra.');
  if (Date.parse(order.reservation_expires_at) < ctx.clock.now().getTime()) {
    throw new PaymentFlowError('La reserva de stock venció. Volvé a iniciar la compra.');
  }
  if (buyer) saveBuyerDetails(ctx, orderId, buyer);
  if (!get(ctx.db, 'SELECT 1 FROM order_buyers WHERE order_id = ?', orderId)) {
    throw new PaymentFlowError('Faltan tus datos de contacto y entrega.');
  }
  if ([PAYMENT_STATUS.AUTORIZADO, PAYMENT_STATUS.CAPTURADO].includes(order.payment_status)) {
    throw new PaymentFlowError('El pago ya está en proceso.');
  }
  // Envío por operador: se vuelve a cotizar con el domicilio real antes de cobrar. El domicilio
  // va solo al operador; los comercios candidatos nunca lo vieron. Si cambia, se reconfirma.
  const requote = requoteShipping(ctx, order);
  if (requote) throw new PaymentFlowError(requote);

  const gw = ctx.payments;
  const record = (operation: string, result: string, reference?: string | null, detail?: string) =>
    run(
      ctx.db,
      'INSERT INTO payment_operations (order_id, provider, operation, result, reference, amount_cents, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      orderId, gw.name, operation, result, reference ?? null, order.total_cents, detail ?? null, ctx.clock.now().toISOString(),
    );

  if (gw.mode === 'demo_simulation') {
    // Demostración: sin procesador. No se autoriza ni se captura nada.
    if (!ctx.demoMode || !(gw instanceof DemoPaymentGateway)) throw new PaymentFlowError('La simulación de pagos solo existe en modo demo.');
    const sim = gw.simulateCheckout(order.total_cents);
    record('simulacion_demo', sim.result, null, sim.detail);
    if (sim.result === 'rejected') {
      run(ctx.db, 'UPDATE orders SET payment_status = ?, payment_provider = ?, updated_at = ? WHERE id = ?',
        PAYMENT_STATUS.RECHAZADO, gw.name, ctx.clock.now().toISOString(), orderId);
      return { ok: false as const, reason: 'rechazado', message: 'La demo simuló un pago no completado (total terminado en 13 centavos). No se cobró nada. Podés intentar nuevamente.' };
    }
    run(ctx.db, 'UPDATE orders SET payment_provider = ?, updated_at = ? WHERE id = ?', gw.name, ctx.clock.now().toISOString(), orderId);
    await completeDemoOrder(ctx, order);
    return { ok: true as const, demo: true as const };
  }
  if (gw.mode !== 'processor') {
    record('autorizar', 'unsupported', null, gw.customerNotice);
    run(ctx.db, 'UPDATE orders SET payment_status = ?, payment_provider = ?, updated_at = ? WHERE id = ?',
      PAYMENT_STATUS.INTEGRACION_PENDIENTE, gw.name, ctx.clock.now().toISOString(), orderId);
    return { ok: false as const, reason: 'integracion_pendiente', message: gw.customerNotice };
  }

  const auth = await gw.authorize({
    orderId,
    amountCents: order.total_cents,
    currency: STORE_CONFIG.currency,
    description: `Pedido ${order.public_code}`,
    sellerAccountRef: null,
  });
  record('autorizar', auth.result, auth.result === 'ok' ? auth.reference : null, auth.detail);

  if (auth.result === 'unsupported') {
    run(ctx.db, 'UPDATE orders SET payment_status = ?, payment_provider = ?, updated_at = ? WHERE id = ?',
      PAYMENT_STATUS.INTEGRACION_PENDIENTE, gw.name, ctx.clock.now().toISOString(), orderId);
    return { ok: false as const, reason: 'integracion_pendiente', message: gw.customerNotice };
  }
  if (auth.result === 'rejected') {
    run(ctx.db, 'UPDATE orders SET payment_status = ?, payment_provider = ?, updated_at = ? WHERE id = ?',
      PAYMENT_STATUS.RECHAZADO, gw.name, ctx.clock.now().toISOString(), orderId);
    return { ok: false as const, reason: 'rechazado', message: 'El pago fue rechazado. Podés intentar nuevamente.' };
  }

  run(ctx.db, 'UPDATE orders SET payment_status = ?, payment_provider = ?, payment_reference = ?, updated_at = ? WHERE id = ?',
    PAYMENT_STATUS.AUTORIZADO, gw.name, auth.reference, ctx.clock.now().toISOString(), orderId);

  // Antes de capturar, verificar que el pedido siga tomado por el comercio.
  const fresh = get<any>(ctx.db, 'SELECT status FROM orders WHERE id = ?', orderId)!;
  if (fresh.status !== ORDER_STATUS.ACEPTADO_POR_COMERCIO) {
    const v = await gw.voidAuthorization(auth.reference);
    record('anular', v.result, auth.reference, v.result === 'ok' ? v.detail : v.detail);
    run(ctx.db, 'UPDATE orders SET payment_status = ? WHERE id = ?',
      v.result === 'ok' ? PAYMENT_STATUS.ANULADO : PAYMENT_STATUS.DEVOLUCION_PENDIENTE, orderId);
    return { ok: false as const, reason: 'pedido_no_disponible', message: 'El pedido ya no está disponible. No se confirmó la compra.' };
  }

  const cap = await gw.capture(auth.reference, order.total_cents);
  record('capturar', cap.result, auth.reference, cap.result === 'ok' ? cap.detail : cap.detail);
  if (cap.result !== 'ok') {
    const v = await gw.voidAuthorization(auth.reference);
    record('anular', v.result, auth.reference, v.detail);
    run(ctx.db, 'UPDATE orders SET payment_status = ? WHERE id = ?',
      v.result === 'ok' ? PAYMENT_STATUS.ANULADO : PAYMENT_STATUS.DEVOLUCION_PENDIENTE, orderId);
    return { ok: false as const, reason: 'captura_fallida', message: 'No pudimos completar el pago. No se confirmó la compra.' };
  }

  await finalizeConfirmedOrder(ctx, order);
  return { ok: true as const };
}

function deliveryDue(ctx: Ctx, order: any, m: any) {
  const dueDays = order.delivery_method === 'envio' ? m.delivery_days_max + 2 /* margen por días hábiles */ : 0;
  return new Date(ctx.clock.now().getTime() + (dueDays * 24 + (order.delivery_method === 'retiro' ? m.pickup_ready_hours : 0)) * 3600_000).toISOString();
}

/** Confirma la venta. Solo se llama con la captura confirmada por el procesador. */
async function finalizeConfirmedOrder(ctx: Ctx, order: any) {
  const orderId: string = order.id;
  const nowIso = ctx.clock.now().toISOString();
  const m = get<any>(ctx.db, 'SELECT * FROM merchants WHERE id = ?', order.assigned_merchant_id)!;
  const due = deliveryDue(ctx, order, m);
  tx(ctx.db, () => {
    run(ctx.db, 'UPDATE orders SET payment_status = ? WHERE id = ?', PAYMENT_STATUS.CAPTURADO, orderId);
    snapshotCommission(ctx, orderId);
    // Consumir reservas: descuenta del inventario declarado del comercio.
    for (const r of all<any>(ctx.db, "SELECT * FROM stock_reservations WHERE order_id = ? AND status = 'activa'", orderId)) {
      run(ctx.db, 'UPDATE merchant_inventory SET quantity = MAX(quantity - ?, 0) WHERE merchant_id = ? AND product_id = ?', r.quantity, r.merchant_id, r.product_id);
    }
    run(ctx.db, "UPDATE stock_reservations SET status = 'consumida' WHERE order_id = ? AND status = 'activa'", orderId);
    run(
      ctx.db,
      'INSERT INTO invoices (order_id, merchant_id, status) VALUES (?, ?, ?) ON CONFLICT(order_id) DO NOTHING',
      orderId, order.assigned_merchant_id, INVOICE_STATUS.PENDIENTE_EMISION,
    );
    if (order.delivery_method === 'envio' && m.delivery_mode === 'tercerizada') {
      const sh = ctx.logistics.createShipment({ orderId, costCents: order.shipping_cents });
      run(
        ctx.db,
        'INSERT INTO shipments (order_id, provider, tracking_code, status, cost_cents, is_simulated, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        orderId, ctx.logistics.name, sh.result === 'ok' ? sh.trackingCode : null, sh.result === 'ok' ? 'creado' : 'pendiente_operador',
        order.shipping_cents, ctx.logistics.simulated ? 1 : 0, nowIso, nowIso,
      );
    }
    transition(ctx, orderId, ORDER_STATUS.CONFIRMADO, 'cliente', {
      confirmed_at: nowIso,
      delivery_due_at: due,
      delivery_code: newDeliveryCode(),
      invoice_status: INVOICE_STATUS.PENDIENTE_EMISION,
    });
  });
  await sendConfirmationEmail(ctx, orderId);
}

/**
 * Cierre del recorrido en la DEMO (sin procesador de pagos). No es una venta:
 *  - estado demo_completada (nunca "confirmado") e is_simulation = 1;
 *  - no se cobra, no se descuenta stock (la reserva se libera, no se consume);
 *  - no se habilita factura (no_corresponde);
 *  - el envío, si lo hay, queda marcado como simulado;
 *  - un único correo "demo completada" que lo dice explícitamente.
 */
async function completeDemoOrder(ctx: Ctx, order: any) {
  const orderId: string = order.id;
  const nowIso = ctx.clock.now().toISOString();
  const m = get<any>(ctx.db, 'SELECT * FROM merchants WHERE id = ?', order.assigned_merchant_id)!;
  tx(ctx.db, () => {
    run(ctx.db, 'UPDATE orders SET payment_status = ?, is_simulation = 1 WHERE id = ?', PAYMENT_STATUS.SIMULACION_DEMO, orderId);
    snapshotCommission(ctx, orderId);
    run(ctx.db, "UPDATE stock_reservations SET status = 'liberada' WHERE order_id = ? AND status = 'activa'", orderId);
    if (order.delivery_method === 'envio' && m.delivery_mode === 'tercerizada') {
      const sh = ctx.logistics.createShipment({ orderId, costCents: order.shipping_cents });
      run(
        ctx.db,
        'INSERT INTO shipments (order_id, provider, tracking_code, status, cost_cents, is_simulated, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)',
        orderId, ctx.logistics.name, sh.result === 'ok' ? sh.trackingCode : null, sh.result === 'ok' ? 'creado' : 'pendiente_operador',
        order.shipping_cents, nowIso, nowIso,
      );
    }
    transition(ctx, orderId, ORDER_STATUS.DEMO_COMPLETADA, 'cliente', {
      demo_completed_at: nowIso,
      delivery_due_at: deliveryDue(ctx, order, m),
      delivery_code: newDeliveryCode(),
      invoice_status: INVOICE_STATUS.NO_CORRESPONDE,
    }, { simulado: true, efectos: 'sin pago, sin consumo de stock, sin factura' });
  });
  const mail = demoCompletedEmailBody(ctx, orderId);
  await queueEmailOnce(ctx, { orderId }, 'demo_completada', mail.to, mail.subject, mail.body);
}

export function demoCompletedEmailBody(ctx: Ctx, orderId: string) {
  const { order, items, buyer, seller } = customerOrderView(ctx, orderId);
  const lines = items.map((i) => `- ${i.quantity} x ${i.name_snapshot} (${i.presentation_snapshot}): ${money(i.unit_price_cents * i.quantity)}`);
  return {
    to: buyer.email,
    subject: `CanCat [DEMO]: recorrido completado ${order.public_code} (no es una compra)`,
    body: `Hola ${buyer.full_name}:

[DEMO] Completaste el recorrido de compra de la demostración. ESTO NO ES UNA COMPRA:
- no se procesó ningún pago (no hay procesador de pagos conectado);
- no se descontó stock del comercio;
- no corresponde factura;
- el comercio es ficticio y el envío o retiro, si sigue, es simulado.

Así se vería el pedido:
Pedido: ${order.public_code}
${lines.join('\n')}
Subtotal: ${money(order.subtotal_cents)}
${order.discount_cents ? `Descuento cupón ${order.coupon_code}: -${money(order.discount_cents)}\n` : ''}Envío: ${money(order.shipping_cents)}
Total: ${money(order.total_cents)}

Vendedor (ficticio): ${seller.legal_name} ("${seller.trade_name}")
Entrega (simulada): ${order.delivery_estimate}

CanCat`,
  };
}

export function confirmationEmailBody(ctx: Ctx, orderId: string) {
  const { order, items, buyer, seller } = customerOrderView(ctx, orderId);
  const lines = items.map((i) => `- ${i.quantity} x ${i.name_snapshot} (${i.presentation_snapshot}): ${money(i.unit_price_cents * i.quantity)}`);
  const demo = seller?.is_demo ? '\n[DEMO] Comercio ficticio. Este pedido no es una compra real.\n' : '';
  return {
    to: buyer.email,
    subject: `CanCat: confirmamos tu pedido ${order.public_code}`,
    body: `Hola ${buyer.full_name}:
${demo}
Tu compra quedó confirmada.

Pedido: ${order.public_code}
${lines.join('\n')}
Subtotal: ${money(order.subtotal_cents)}
${order.discount_cents ? `Descuento cupón ${order.coupon_code}: -${money(order.discount_cents)}\n` : ''}Envío: ${money(order.shipping_cents)}
Total: ${money(order.total_cents)}
Pago: acreditado por ${order.payment_provider}, referencia ${order.payment_reference}

Vendedor: ${seller.legal_name} ("${seller.trade_name}")
CUIT ${seller.cuit} - ${seller.iva_condition}
Domicilio: ${seller.legal_address}
Contacto del vendedor: ${seller.contact_email} / ${seller.contact_phone}

Factura: la emite ${seller.legal_name} a tu nombre. Todavía no fue emitida; cuando el comercio la informe vas a poder verla en el seguimiento del pedido.

Entrega: ${order.delivery_estimate}

Atención: podés escribirnos desde ${STORE_CONFIG.support.webPath} citando el código ${order.public_code}. CanCat recibe tu consulta o reclamo y, si corresponde, la deriva al comercio vendedor.
Botón de arrepentimiento: tenés ${STORE_CONFIG.withdrawalDays} días corridos desde la entrega o la compra (lo que ocurra último) para revocar la compra desde /arrepentimiento, sin registrarte.

CanCat`,
  };
}

async function sendConfirmationEmail(ctx: Ctx, orderId: string) {
  const mail = confirmationEmailBody(ctx, orderId);
  await queueEmailOnce(ctx, { orderId }, 'confirmacion_pedido', mail.to, mail.subject, mail.body);
}

/** El cliente desiste antes del último paso (no hubo cobro). */
export function cancelBeforePayment(ctx: Ctx, orderId: string) {
  tx(ctx.db, () => {
    const o = get<any>(ctx.db, 'SELECT status, payment_status FROM orders WHERE id = ?', orderId)!;
    if (![ORDER_STATUS.BUSCANDO_COMERCIO, ORDER_STATUS.ACEPTADO_POR_COMERCIO].includes(o.status)) {
      throw new PaymentFlowError('El pedido ya no se puede cancelar desde acá. Usá el botón de arrepentimiento.');
    }
    if ([PAYMENT_STATUS.AUTORIZADO, PAYMENT_STATUS.CAPTURADO].includes(o.payment_status)) {
      throw new PaymentFlowError('El pago está en proceso.');
    }
    run(ctx.db, "UPDATE assignment_attempts SET outcome = 'anulado', responded_at = ?, reason = 'Cancelado por el cliente' WHERE order_id = ? AND outcome = 'pendiente'",
      ctx.clock.now().toISOString(), orderId);
    releaseReservations(ctx, orderId);
    transition(ctx, orderId, ORDER_STATUS.CANCELADO, 'cliente', { cancel_reason: CANCEL_REASON.CLIENTE_CANCELO, cancel_reason_code: 'cancelacion_comprador' });
  });
}

// ---------- Portal del comercio ----------

const BUYER_VISIBLE_STATUSES = [ORDER_STATUS.CONFIRMADO, ORDER_STATUS.DEMO_COMPLETADA, ORDER_STATUS.ENVIADO, ORDER_STATUS.LISTO_PARA_RETIRO, ORDER_STATUS.ENTREGADO, ORDER_STATUS.ARREPENTIMIENTO_SOLICITADO];

/**
 * Lo que ve un comercio CANDIDATO: productos, cantidades, zona y modalidad. Sin datos personales.
 */
export function pendingOffersForMerchant(ctx: Ctx, merchantId: string) {
  const offers = all<any>(
    ctx.db,
    `SELECT a.id attempt_id, a.deadline_at, o.postal_code, o.locality, o.delivery_method
       FROM assignment_attempts a JOIN orders o ON o.id = a.order_id
      WHERE a.merchant_id = ? AND a.outcome = 'pendiente' ORDER BY a.deadline_at`,
    merchantId,
  );
  return offers.map((of) => ({
    ...of,
    items: all<any>(
      ctx.db,
      `SELECT i.name_snapshot, i.presentation_snapshot, i.quantity, p.sku FROM order_items i
         JOIN products p ON p.id = i.product_id
         JOIN assignment_attempts a ON a.order_id = i.order_id WHERE a.id = ?`,
      of.attempt_id,
    ),
  }));
}

/**
 * Pedido visto por el comercio ASIGNADO. Los datos del comprador solo se revelan una vez
 * confirmada la compra y se registra cada revelación.
 */
export function merchantOrderView(ctx: Ctx, merchantId: string, orderId: string) {
  const order = get<any>(ctx.db, 'SELECT * FROM orders WHERE id = ? AND assigned_merchant_id = ?', orderId, merchantId);
  if (!order) return undefined;
  const items = all<any>(ctx.db, 'SELECT * FROM order_items WHERE order_id = ?', orderId);
  let buyer: any = undefined;
  if (BUYER_VISIBLE_STATUSES.includes(order.status)) {
    const b = get<any>(ctx.db, 'SELECT * FROM order_buyers WHERE order_id = ?', orderId)!;
    // El correo del comprador es de CanCat: nunca se comparte con el comercio (ni candidato ni
    // vendedor). Las comunicaciones del pedido las envía CanCat. Si algún día hiciera falta
    // compartirlo para concretar la venta, es una decisión pendiente: no se habilita acá.
    // El consentimiento de promociones tampoco sale de CanCat: para el comercio no es información
    // operativa, así que no forma parte de esta vista.
    buyer = {
      full_name: b.full_name,
      phone: b.phone,
      document_number: b.document_number,
      street_address: order.delivery_method === 'envio' ? b.street_address : null,
      address_notes: order.delivery_method === 'envio' ? b.address_notes : null,
    };
    const fields = Object.keys(buyer).filter((k) => buyer[k] !== null).join(',');
    if (!get(ctx.db, 'SELECT 1 FROM buyer_data_disclosures WHERE order_id = ? AND merchant_id = ?', orderId, merchantId)) {
      run(
        ctx.db,
        'INSERT INTO buyer_data_disclosures (order_id, merchant_id, fields, purpose, disclosed_at) VALUES (?, ?, ?, ?, ?)',
        orderId, merchantId, fields, order.is_simulation ? 'demo (simulado): recorrido sin venta real' : 'venta, facturación y entrega del pedido', ctx.clock.now().toISOString(),
      );
      run(ctx.db, 'UPDATE orders SET buyer_shared_at = ? WHERE id = ?', ctx.clock.now().toISOString(), orderId);
    }
  }
  const invoice = get<any>(ctx.db, 'SELECT * FROM invoices WHERE order_id = ?', orderId);
  return { order, items, buyer, invoice };
}

export function merchantOrders(ctx: Ctx, merchantId: string) {
  return all<any>(
    ctx.db,
    `SELECT id, public_code, status, delivery_method, total_cents, invoice_status, confirmed_at, is_simulation, updated_at
       FROM orders WHERE assigned_merchant_id = ? ORDER BY created_at DESC LIMIT 100`,
    merchantId,
  );
}

/**
 * Condiciones que el comprador vio antes de pagar: vendedor, importes, modalidad y plazo.
 * Si cambian entre que se muestran y el cobro, hay que volver a confirmarlas.
 */
/**
 * Recotiza el envío tercerizado con el domicilio del comprador. Devuelve un mensaje si no se
 * puede cobrar todavía (cambió el costo o no hay cotización confiable), o null si sigue igual.
 */
export function requoteShipping(ctx: Ctx, order: any): string | null {
  if (order.delivery_method !== 'envio' || !order.assigned_merchant_id) return null;
  const m = get<any>(ctx.db, 'SELECT * FROM merchants WHERE id = ?', order.assigned_merchant_id);
  if (!m || m.delivery_mode !== 'tercerizada') return null;
  const addr = get<any>(ctx.db, 'SELECT street_address FROM order_buyers WHERE order_id = ?', order.id)?.street_address ?? null;
  const pc = get<any>(ctx.db, 'SELECT * FROM postal_codes WHERE code = ?', order.postal_code);
  const items = all<any>(ctx.db, 'SELECT product_id, quantity FROM order_items WHERE order_id = ?', order.id);
  const q = logisticsFor(ctx, m, order, pc, items, addr);
  if (!q.ok) {
    logEvent(ctx, order.id, 'envio_sin_cotizacion_confiable', 'sistema', { detalle: q.detail });
    return 'No pudimos confirmar el costo de envío a tu domicilio, así que no cobramos nada. Podés cancelar este pedido y elegir retiro en local.';
  }
  if (q.costCents === order.shipping_cents) return null;
  const total = order.subtotal_cents - order.discount_cents + q.costCents;
  run(ctx.db, 'UPDATE orders SET shipping_cents = ?, total_cents = ?, updated_at = ? WHERE id = ?', q.costCents, total, ctx.clock.now().toISOString(), order.id);
  logEvent(ctx, order.id, 'envio_recotizado', 'sistema', { antes: order.shipping_cents, ahora: q.costCents });
  return CONDITIONS_CHANGED_MESSAGE;
}

export function conditionsKey(o: any): string {
  return [o.assigned_merchant_id ?? '', o.subtotal_cents, o.discount_cents, o.shipping_cents ?? '', o.total_cents ?? '', o.delivery_method, o.delivery_estimate ?? ''].join('|');
}

/**
 * Pedido cobrado que el vendedor no puede cumplir: no se reasigna en silencio. Se abre un caso
 * de atención para que CanCat gestione con el comprador (reintegro o alternativa).
 */
export async function escalatePaidCancellation(ctx: Ctx, orderId: string) {
  const o = get<any>(ctx.db, `SELECT o.*, b.full_name, b.email FROM orders o LEFT JOIN order_buyers b ON b.order_id = o.id WHERE o.id = ?`, orderId);
  if (!o || o.payment_status !== PAYMENT_STATUS.DEVOLUCION_PENDIENTE || !o.email) return null;
  if (get(ctx.db, "SELECT 1 FROM order_events WHERE order_id = ? AND type = 'derivado_a_soporte'", orderId)) return null;
  const { createTicket } = await import('./customer-care.js');
  const t = await createTicket(ctx, { kind: 'reclamo', orderCode: o.public_code, fullName: o.full_name, email: o.email,
    message: 'Caso interno: el vendedor canceló un pedido ya cobrado. Contactar al comprador para reintegro o alternativa (no se reasignó automáticamente).' });
  logEvent(ctx, orderId, 'derivado_a_soporte', 'sistema', { motivo: 'cancelacion_del_vendedor_con_cobro', ticket: (t as any).code ?? null });
  return t;
}

export function merchantUpdateFulfillment(
  ctx: Ctx,
  merchantId: string,
  orderId: string,
  action: 'enviado' | 'listo_para_retiro' | 'entregado' | 'cancelar',
  note?: string,
  reasonCode?: string,
  deliveryCode?: string,
) {
  // Una cancelación del comercio exige un motivo estructurado (se valida antes de cambiar nada).
  if (action === 'cancelar') resolveReason(ctx, 'cancelacion', reasonCode ?? '', note, { byMerchant: true });
  // El código se valida fuera de la transacción para que los intentos fallidos queden registrados.
  let verified = false;
  if (action === 'entregado') {
    const pre = get<any>(ctx.db, 'SELECT * FROM orders WHERE id = ? AND assigned_merchant_id = ?', orderId, merchantId);
    if (!pre) throw new PaymentFlowError('Pedido inexistente');
    verified = checkDeliveryCode(ctx, pre, deliveryCode, `comercio:${merchantId}`);
  }
  let reassign = false;
  tx(ctx.db, () => {
    const o = get<any>(ctx.db, 'SELECT * FROM orders WHERE id = ? AND assigned_merchant_id = ?', orderId, merchantId);
    if (!o) throw new PaymentFlowError('Pedido inexistente');
    const actor = `comercio:${merchantId}`;
    // En un recorrido de demo, cada paso posterior queda registrado como simulado.
    const sim = o.is_simulation ? { simulado: true } : {};
    if (action === 'enviado') {
      if (o.delivery_method !== 'envio') throw new PaymentFlowError('El pedido es para retiro.');
      transition(ctx, orderId, ORDER_STATUS.ENVIADO, actor, {}, { nota: note ?? null, ...sim });
      const sh = get<any>(ctx.db, 'SELECT * FROM shipments WHERE order_id = ?', orderId);
      if (sh && sh.status === 'creado') {
        const now = ctx.clock.now().toISOString();
        run(ctx.db, "UPDATE shipments SET status = 'retirado', updated_at = ? WHERE order_id = ?", now, orderId);
        run(ctx.db, 'INSERT INTO shipment_events (order_id, status, detail, created_at) VALUES (?, ?, ?, ?)', orderId, 'retirado', sh.is_simulated ? 'Retiro simulado (demo)' : 'Retirado por el operador', now);
      }
    } else if (action === 'listo_para_retiro') {
      if (o.delivery_method !== 'retiro') throw new PaymentFlowError('El pedido es con envío.');
      transition(ctx, orderId, ORDER_STATUS.LISTO_PARA_RETIRO, actor, {}, { nota: note ?? null, ...sim });
    } else if (action === 'entregado') {
      // La entrega la confirma el código que el comprador le dicta a quien entrega.
      transition(ctx, orderId, ORDER_STATUS.ENTREGADO, actor, {
        delivered_at: ctx.clock.now().toISOString(),
        delivery_verified_by: verified ? 'codigo_comprador' : null,
      }, { nota: note ?? null, verificacion: verified ? 'codigo_comprador' : 'sin_codigo', ...sim });
    } else if (o.status === ORDER_STATUS.ACEPTADO_POR_COMERCIO && ![PAYMENT_STATUS.AUTORIZADO, PAYMENT_STATUS.CAPTURADO].includes(o.payment_status)) {
      // Aceptó pero no puede cumplir y todavía no se cobró: se libera el stock y se vuelve a
      // buscar vendedor. El comprador tendrá que revisar y confirmar las condiciones nuevas.
      registerIssue(ctx, { orderId, kind: 'cancelacion', reasonCode: reasonCode!, detail: note, by: actor, byMerchant: true });
      releaseReservations(ctx, orderId);
      transition(ctx, orderId, ORDER_STATUS.BUSCANDO_COMERCIO, actor, {
        assigned_merchant_id: null, shipping_cents: null, total_cents: null, delivery_estimate: null,
        reservation_expires_at: null, assignment_started_at: ctx.clock.now().toISOString(),
      }, { nota: note ?? null, motivo: reasonCode, reasignacion: 'antes_de_cobrar', ...sim });
      reassign = true;
    } else {
      // Cancelación por el comercio después de confirmada: devolución a gestionar (no se simula
      // ningún reintegro). Cuenta en su puntaje solo si el motivo es responsabilidad del comercio;
      // si declara otra causa (comprador, logística, fuerza mayor) no se le atribuye y CanCat lo revisa.
      transition(ctx, orderId, ORDER_STATUS.CANCELADO, actor, {
        cancel_reason: CANCEL_REASON.COMERCIO_CANCELO,
        cancel_reason_code: reasonCode,
        payment_status: o.payment_status === PAYMENT_STATUS.CAPTURADO ? PAYMENT_STATUS.DEVOLUCION_PENDIENTE : o.payment_status,
      }, { nota: note ?? null, motivo: reasonCode, ...sim });
      registerIssue(ctx, { orderId, kind: 'cancelacion', reasonCode: reasonCode!, detail: note, by: actor, byMerchant: true });
    }
  });
  const after = get<any>(ctx.db, 'SELECT payment_status FROM orders WHERE id = ?', orderId);
  /** reassign: hay que buscar otro vendedor (sin cobro). escalate: cobrado, derivar a soporte. */
  return { reassign, escalate: action === 'cancelar' && after?.payment_status === PAYMENT_STATUS.DEVOLUCION_PENDIENTE };
}

export function merchantReportInvoice(ctx: Ctx, merchantId: string, orderId: string, type: string, number: string) {
  const o = get<any>(ctx.db, 'SELECT * FROM orders WHERE id = ? AND assigned_merchant_id = ?', orderId, merchantId);
  if (!o) throw new PaymentFlowError('Pedido inexistente');
  if (o.is_simulation) throw new PaymentFlowError('Pedido de demostración: no corresponde factura.');
  if (!/^[A-Z]$/.test(type) || !/^\d{4,5}-\d{8}$/.test(number)) {
    throw new PaymentFlowError('Tipo (A/B/C) y número (PPPPP-NNNNNNNN) inválidos.');
  }
  const now = ctx.clock.now().toISOString();
  run(
    ctx.db,
    'UPDATE invoices SET status = ?, invoice_type = ?, invoice_number = ?, informed_at = ?, verified = 0, note = ? WHERE order_id = ?',
    INVOICE_STATUS.INFORMADA_POR_COMERCIO, type, number, now, 'Informada por el comercio; no verificada por CanCat.', orderId,
  );
  run(ctx.db, 'UPDATE orders SET invoice_status = ?, updated_at = ? WHERE id = ?', INVOICE_STATUS.INFORMADA_POR_COMERCIO, now, orderId);
  logEvent(ctx, orderId, 'factura_informada', `comercio:${merchantId}`, { tipo: type, numero: number });
}

export function updateInventory(ctx: Ctx, merchantId: string, productId: string, quantity: number, offered: boolean) {
  if (!Number.isInteger(quantity) || quantity < 0) throw new PaymentFlowError('Cantidad inválida');
  run(
    ctx.db,
    `INSERT INTO merchant_inventory (merchant_id, product_id, quantity, offered, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(merchant_id, product_id) DO UPDATE SET quantity = excluded.quantity, offered = excluded.offered, updated_at = excluded.updated_at`,
    merchantId, productId, quantity, offered ? 1 : 0, ctx.clock.now().toISOString(),
  );
}

// ---------- Pedido sin comercio: aviso opcional de alternativa ----------

/** Solo se ofrece con un proveedor de correo verificado. Sin él, no se guarda el correo ni se simula el aviso. */
export function alternativeNoticeAvailable(ctx: Ctx): boolean {
  return ctx.mailer.verified === true;
}

export function alternativeNoticeRequest(ctx: Ctx, orderId: string) {
  return get<any>(ctx.db, 'SELECT * FROM alternative_notice_requests WHERE order_id = ?', orderId);
}

/**
 * El comprador deja, si quiere, un correo para UN único aviso si aparece una alternativa.
 * No se comparte con comercios. Solo para pedidos cancelados por falta de comercio.
 */
export function requestAlternativeNotice(ctx: Ctx, orderId: string, email: string) {
  const o = get<any>(ctx.db, 'SELECT * FROM orders WHERE id = ?', orderId);
  if (!o || o.status !== ORDER_STATUS.CANCELADO || o.cancel_reason !== CANCEL_REASON.SIN_COMERCIO) {
    return { ok: false as const, message: 'Este aviso solo existe para pedidos que no encontraron comercio.' };
  }
  if (!alternativeNoticeAvailable(ctx)) {
    return { ok: false as const, message: 'El aviso por correo no está disponible: la tienda todavía no tiene un servicio de correo verificado. No guardamos tu correo.' };
  }
  const clean = email.trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(clean)) return { ok: false as const, message: 'Ingresá un correo válido.' };
  run(ctx.db, 'INSERT OR IGNORE INTO alternative_notice_requests (order_id, email, created_at) VALUES (?, ?, ?)', orderId, clean, ctx.clock.now().toISOString());
  logEvent(ctx, orderId, 'aviso_alternativa_solicitado', 'cliente', {});
  return { ok: true as const };
}

/** CanCat envía el único aviso cuando identifica una alternativa. Nunca sin proveedor verificado. */
export async function notifyAlternative(ctx: Ctx, orderId: string, actor = 'cancat') {
  if (!alternativeNoticeAvailable(ctx)) return { ok: false as const, message: 'No hay un servicio de correo verificado: el aviso no se envía.' };
  const req = alternativeNoticeRequest(ctx, orderId);
  if (!req) return { ok: false as const, message: 'El comprador no pidió aviso.' };
  if (req.notified_at) return { ok: false as const, message: 'El aviso ya se envió.' };
  const o = get<any>(ctx.db, 'SELECT public_code FROM orders WHERE id = ?', orderId)!;
  await queueEmailOnce(
    ctx, { orderId }, 'alternativa_disponible', req.email,
    `CanCat: puede haber disponibilidad para tu pedido ${o.public_code}`,
    `Hola:\n\nNos pediste que te avisáramos si aparecía una alternativa para tu pedido ${o.public_code}, que no pudo concretarse. Puede que ahora un comercio de nuestra red tenga disponibilidad en tu zona. Si te interesa, armá el pedido de nuevo en la tienda: no reservamos nada ni se hizo ningún cargo.\n\nEste es el único aviso que te enviamos por ese pedido.\n\nCanCat`,
  );
  run(ctx.db, 'UPDATE alternative_notice_requests SET notified_at = ? WHERE order_id = ?', ctx.clock.now().toISOString(), orderId);
  logEvent(ctx, orderId, 'aviso_alternativa_enviado', actor, {});
  return { ok: true as const };
}
