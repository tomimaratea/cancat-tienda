import { Router, Request, Response } from 'express';
import { STORE_CONFIG } from '../../config/defaults.js';
import { Ctx } from '../../context.js';
import { all, get } from '../../db/index.js';
import { ORDER_STATUS, STATUS_LABEL } from '../../domain/states.js';
import { money } from '../../services/core.js';
import {
  cancelBeforePayment, createOrderFromCart, customerOrderView, ensureCart, findOrderByToken, getCart,
  payAndConfirm, PaymentFlowError, setCartItem, ValidationError,
} from '../../services/orders.js';
import { errorsBox, fmtDate, html, layout, raw, Raw } from '../html.js';
import { cookies, setCookie } from '../cookies.js';

export function storeRoutes(ctx: Ctx): Router {
  const r = Router();
  const cartCount = (req: Request) => {
    const id = cookies(req).cart;
    return id ? getCart(ctx, id).items.reduce((a: number, i: any) => a + i.quantity, 0) : 0;
  };
  const page = (req: Request, title: string, body: Raw, extra: { refreshSeconds?: number } = {}) =>
    layout({ title, demo: ctx.demoMode, cartCount: cartCount(req), section: 'tienda', ...extra }, body);

  r.get('/', (req, res) => {
    const products = all<any>(ctx.db, 'SELECT * FROM products WHERE active = 1 ORDER BY category, name');
    res.send(page(req, 'Tienda', html`
      <h1>Productos CanCat para tu perro y tu gato</h1>
      <p class="muted">Comprás en CanCat y te vende y entrega un comercio asociado cercano a tu domicilio. Antes de confirmar vas a ver quién es el vendedor, el precio final y el plazo de entrega.</p>
      ${ctx.demoMode ? html`<p class="small notice">Productos, códigos y fotos tomados de cancat.com.ar. <strong>Los precios son de referencia para la demo</strong>: el sitio de CanCat no publica precios al público.</p>` : ''}
      <div class="grid">${products.map((p) => html`
        <div class="card product">
          ${productImage(p)}
          <div class="small muted">${p.category ?? speciesLabel(p.species)} · ${speciesLabel(p.species)} · ${p.presentation}</div>
          <h3><a href="/producto/${p.id}">${p.name}</a></h3>
          <div class="price">${money(p.price_cents)}</div>
          <form method="post" action="/carrito/agregar">
            <input type="hidden" name="productId" value="${p.id}">
            <label for="q-${p.id}">Cantidad</label>
            <input id="q-${p.id}" type="number" name="quantity" min="1" max="99" value="1">
            <p><button>Agregar al carrito</button></p>
          </form>
        </div>`)}
      </div>`));
  });

  r.get('/producto/:id', (req, res) => {
    const p = get<any>(ctx.db, 'SELECT * FROM products WHERE id = ? AND active = 1', req.params.id);
    if (!p) return res.status(404).send(page(req, 'No encontrado', html`<h1>Producto no encontrado</h1>`));
    res.send(page(req, p.name, html`
      <p><a href="/">← Catálogo</a></p>
      <div class="card">
        ${productImage(p, true)}
        <h1>${p.name}</h1>
        <p>${p.description}</p>
        <table><tr><th>Presentación</th><td>${p.presentation}</td></tr>
        <tr><th>Código</th><td>${p.sku}</td></tr>
        ${p.category ? html`<tr><th>Categoría</th><td>${p.category} · ${speciesLabel(p.species)}</td></tr>` : ''}
        ${p.source_url ? html`<tr><th>Ficha del fabricante</th><td><a href="${p.source_url}" rel="noopener" target="_blank">cancat.com.ar</a></td></tr>` : ''}
        <tr><th>Precio</th><td class="price">${money(p.price_cents)} <span class="small muted">IVA incluido. El costo de envío se informa antes de pagar.</span></td></tr>
        <tr><th>Garantía</th><td>${p.warranty}</td></tr></table>
        <form method="post" action="/carrito/agregar"><input type="hidden" name="productId" value="${p.id}">
          <label for="q">Cantidad</label><input id="q" type="number" name="quantity" min="1" max="99" value="1">
          <p><button>Agregar al carrito</button></p></form>
      </div>`));
  });

  r.post('/carrito/agregar', (req, res) => {
    const id = ensureCart(ctx, cookies(req).cart);
    setCookie(res, 'cart', id);
    try {
      setCartItem(ctx, id, String(req.body.productId), Number(req.body.quantity) || 1, true);
    } catch {
      return res.status(400).send(page(req, 'Error', html`<p>Producto inválido.</p>`));
    }
    res.redirect(303, '/carrito');
  });

  r.post('/carrito/actualizar', (req, res) => {
    const id = cookies(req).cart;
    if (id) {
      try {
        setCartItem(ctx, id, String(req.body.productId), Number(req.body.quantity));
      } catch { /* producto inválido: se ignora */ }
    }
    res.redirect(303, '/carrito');
  });

  r.get('/carrito', (req, res) => {
    const cart = getCart(ctx, cookies(req).cart);
    res.send(page(req, 'Carrito', html`
      <h1>Carrito</h1>
      ${cart.items.length === 0 ? html`<p>Tu carrito está vacío. <a href="/">Ver catálogo</a></p>` : html`
      <div class="tablewrap"><table><thead><tr><th>Producto</th><th>Precio unitario</th><th>Cantidad</th><th>Subtotal</th></tr></thead><tbody>
      ${cart.items.map((i: any) => html`<tr><td>${i.name}<br><span class="small muted">${i.presentation}</span></td><td>${money(i.price_cents)}</td>
        <td><form method="post" action="/carrito/actualizar" style="display:flex;gap:6px"><input type="hidden" name="productId" value="${i.id}">
        <input aria-label="Cantidad" type="number" name="quantity" min="0" max="99" value="${i.quantity}" style="width:80px"><button class="secondary">Actualizar</button></form></td>
        <td>${money(i.line_cents)}</td></tr>`)}
      </tbody></table></div>
      <p class="price">Subtotal: ${money(cart.subtotal)}</p>
      <p class="muted small">El costo y el plazo de entrega dependen del comercio que tome tu pedido y se informan antes de pagar.</p>
      <p><a class="btn" href="/checkout">Continuar</a></p>`}`));
  });

  const checkoutForm = (req: Request, values: any = {}, errors?: string[]) => {
    const cart = getCart(ctx, cookies(req).cart);
    return page(req, 'Datos de entrega', html`
      <h1>Datos de entrega</h1>
      ${errorsBox(errors)}
      <div class="two"><form method="post" action="/checkout" class="card">
        <label for="deliveryMethod">Modalidad</label>
        <select id="deliveryMethod" name="deliveryMethod">
          <option value="envio" ${raw(values.deliveryMethod !== 'retiro' ? 'selected' : '')}>Envío a domicilio</option>
          <option value="retiro" ${raw(values.deliveryMethod === 'retiro' ? 'selected' : '')}>Retiro en el comercio</option>
        </select>
        <label for="postalCode">Código postal</label><input id="postalCode" name="postalCode" required value="${values.postalCode ?? ''}" autocomplete="postal-code">
        <label for="streetAddress">Domicilio de entrega (calle, número, piso, depto.)</label><input id="streetAddress" name="streetAddress" value="${values.streetAddress ?? ''}" autocomplete="street-address">
        <label for="addressNotes">Indicaciones para la entrega (opcional)</label><input id="addressNotes" name="addressNotes" value="${values.addressNotes ?? ''}">
        <label for="fullName">Nombre y apellido</label><input id="fullName" name="fullName" required value="${values.fullName ?? ''}" autocomplete="name">
        <label for="email">Correo electrónico</label><input id="email" name="email" type="email" required value="${values.email ?? ''}" autocomplete="email">
        <label for="phone">Teléfono</label><input id="phone" name="phone" required value="${values.phone ?? ''}" autocomplete="tel">
        <label for="documentNumber">DNI o CUIT (opcional, para la factura)</label><input id="documentNumber" name="documentNumber" value="${values.documentNumber ?? ''}">
        <label for="couponCode">Código de descuento (opcional)</label><input id="couponCode" name="couponCode" value="${values.couponCode ?? ''}" placeholder="Ej.: El Cantón">
        <label class="inline"><input type="checkbox" name="privacyAcknowledged" value="1" ${raw(values.privacyAcknowledged ? 'checked' : '')}>
          <span>Leí el <a href="/legales/privacidad" target="_blank">aviso de privacidad</a>. Entiendo que mis datos se comparten solo con el comercio que acepte vender mi pedido, para venderlo, facturarlo y entregarlo.</span></label>
        <label class="inline"><input type="checkbox" name="marketingConsent" value="1" ${raw(values.marketingConsent ? 'checked' : '')}>
          <span>(Opcional) Acepto que el comercio vendedor me envíe promociones propias. Puedo retirar este consentimiento cuando quiera. No es necesario para comprar.</span></label>
        <p><button>Buscar disponibilidad</button></p>
        <p class="small muted">Todavía no se cobra nada. Primero confirmamos qué comercio puede venderte y entregarte el pedido, y te mostramos sus datos y el precio final.</p>
      </form>
      <div class="card"><h2>Tu pedido</h2>${cart.items.map((i: any) => html`<p>${i.quantity} × ${i.name} (${i.presentation})<br><strong>${money(i.line_cents)}</strong></p>`)}
      <p class="price">Subtotal ${money(cart.subtotal)}</p></div></div>`);
  };

  r.get('/checkout', (req, res) => {
    if (!getCart(ctx, cookies(req).cart).items.length) return res.redirect(303, '/carrito');
    res.send(checkoutForm(req));
  });

  r.post('/checkout', async (req, res, next) => {
    const b = req.body;
    const input = {
      fullName: String(b.fullName ?? ''), email: String(b.email ?? ''), phone: String(b.phone ?? ''),
      documentNumber: String(b.documentNumber ?? ''), postalCode: String(b.postalCode ?? ''),
      streetAddress: String(b.streetAddress ?? ''), addressNotes: String(b.addressNotes ?? ''),
      deliveryMethod: b.deliveryMethod === 'retiro' ? 'retiro' as const : 'envio' as const,
      couponCode: String(b.couponCode ?? ''),
      marketingConsent: b.marketingConsent === '1', privacyAcknowledged: b.privacyAcknowledged === '1',
    };
    try {
      const cartId = cookies(req).cart;
      if (!cartId) return res.redirect(303, '/carrito');
      const o = await createOrderFromCart(ctx, cartId, input);
      res.redirect(303, `/pedido/${o.publicCode}?t=${o.token}`);
    } catch (e) {
      if (e instanceof ValidationError) return res.status(400).send(checkoutForm(req, input, e.errors));
      next(e);
    }
  });

  const loadOrder = (req: Request, res: Response) => {
    const token = String(req.query.t ?? req.body?.t ?? '');
    const o = findOrderByToken(ctx, String(req.params.code), token);
    if (!o) {
      res.status(404).send(page(req, 'Pedido', html`<h1>Pedido no encontrado</h1><p>Revisá el enlace que te dimos al iniciar la compra.</p>`));
      return undefined;
    }
    return { o, token };
  };

  r.get('/pedido/:code', (req, res) => {
    const l = loadOrder(req, res);
    if (!l) return;
    res.send(orderPage(req, l.o.id, l.token, req.query.msg ? [String(req.query.msg)] : undefined));
  });

  r.post('/pedido/:code/pagar', async (req, res, next) => {
    const l = loadOrder(req, res);
    if (!l) return;
    try {
      const out = await payAndConfirm(ctx, l.o.id, req.body.termsAccepted === '1');
      const q = out.ok ? '' : `&msg=${encodeURIComponent(out.message)}`;
      res.redirect(303, `/pedido/${l.o.public_code}?t=${l.token}${q}`);
    } catch (e) {
      if (e instanceof PaymentFlowError) return res.redirect(303, `/pedido/${l.o.public_code}?t=${l.token}&msg=${encodeURIComponent(e.message)}`);
      next(e);
    }
  });

  r.post('/pedido/:code/cancelar', (req, res) => {
    const l = loadOrder(req, res);
    if (!l) return;
    try {
      cancelBeforePayment(ctx, l.o.id);
      res.redirect(303, `/pedido/${l.o.public_code}?t=${l.token}`);
    } catch (e: any) {
      res.redirect(303, `/pedido/${l.o.public_code}?t=${l.token}&msg=${encodeURIComponent(e.message)}`);
    }
  });

  function orderPage(req: Request, orderId: string, token: string, errors?: string[]) {
    const { order, items, buyer, seller, invoice } = customerOrderView(ctx, orderId);
    const itemsTable = html`<div class="tablewrap"><table><thead><tr><th>Producto</th><th>Cantidad</th><th>Precio unitario</th><th>Subtotal</th></tr></thead><tbody>
      ${items.map((i: any) => html`<tr><td>${i.name_snapshot}<br><span class="small muted">${i.presentation_snapshot}</span></td><td>${i.quantity}</td><td>${money(i.unit_price_cents)}</td><td>${money(i.unit_price_cents * i.quantity)}</td></tr>`)}
      </tbody></table></div>`;
    const sellerBox = seller ? html`<div class="card"><h2>Vendedor</h2>
      ${seller.is_demo ? html`<p class="warn small"><strong>Comercio ficticio de demostración.</strong></p>` : ''}
      <p><strong>${seller.legal_name}</strong> (${seller.trade_name})<br>CUIT: ${seller.cuit} · ${seller.iva_condition}<br>Domicilio: ${seller.legal_address}<br>
      Contacto: ${seller.contact_email} · ${seller.contact_phone}</p>
      <p class="small muted">${seller.legal_name} es quien te vende, factura y entrega este pedido. CanCat opera la tienda y recibe tus consultas y reclamos en <a href="/ayuda">Atención al cliente</a>.</p></div>` : '';
    const header = html`<p class="muted">Pedido <strong>${order.public_code}</strong> · ${STATUS_LABEL[order.status as keyof typeof STATUS_LABEL]}</p>`;
    const S = ORDER_STATUS;

    if (order.status === S.BUSCANDO_COMERCIO || order.status === S.RECIBIDO) {
      return page(req, 'Confirmando disponibilidad', html`${header}
        <h1>Estamos confirmando disponibilidad</h1>
        <p>Estamos verificando con un comercio de nuestra red cercano a tu domicilio que tenga los productos y pueda entregarlos. Esta página se actualiza sola.</p>
        <p class="muted">Todavía no se cobró nada. Cuando un comercio confirme, vas a ver sus datos, el precio final y el plazo de entrega antes de pagar.</p>
        ${itemsTable}
        <form method="post" action="/pedido/${order.public_code}/cancelar"><input type="hidden" name="t" value="${token}"><p><button class="secondary">Cancelar pedido</button></p></form>
        ${ctx.demoMode ? html`<div class="card small"><strong>Panel de demo:</strong> para simular la respuesta de los comercios entrá al <a href="/comercio" target="_blank">portal de comercios</a>. Este recuadro no existe fuera de la demo.</div>` : ''}`,
        { refreshSeconds: 5 });
    }

    if (order.status === S.ACEPTADO_POR_COMERCIO) {
      return page(req, 'Revisá y confirmá tu compra', html`${header}
        <h1>Revisá y confirmá tu compra</h1>
        ${errorsBox(errors)}
        <div class="two">${sellerBox}
        <div class="card"><h2>Entrega</h2><p>${order.delivery_estimate}</p>
          ${order.delivery_method === 'envio' ? html`<p>Domicilio: ${buyer.street_address}, CP ${order.postal_code}</p>` : ''}
          <p class="small muted">Reservamos el stock hasta: ${fmtDate(order.reservation_expires_at)}</p></div></div>
        <h2>Productos</h2>${itemsTable}
        <div class="card"><table>
          <tr><th>Subtotal productos</th><td>${money(order.subtotal_cents)}</td></tr>
          ${order.discount_cents ? html`<tr><th>Descuento cupón ${order.coupon_code}</th><td>-${money(order.discount_cents)}</td></tr>` : ''}
          <tr><th>${order.delivery_method === 'envio' ? 'Costo de envío' : 'Retiro en el comercio'}</th><td>${money(order.shipping_cents)}</td></tr>
          <tr><th>Precio final</th><td class="price">${money(order.total_cents)}</td></tr></table>
          <p class="small muted">Precios en pesos, IVA incluido. No hay otros cargos de CanCat.</p></div>
        <div class="card"><h2>Pago</h2><p>${STORE_CONFIG.paymentMethodsDescription}</p><p><strong>${ctx.payments.customerNotice}</strong></p></div>
        <div class="card"><h2>Condiciones</h2><ul>
          <li>Garantía: ${items.length ? 'según cada producto (ver detalle); garantía legal de la Ley 24.240 cuando corresponda.' : ''}</li>
          <li>Cambios y devoluciones: ver <a href="/legales/cambios-y-devoluciones" target="_blank">política de envíos, cambios y devoluciones</a>.</li>
          <li>Podés revocar la compra dentro de los ${STORE_CONFIG.withdrawalDays} días corridos desde la entrega o la compra (lo último) con el <a href="/arrepentimiento" target="_blank">botón de arrepentimiento</a>.</li>
          <li>Factura: la emite el vendedor a tu nombre.</li>
          <li>Consultas y reclamos: <a href="/ayuda" target="_blank">Atención al cliente CanCat</a>.</li></ul></div>
        <form method="post" action="/pedido/${order.public_code}/pagar" class="card">
          <input type="hidden" name="t" value="${token}">
          <label class="inline"><input type="checkbox" name="termsAccepted" value="1" required>
            <span>Revisé los datos del vendedor, el precio final y las condiciones, y acepto los <a href="/legales/terminos" target="_blank">términos de la compra</a>.</span></label>
          <p><button>Confirmar compra y pagar ${money(order.total_cents)}</button></p>
        </form>
        <form method="post" action="/pedido/${order.public_code}/cancelar"><input type="hidden" name="t" value="${token}"><p><button class="secondary">No quiero continuar</button></p></form>`);
    }

    if (order.status === S.CANCELADO) {
      const why = order.cancel_reason === 'sin_comercio_disponible'
        ? 'No encontramos un comercio de nuestra red que pueda vender y entregar este pedido en tu zona en este momento.'
        : order.cancel_reason === 'reserva_vencida_sin_pago' ? 'Venció el tiempo para confirmar la compra.' : 'El pedido fue cancelado.';
      return page(req, 'Pedido no concretado', html`${header}<h1>El pedido no se concretó</h1><p>${why}</p>
        ${order.payment_status === 'no_iniciado' || order.payment_status === 'integracion_pendiente' || order.payment_status === 'rechazado'
          ? html`<p>No se realizó ningún cargo.</p>`
          : html`<p>Estado del pago: ${order.payment_status}. Si hubo un cargo, lo gestionamos y te contactamos.</p>`}
        <p><a class="btn" href="/">Volver al catálogo</a></p>`);
    }

    // Recorrido de la demo: nunca se presenta como compra.
    if (order.is_simulation) {
      const sim = (label: string) => html`${label} <span class="badge">simulado</span>`;
      return page(req, 'Demo completada', html`${header}
        <h1>Demo completada: esto no es una compra</h1>
        <div class="notice"><strong>Recorrido de demostración.</strong> No se procesó ningún pago (no hay procesador conectado), no se descontó stock del comercio y no corresponde factura. El comercio y la entrega son ficticios.</div>
        <p>Estado: ${order.status === S.DEMO_COMPLETADA ? 'Demo completada' : sim(STATUS_LABEL[order.status as keyof typeof STATUS_LABEL])}</p>
        <div class="two">${sellerBox}<div class="card"><h2>Entrega ${raw('<span class="badge">simulada</span>')}</h2><p>${order.delivery_estimate}</p>
        <h2>Factura</h2><p>No corresponde: no hubo venta.</p>
        <h2>Pago</h2><p>No se procesó ningún pago.</p></div></div>
        <h2>Productos</h2>${itemsTable}${order.discount_cents ? html`<p>Descuento cupón ${order.coupon_code}: -${money(order.discount_cents)}</p>` : ''}<p class="price">Total de referencia ${money(order.total_cents)} (no cobrado)</p>
        <p><a class="btn secondary" href="/ayuda?pedido=${order.public_code}">Consultas o reclamos</a> <a class="btn secondary" href="/arrepentimiento?pedido=${order.public_code}">Arrepentimiento</a></p>`);
    }

    // Confirmado (pago capturado por el procesador) y siguientes.
    return page(req, 'Tu pedido', html`${header}
      <h1>${order.status === S.CONFIRMADO ? '¡Compra confirmada!' : STATUS_LABEL[order.status as keyof typeof STATUS_LABEL]}</h1>
      <div class="two">${sellerBox}<div class="card"><h2>Entrega</h2><p>${order.delivery_estimate}</p>
      <h2>Factura</h2><p>${invoice?.status === 'informada_por_comercio'
        ? html`El vendedor informó la factura ${invoice.invoice_type} ${invoice.invoice_number} (${fmtDate(invoice.informed_at)}).`
        : html`La emite ${seller?.legal_name}. Todavía no fue informada.`}</p>
      <h2>Pago</h2><p>${order.payment_status === 'capturado' ? html`Acreditado por el procesador (${order.payment_provider}).` : order.payment_status}</p></div></div>
      <h2>Productos</h2>${itemsTable}${order.discount_cents ? html`<p>Descuento cupón ${order.coupon_code}: -${money(order.discount_cents)}</p>` : ''}<p class="price">Total ${money(order.total_cents)}</p>
      <p><a class="btn secondary" href="/ayuda?pedido=${order.public_code}">Consultas o reclamos</a> <a class="btn secondary" href="/arrepentimiento?pedido=${order.public_code}">Arrepentimiento</a></p>`);
  }

  return r;
}

function speciesLabel(s: string): string {
  return s === 'perro' ? 'Perros' : s === 'gato' ? 'Gatos' : 'Perros y gatos';
}

/** Solo se aceptan imágenes embebidas (data:image/...) o rutas https del fabricante. */
function productImage(p: any, large = false): Raw {
  const src = String(p.image_url ?? '');
  if (!/^(data:image\/(webp|png|jpeg);base64,|https:\/\/)/.test(src)) return raw('');
  return html`<img class="${large ? 'product-img large' : 'product-img'}" src="${src}" alt="${p.name}" loading="lazy">`;
}
