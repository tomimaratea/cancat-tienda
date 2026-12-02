import { Router, Request, Response } from 'express';
import { STORE_CONFIG } from '../../config/defaults.js';
import { Ctx } from '../../context.js';
import { all, get } from '../../db/index.js';
import { ORDER_STATUS, STATUS_LABEL } from '../../domain/states.js';
import { money } from '../../services/core.js';
import {
  alternativeNoticeAvailable, alternativeNoticeRequest, BuyerInput, cancelBeforePayment, createOrderFromCart, customerOrderView,
  ensureCart, findOrderByToken, getCart, payAndConfirm, PaymentFlowError, requestAlternativeNotice, setCartItem, ValidationError,
} from '../../services/orders.js';
import { confirmReceipt, deliveredByMerchant, DeliveryError, reportDeliveryProblem, VERIFICATION_LABEL } from '../../services/delivery.js';
import { activeCatalogFilters, networkStock as catalogNetworkStock, searchCatalog, Sort, SORTS } from '../../services/catalog.js';
import { cfg, errorsBox, fmtDate, html, layout, raw, Raw, steps } from '../html.js';
import { cookies, setCookie } from '../cookies.js';

export function storeRoutes(ctx: Ctx): Router {
  const r = Router();
  const cartCount = (req: Request) => {
    const id = cookies(req).cart;
    return id ? getCart(ctx, id).items.reduce((a: number, i: any) => a + i.quantity, 0) : 0;
  };
  const page = (req: Request, title: string, body: Raw, extra: { refreshSeconds?: number; query?: string } = {}) =>
    layout({ title, demo: ctx.demoMode, cartCount: cartCount(req), section: 'tienda', ...extra }, html`${addedToast(req)}${body}`);

  /** Aviso de "agregaste al carrito" que aparece en la misma página, sin llevar al carrito. */
  const addedToast = (req: Request) => {
    if (req.path === '/carrito' || !req.query.agregado) return '';
    const p = get<any>(ctx.db, 'SELECT id, name FROM products WHERE id = ?', String(req.query.agregado));
    const cart = getCart(ctx, cookies(req).cart);
    const line = cart.items.find((i: any) => i.id === p?.id);
    if (!p || !line) return '';
    const units = cart.items.reduce((a: number, i: any) => a + i.quantity, 0);
    return html`<div class="added-toast" role="status" aria-live="polite">
      <p><strong>✓ Agregaste ${p.name} al carrito</strong><br><span class="small muted">${line.quantity} en el carrito · ${units} ${units === 1 ? 'unidad' : 'unidades'} en total · subtotal ${money(cart.subtotal)}</span></p>
      <div class="actions"><a class="btn" href="/checkout">Continuar compra</a><a class="btn secondary" href="/carrito">Ver carrito</a></div>
    </div>`;
  };

  const backPath = (req: Request) => {
    const u = new URL(req.originalUrl, 'http://tienda.local');
    u.searchParams.delete('agregado');
    return `${u.pathname}${u.search}`;
  };

  /** Última vista del catálogo (con sus filtros), para "Seguir comprando" y "Volver al catálogo". */
  const catalogReturn = (req: Request) => {
    const v = cookies(req).seguir;
    return v && /^\/(?!\/)/.test(v) && (v === '/' || v.startsWith('/?')) ? v : '/';
  };

  /** Vuelve a la página de origen (solo rutas internas de la tienda) con el aviso de producto agregado. */
  const backWithAdded = (from: unknown, productId: string) => {
    const path = typeof from === 'string' && /^\/(?!\/)/.test(from) && !from.startsWith('/carrito') && !from.startsWith('/checkout') ? from : '/';
    const u = new URL(path, 'http://tienda.local');
    u.searchParams.set('agregado', productId);
    return `${u.pathname}${u.search}#p-${productId}`;
  };

  const networkStock = () => catalogNetworkStock(ctx);

  const availability = (stock: Map<string, number>, productId: string) =>
    (stock.get(productId) ?? 0) > 0
      ? html`<span class="avail ok">Hay comercios con stock actualizado. Se confirma según tu zona.</span>`
      : html`<span class="avail warn">Sin stock confirmado en la red por ahora</span>`;

  // ---------- Catálogo ----------

  r.get('/', (req, res) => {
    const { filters: f, products, categorias, priceBounds, notices } = searchCatalog(ctx, req.query as Record<string, unknown>);
    const stock = networkStock();
    const pesos = (n: number) => money(n * 100).replace(/,00$/, '');
    const active = activeCatalogFilters(f, pesos);
    const refPrice = STORE_CONFIG.pricesAreReference;
    setCookie(res, 'seguir', backPath(req), 60 * 60 * 24);

    const qs = (over: Record<string, string>) => {
      const p = new URLSearchParams();
      const v: Record<string, string> = {
        q: f.q, especie: f.especie, categoria: f.categoria,
        precio_min: f.precioMin === null ? '' : String(f.precioMin),
        precio_max: f.precioMax === null ? '' : String(f.precioMax),
        orden: f.orden === 'relevancia' ? '' : f.orden, ...over,
      };
      for (const [k, val] of Object.entries(v)) if (val) p.set(k, val);
      const s = p.toString();
      return s ? `/?${s}` : '/';
    };
    const removeHref = (key: string) => (key === 'precio' ? qs({ precio_min: '', precio_max: '' }) : qs({ [key]: '' }));
    const chip = (value: string, label: string) =>
      html`<a href="${qs({ especie: value })}" aria-current="${f.especie === value ? 'true' : 'false'}">${label}</a>`;

    res.send(page(req, 'Tienda', html`
      <div class="page-head"><h1>Productos CanCat para tu perro y tu gato</h1></div>
      <p class="muted" style="max-width:70ch;margin-top:0">Elegí tus productos y te los vende y entrega un pet shop o comercio asociado cerca tuyo. Antes de cerrar el pedido vas a ver quién vende, el precio final y el plazo.</p>
      ${refPrice ? html`<p class="small notice">${ctx.demoMode ? 'Productos, códigos y fotos tomados de cancat.com.ar. ' : ''}<strong>Los precios son de referencia</strong>: CanCat todavía no publica una lista de precios al público. El precio final lo ves antes de cerrar el pedido.</p>` : ''}

      <nav class="chips" aria-label="Filtrar por mascota">${chip('', 'Todos')}${chip('perro', 'Perros')}${chip('gato', 'Gatos')}</nav>
      <form class="filters filters-catalog" method="get" action="/" aria-label="Filtrar y ordenar">
        ${f.especie ? html`<input type="hidden" name="especie" value="${f.especie}">` : ''}
        ${f.q ? html`<input type="hidden" name="q" value="${f.q}">` : ''}
        <div><label for="categoria">Categoría</label><select id="categoria" name="categoria"><option value="">Todas</option>
          ${categorias.map((c) => html`<option value="${c}" ${raw(c === f.categoria ? 'selected' : '')}>${c}</option>`)}</select></div>
        <fieldset class="range"><legend>Precio${refPrice ? ' de referencia' : ''} (ARS)</legend>
          <div><label for="precio_min" class="sr-only">Desde</label><input id="precio_min" name="precio_min" inputmode="numeric" pattern="[0-9.]*" placeholder="${priceBounds ? `Desde ${priceBounds.min}` : 'Desde'}" value="${f.precioMin ?? ''}"></div>
          <span aria-hidden="true">–</span>
          <div><label for="precio_max" class="sr-only">Hasta</label><input id="precio_max" name="precio_max" inputmode="numeric" pattern="[0-9.]*" placeholder="${priceBounds ? `Hasta ${priceBounds.max}` : 'Hasta'}" value="${f.precioMax ?? ''}"></div>
        </fieldset>
        <div><label for="orden">Ordenar por</label><select id="orden" name="orden">
          ${(Object.keys(SORTS) as Sort[]).map((k) => html`<option value="${k}" ${raw(k === f.orden ? 'selected' : '')}>${SORTS[k]}</option>`)}</select></div>
        <div><button class="secondary block">Aplicar</button></div>
      </form>
      ${notices.length ? html`<p class="small warn" role="status">${notices.join(' ')}</p>` : ''}
      ${active.length ? html`<div class="active-filters" aria-label="Filtros activos"><span class="small muted">Filtros activos:</span>
        ${active.map((a) => html`<a class="fchip" href="${removeHref(a.key)}" aria-label="Quitar filtro ${a.label}">${a.label} <span aria-hidden="true">×</span></a>`)}
        <a class="small" href="${f.orden === 'relevancia' ? '/' : `/?orden=${f.orden}`}">Limpiar todo</a></div>` : ''}
      <p class="small muted" role="status">${products.length} ${products.length === 1 ? 'producto' : 'productos'}${active.length ? ' con estos filtros' : ''}</p>

      ${products.length === 0 ? html`<div class="card empty"><h2>No hay productos que coincidan</h2>
        <p class="muted">Ningún producto cumple ${active.length > 1 ? 'todos estos filtros' : 'este filtro'}${priceBounds ? ` (los precios${refPrice ? ' de referencia' : ''} del catálogo van de ${pesos(priceBounds.min)} a ${pesos(priceBounds.max)})` : ''}. Quitá algún filtro o probá con otra búsqueda.</p>
        <p><a class="btn secondary" href="/">Ver todo el catálogo</a></p></div>` : html`
      <ul class="grid" style="list-style:none;padding:0;margin:0">${products.map((p) => {
        const has = (stock.get(p.id) ?? 0) > 0;
        return html`<li class="card product" id="p-${p.id}">
          <a href="/producto/${p.id}" tabindex="-1" aria-hidden="true">${productImage(p)}</a>
          <div class="meta"><span class="badge">${speciesLabel(p.species)}</span><span>${p.category ?? ''}</span></div>
          <h3><a href="/producto/${p.id}">${p.name}</a></h3>
          <div class="small muted">${p.presentation}</div>
          ${refPrice ? html`<div class="small muted price-kind">Precio de referencia</div>` : ''}
          <div class="price">${money(p.price_cents)}</div>
          ${availability(stock, p.id)}
          <form class="buy" method="post" action="/carrito/agregar">
            <input type="hidden" name="productId" value="${p.id}">
            <input type="hidden" name="volver" value="${backPath(req)}">
            <div><label class="sr-only" for="q-${p.id}">Cantidad de ${p.name}</label><input id="q-${p.id}" type="number" name="quantity" min="1" max="99" value="1" inputmode="numeric" ${raw(has ? '' : 'disabled')}></div>
            <button ${raw(has ? '' : 'disabled')} aria-label="Agregar ${p.name} al carrito">${has ? 'Agregar al carrito' : 'Sin stock'}</button>
          </form>
        </li>`;
      })}</ul>`}`, { query: f.q }));
  });

  r.get('/producto/:id', (req, res) => {
    const p = get<any>(ctx.db, 'SELECT * FROM products WHERE id = ? AND active = 1', req.params.id);
    if (!p) return res.status(404).send(page(req, 'No encontrado', html`<h1>Producto no encontrado</h1><p><a href="/">Volver al catálogo</a></p>`));
    const stock = networkStock();
    const has = (stock.get(p.id) ?? 0) > 0;
    res.send(page(req, p.name, html`
      <p><a href="${catalogReturn(req)}">← Volver al catálogo</a></p>
      <div class="two" style="align-items:start">
        <div class="card">${productImage(p, true)}</div>
        <div class="stack">
          <div class="meta small muted"><span class="badge">${speciesLabel(p.species)}</span> ${p.category ?? ''}</div>
          <h1 style="margin-top:0">${p.name}</h1>
          <p>${p.description}</p>
          <div class="price" style="font-size:28px">${money(p.price_cents)}</div>
          <p class="small muted" style="margin-top:0">${STORE_CONFIG.pricesAreReference ? 'Precio de referencia. ' : ''}IVA incluido. El costo de envío o retiro se informa antes de cerrar el pedido.</p>
          ${availability(stock, p.id)}
          <form method="post" action="/carrito/agregar" class="buy-box" id="p-${p.id}">
            <input type="hidden" name="productId" value="${p.id}">
            <input type="hidden" name="volver" value="/producto/${p.id}">
            <div style="width:100px"><label for="q" style="margin-top:0">Cantidad</label><input id="q" type="number" name="quantity" min="1" max="99" value="1" inputmode="numeric" ${raw(has ? '' : 'disabled')}></div>
            ${has ? html`<button name="comprar" value="1">Comprar ahora</button>
            <button class="secondary">Agregar al carrito</button>` : html`<button disabled>Sin stock en la red</button>`}
          </form>
          <dl class="kv card">
            <dt>Presentación</dt><dd>${p.presentation}</dd>
            <dt>Código</dt><dd>${p.sku}</dd>
            <dt>Garantía</dt><dd>${p.warranty}</dd>
            ${p.source_url ? html`<dt>Ficha del fabricante</dt><dd><a href="${p.source_url}" rel="noopener" target="_blank">cancat.com.ar</a></dd>` : ''}
          </dl>
        </div>
      </div>`));
  });

  // ---------- Paso 1: carrito ----------

  r.post('/carrito/agregar', (req, res) => {
    const id = ensureCart(ctx, cookies(req).cart);
    setCookie(res, 'cart', id);
    const productId = String(req.body.productId);
    try {
      setCartItem(ctx, id, productId, Number(req.body.quantity) || 1, true);
    } catch {
      return res.status(400).send(page(req, 'Error', html`<h1>No pudimos agregar el producto</h1><p><a href="/">Volver al catálogo</a></p>`));
    }
    // "Comprar ahora" va directo al paso de entrega; "Agregar al carrito" te deja donde estabas.
    if (req.body.comprar === '1') return res.redirect(303, '/checkout');
    res.redirect(303, backWithAdded(req.body.volver, productId));
  });

  r.post('/carrito/actualizar', (req, res) => {
    const id = cookies(req).cart;
    if (id) {
      try {
        setCartItem(ctx, id, String(req.body.productId), req.body.remove === '1' ? 0 : Number(req.body.quantity));
      } catch { /* producto inválido: se ignora */ }
    }
    res.redirect(303, '/carrito');
  });

  const cartSummary = (cart: ReturnType<typeof getCart>, title = 'Tu pedido') => html`<div class="card summary" aria-label="Resumen del carrito">
    <h2>${title}</h2>
    <ul>${cart.items.map((i: any) => html`<li><span>${i.quantity} × ${i.name}<br><span class="small muted">${i.presentation}</span></span><span>${money(i.line_cents)}</span></li>`)}</ul>
    <div class="total"><span>Subtotal</span><span>${money(cart.subtotal)}</span></div>
    <p class="small muted">El costo de envío o retiro y el plazo dependen del comercio que tome el pedido. Los ves antes del último paso.</p>
  </div>`;

  r.get('/carrito', (req, res) => {
    const cart = getCart(ctx, cookies(req).cart);
    const added = req.query.agregado ? get<any>(ctx.db, 'SELECT name FROM products WHERE id = ?', String(req.query.agregado)) : undefined;
    res.send(page(req, 'Carrito', html`
      <p class="back-link"><a href="${catalogReturn(req)}">← Seguir comprando</a></p>
      ${steps(1)}
      <h1>Carrito</h1>
      ${added ? html`<p class="success" role="status">✓ Agregaste <strong>${added.name}</strong> al carrito.</p>` : ''}
      ${cart.items.length === 0 ? html`<div class="card empty"><h2>Tu carrito está vacío</h2><p class="muted">Agregá productos desde el catálogo para empezar.</p><p><a class="btn" href="/">Ver catálogo</a></p></div>` : html`
      <div class="checkout">
        <div class="card"><ul class="lines">
        ${cart.items.map((i: any) => html`<li><div><strong>${i.name}</strong><br><span class="small muted">${i.presentation} · ${money(i.price_cents)} c/u</span>
          <form method="post" action="/carrito/actualizar" class="row">
            <input type="hidden" name="productId" value="${i.id}">
            <label class="sr-only" for="cq-${i.id}">Cantidad de ${i.name}</label>
            <input id="cq-${i.id}" type="number" name="quantity" min="0" max="99" value="${i.quantity}" inputmode="numeric" style="width:84px">
            <button class="secondary">Actualizar</button>
            <button class="link" name="remove" value="1" aria-label="Quitar ${i.name} del carrito">Quitar</button>
          </form></div><strong>${money(i.line_cents)}</strong></li>`)}
        </ul>
        <p><a href="${catalogReturn(req)}">← Seguir comprando</a></p></div>
        <aside>${cartSummary(cart, 'Resumen')}<p><a class="btn block" href="/checkout">Continuar a entrega</a></p></aside>
      </div>`}`));
  });

  // ---------- Paso 2: entrega (solo CP y modalidad) ----------

  const checkoutForm = (req: Request, values: any = {}, errors?: string[]) => {
    const cart = getCart(ctx, cookies(req).cart);
    const envio = values.deliveryMethod !== 'retiro';
    return page(req, 'Entrega', html`
      ${steps(2)}
      <h1>¿Dónde y cómo lo recibís?</h1>
      ${errorsBox(errors)}
      <div class="checkout">
        <form method="post" action="/checkout" class="card" novalidate>
          <fieldset><legend>Modalidad</legend><div class="choices">
            <label class="choice"><input type="radio" name="deliveryMethod" value="envio" ${raw(envio ? 'checked' : '')}><span><strong>Envío a domicilio</strong><span class="small muted">El comercio te lo lleva o lo despacha.</span></span></label>
            <label class="choice"><input type="radio" name="deliveryMethod" value="retiro" ${raw(!envio ? 'checked' : '')}><span><strong>Retiro en el comercio</strong><span class="small muted">Lo retirás en el local que tome el pedido.</span></span></label>
          </div></fieldset>
          <label for="postalCode">Código postal</label>
          <input id="postalCode" name="postalCode" required value="${values.postalCode ?? ''}" autocomplete="postal-code" inputmode="text" aria-describedby="pc-hint" style="max-width:220px">
          <p class="hint" id="pc-hint">Con el código postal buscamos un comercio que cubra tu zona.</p>
          <details style="margin-top:14px" ${raw(values.couponCode ? 'open' : '')}><summary>Tengo un código de descuento</summary>
            <label for="couponCode">Código de descuento (opcional)</label><input id="couponCode" name="couponCode" value="${values.couponCode ?? ''}" placeholder="Ej.: El Cantón" style="max-width:320px">
          </details>
          <p style="margin-top:20px"><button>Buscar comercio disponible</button></p>
          <p class="small muted">Todavía no te pedimos datos personales ni se cobra nada. Los comercios consultados solo ven productos, cantidades, código postal y modalidad. Tus datos te los pedimos cuando un comercio acepte, y solo los recibe ese comercio.</p>
        </form>
        <aside>${cartSummary(cart)}<p><a href="/carrito">Editar carrito</a></p></aside>
      </div>`);
  };

  r.get('/checkout', (req, res) => {
    if (!getCart(ctx, cookies(req).cart).items.length) return res.redirect(303, '/carrito');
    res.send(checkoutForm(req));
  });

  r.post('/checkout', async (req, res, next) => {
    const b = req.body;
    const input = {
      postalCode: String(b.postalCode ?? ''),
      deliveryMethod: b.deliveryMethod === 'retiro' ? 'retiro' as const : 'envio' as const,
      couponCode: String(b.couponCode ?? ''),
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

  // ---------- Pasos 3 y 4: revisión con vendedor, datos y cierre ----------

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
    res.send(orderPage(req, l.o.id, l.token, { errors: req.query.msg ? [String(req.query.msg)] : undefined, notice: req.query.aviso ? String(req.query.aviso) : undefined }));
  });

  const buyerFrom = (b: any): BuyerInput => ({
    fullName: String(b.fullName ?? ''), email: String(b.email ?? ''), phone: String(b.phone ?? ''),
    documentNumber: String(b.documentNumber ?? ''), streetAddress: String(b.streetAddress ?? ''), addressNotes: String(b.addressNotes ?? ''),
    marketingConsent: b.marketingConsent === '1', privacyAcknowledged: b.privacyAcknowledged === '1',
  });

  r.post('/pedido/:code/pagar', async (req, res, next) => {
    const l = loadOrder(req, res);
    if (!l) return;
    const buyer = buyerFrom(req.body);
    const terms = req.body.termsAccepted === '1';
    try {
      const out = await payAndConfirm(ctx, l.o.id, terms, buyer);
      if (out.ok) return res.redirect(303, `/pedido/${l.o.public_code}?t=${l.token}`);
      return res.status(200).send(orderPage(req, l.o.id, l.token, { errors: [out.message], values: { ...buyer, termsAccepted: terms } }));
    } catch (e) {
      if (e instanceof ValidationError) return res.status(400).send(orderPage(req, l.o.id, l.token, { errors: e.errors, values: { ...buyer, termsAccepted: terms } }));
      if (e instanceof PaymentFlowError) return res.status(400).send(orderPage(req, l.o.id, l.token, { errors: [e.message], values: { ...buyer, termsAccepted: terms } }));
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

  r.post('/pedido/:code/avisarme', (req, res) => {
    const l = loadOrder(req, res);
    if (!l) return;
    const out = requestAlternativeNotice(ctx, l.o.id, String(req.body.email ?? ''));
    const q = out.ok ? `&aviso=${encodeURIComponent('Listo: si aparece una alternativa te enviamos un único correo.')}` : `&msg=${encodeURIComponent(out.message)}`;
    res.redirect(303, `/pedido/${l.o.public_code}?t=${l.token}${q}`);
  });

  r.post('/pedido/:code/recibido', (req, res) => {
    const l = loadOrder(req, res);
    if (!l) return;
    try {
      confirmReceipt(ctx, l.o.id);
      res.redirect(303, `/pedido/${l.o.public_code}?t=${l.token}&aviso=${encodeURIComponent('Gracias: registramos que recibiste el pedido.')}`);
    } catch (e) {
      if (!(e instanceof DeliveryError)) throw e;
      res.redirect(303, `/pedido/${l.o.public_code}?t=${l.token}&msg=${encodeURIComponent(e.message)}`);
    }
  });

  r.post('/pedido/:code/problema', async (req, res) => {
    const l = loadOrder(req, res);
    if (!l) return;
    try {
      const code = await reportDeliveryProblem(ctx, l.o.id, String(req.body.message ?? ''));
      res.redirect(303, `/pedido/${l.o.public_code}?t=${l.token}&aviso=${encodeURIComponent(`Recibimos tu reclamo ${code}. CanCat lo revisa con el comercio y te responde.`)}`);
    } catch (e) {
      if (!(e instanceof DeliveryError)) throw e;
      res.redirect(303, `/pedido/${l.o.public_code}?t=${l.token}&msg=${encodeURIComponent(e.message)}`);
    }
  });

  function orderPage(req: Request, orderId: string, token: string, opts: { errors?: string[]; values?: any; notice?: string } = {}) {
    const { order, items, buyer, seller, invoice } = customerOrderView(ctx, orderId);
    const S = ORDER_STATUS;
    const errors = opts.errors;
    const values = opts.values ?? (buyer ? {
      fullName: buyer.full_name, email: buyer.email, phone: buyer.phone, documentNumber: buyer.document_number ?? '',
      streetAddress: buyer.street_address ?? '', addressNotes: buyer.address_notes ?? '', marketingConsent: !!buyer.marketing_consent, privacyAcknowledged: true,
    } : {});
    const envio = order.delivery_method === 'envio';
    const isDemoGateway = ctx.payments.mode === 'demo_simulation';
    const ref = html`<p class="small muted">Pedido <strong>${order.public_code}</strong> · ${envio ? 'Envío a domicilio' : 'Retiro en el comercio'} · CP ${order.postal_code}${order.locality ? ` (${order.locality})` : ''}</p>`;

    const itemList = html`<ul class="lines">${items.map((i: any) => html`<li><span>${i.quantity} × ${i.name_snapshot}<br><span class="small muted">${i.presentation_snapshot} · ${money(i.unit_price_cents)} c/u</span></span><span>${money(i.unit_price_cents * i.quantity)}</span></li>`)}</ul>`;
    const priceLines = (label = 'Precio final') => html`<ul class="lines">
      <li><span>Productos</span><span>${money(order.subtotal_cents)}</span></li>
      ${order.discount_cents ? html`<li><span>Descuento cupón ${order.coupon_code}</span><span>-${money(order.discount_cents)}</span></li>` : ''}
      ${order.shipping_cents !== null ? html`<li><span>${envio ? 'Envío' : 'Retiro en el comercio'}</span><span>${money(order.shipping_cents)}</span></li>` : ''}
      <li class="total"><span>${label}</span><span>${money(order.total_cents ?? order.subtotal_cents - order.discount_cents)}</span></li></ul>`;
    const sellerCard = seller ? html`<section class="card" aria-labelledby="vendedor"><h2 id="vendedor">Quién te vende</h2>
      ${seller.is_demo ? html`<p><span class="badge sim">Comercio ficticio de demostración</span></p>` : ''}
      <dl class="kv">
        <dt>Razón social</dt><dd>${seller.legal_name}</dd><dt>Nombre comercial</dt><dd>${seller.trade_name}</dd>
        <dt>CUIT</dt><dd>${seller.cuit}</dd><dt>Condición IVA</dt><dd>${seller.iva_condition}</dd>
        <dt>Domicilio</dt><dd>${seller.legal_address}</dd><dt>Contacto</dt><dd>${seller.contact_email} · ${seller.contact_phone}</dd>
      </dl>
      <p class="small muted">${seller.trade_name} vende, factura y ${envio ? 'entrega' : 'prepara para retiro'} este pedido. CanCat opera la tienda y atiende tus consultas y reclamos.</p></section>` : '';
    const supportLine = html`<p class="small">¿Dudas? <a href="/ayuda?pedido=${order.public_code}">Atención al cliente CanCat</a></p>`;
    const DELIVERY_STATES: string[] = [S.CONFIRMADO, S.DEMO_COMPLETADA, S.ENVIADO, S.LISTO_PARA_RETIRO, S.ENTREGADO];
    const byMerchant = deliveredByMerchant(ctx, order.id);
    const deliveryCard = !DELIVERY_STATES.includes(order.status) ? raw('') : html`<section class="card"><h2>Entrega</h2>
      ${order.status !== S.ENTREGADO
        ? byMerchant && order.delivery_code
          ? html`<p>Tu código de entrega: <strong style="font-size:24px;letter-spacing:4px">${order.delivery_code}</strong></p>
            <p class="small muted">Dáselo a quien te ${envio ? 'entregue el pedido' : 'entregue el pedido en el local'}, solo cuando lo tengas en la mano. Sin este código el vendedor no puede marcarlo como entregado.</p>`
          : html`<p class="small muted">${envio ? 'Lo entrega un operador logístico: la entrega la confirma su seguimiento.' : 'Te avisamos cuando esté listo para retirar.'}</p>`
        : html`<p>Entregado ${fmtDate(order.delivered_at)}.${order.delivery_verified_by ? html` <span class="small muted">${VERIFICATION_LABEL[order.delivery_verified_by] ?? ''}.</span>` : ''}</p>`}
      ${order.buyer_confirmed_at ? html`<p class="ok">Confirmaste que lo recibiste.</p>`
        : order.buyer_problem_at ? html`<p class="warn">Nos informaste un problema con la entrega: CanCat lo está revisando.</p>`
          : html`${order.status === S.ENTREGADO ? html`<form method="post" action="/pedido/${order.public_code}/recibido"><input type="hidden" name="t" value="${token}"><button>Recibí mi pedido</button></form>` : ''}
            ${order.status !== S.CONFIRMADO && order.status !== S.DEMO_COMPLETADA ? html`<details style="margin-top:10px"><summary>${order.status === S.ENTREGADO ? 'Tuve un problema con la entrega' : 'Tengo un problema con la entrega'}</summary>
              <form method="post" action="/pedido/${order.public_code}/problema"><input type="hidden" name="t" value="${token}">
              <label for="problem">¿Qué pasó?</label><textarea id="problem" name="message" required></textarea>
              <p><button class="secondary">Informar a CanCat</button></p></form></details>` : ''}`}
    </section>`;
    const secondaryLinks = html`<p class="row small"><a class="btn secondary" href="/ayuda?pedido=${order.public_code}">Consultas o reclamos</a><a class="link-quiet" href="/arrepentimiento?pedido=${order.public_code}">Botón de arrepentimiento</a></p>`;

    // Paso 3a: buscando comercio.
    if (order.status === S.BUSCANDO_COMERCIO || order.status === S.RECIBIDO) {
      return page(req, 'Buscando comercio', html`${steps(3)}${ref}
        <div class="checkout"><div class="stack">
          <div class="card status" role="status" aria-live="polite"><span class="spinner" aria-hidden="true"></span><div>
            <h1 style="margin-top:0">Estamos buscando un comercio para tu pedido</h1>
            <p>Consultamos a un pet shop o comercio de nuestra red que cubra tu zona y tenga los productos. Esta página se actualiza sola.</p>
            <p class="small muted">No se cobró nada y todavía no te pedimos datos personales. Cuando un comercio acepte vas a ver quién es, el precio final y el plazo.</p></div></div>
          <p class="small">Guardá el enlace de esta página para volver a tu pedido.</p>
          <form method="post" action="/pedido/${order.public_code}/cancelar"><input type="hidden" name="t" value="${token}"><button class="secondary">Cancelar pedido</button></form>
          ${ctx.demoMode ? html`<div class="notice small"><strong>Demo:</strong> para responder como comercio cambiá a la vista <a href="/comercio" data-mode="comercio">Comercio</a> y aceptá o rechazá el pedido. Este recuadro no existe fuera de la demo.</div>` : ''}
        </div>
        <aside><div class="card summary"><h2>Tu pedido</h2>${itemList}${priceLines('Subtotal')}</div></aside></div>`,
        { refreshSeconds: 5 });
    }

    // Paso 3b: un comercio aceptó. Revisión completa + datos personales recién ahora.
    if (order.status === S.ACEPTADO_POR_COMERCIO) {
      const submitLabel = isDemoGateway ? 'Completar demo (no es una compra)' : ctx.payments.mode === 'processor' ? `Confirmar compra y pagar ${money(order.total_cents)}` : 'Confirmar pedido';
      return page(req, 'Revisá tu pedido', html`${steps(3)}${ref}
        <h1>Un comercio aceptó tu pedido</h1>
        <p class="muted" style="margin-top:0">Revisá quién te vende y las condiciones, y completá tus datos para ${envio ? 'la entrega' : 'el retiro'}.</p>
        ${errorsBox(errors)}
        <div class="checkout"><div class="stack">
          ${sellerCard}
          <section class="card" aria-labelledby="entrega"><h2 id="entrega">${envio ? 'Envío a domicilio' : 'Retiro en el comercio'}</h2>
            <p>${order.delivery_estimate}</p>
            ${!envio && seller?.pickup_address ? html`<p>Dirección de retiro: ${seller.pickup_address}</p>` : ''}
            <p class="small muted">El comercio reservó el stock hasta ${fmtDate(order.reservation_expires_at)}.${ctx.demoMode ? ' (Reserva de demostración.)' : ''}</p></section>
          <section class="card" aria-labelledby="condiciones"><h2 id="condiciones">Pago y condiciones</h2>
            <dl class="kv">
              <dt>Medios de pago</dt><dd>${STORE_CONFIG.paymentMethodsDescription}<br><strong>${ctx.payments.customerNotice}</strong></dd>
              <dt>Factura</dt><dd>La emite ${seller?.legal_name ?? 'el vendedor'} a tu nombre${isDemoGateway ? ' (en la demo no corresponde factura)' : ''}.</dd>
              <dt>Garantía</dt><dd>Según cada producto; garantía legal de la Ley 24.240 cuando corresponda.</dd>
              <dt>Cambios y devoluciones</dt><dd><a href="/legales/cambios-y-devoluciones" target="_blank">Política de envíos, cambios y devoluciones</a></dd>
              <dt>Arrepentimiento</dt><dd>${STORE_CONFIG.withdrawalDays} días corridos desde la entrega o la compra, lo último. <a href="/arrepentimiento" target="_blank">Botón de arrepentimiento</a></dd>
              <dt>Atención</dt><dd><a href="/ayuda" target="_blank">Atención al cliente CanCat</a> · ${cfg(STORE_CONFIG.support.email)}</dd>
            </dl></section>

          <form method="post" action="/pedido/${order.public_code}/pagar" class="card" novalidate>
            <input type="hidden" name="t" value="${token}">
            <h2 style="margin-top:0">Tus datos para ${envio ? 'la entrega' : 'el retiro'}</h2>
            <p class="small muted">Nombre, teléfono${envio ? ', domicilio' : ''} y DNI/CUIT los recibe solo ${seller?.trade_name ?? 'el comercio que aceptó'}, para vender, facturar y ${envio ? 'entregar' : 'preparar el retiro de'} este pedido. <strong>Tu correo lo recibe y conserva CanCat</strong> para gestionar el pedido y sus comunicaciones: no se comparte con el comercio.</p>
            ${ctx.demoMode ? html`<p class="notice small">Demo: usá datos ficticios. Lo que cargues queda en la base local de esta demo (o solo en tu navegador, en la versión navegable), no en una base de CanCat.</p>` : ''}
            <div class="two">
              <div><label for="fullName">Nombre y apellido</label><input id="fullName" name="fullName" required autocomplete="name" value="${values.fullName ?? ''}"></div>
              <div><label for="phone">Teléfono</label><input id="phone" name="phone" type="tel" required autocomplete="tel" value="${values.phone ?? ''}"></div>
            </div>
            <label for="email">Correo electrónico</label><input id="email" name="email" type="email" required autocomplete="email" aria-describedby="email-hint" value="${values.email ?? ''}">
            <p class="hint" id="email-hint">Lo usa CanCat para avisarte sobre este pedido. No lo compartimos con comercios.</p>
            ${envio ? html`<label for="streetAddress">Domicilio de entrega (calle, número, piso, depto.)</label><input id="streetAddress" name="streetAddress" required autocomplete="street-address" value="${values.streetAddress ?? ''}">
            <p class="hint">Código postal ${order.postal_code}.</p>
            <label for="addressNotes">Indicaciones para la entrega (opcional)</label><input id="addressNotes" name="addressNotes" value="${values.addressNotes ?? ''}">` : ''}
            <label for="documentNumber">DNI o CUIT (opcional, para la factura)</label><input id="documentNumber" name="documentNumber" value="${values.documentNumber ?? ''}" inputmode="numeric" style="max-width:260px">
            <label class="inline"><input type="checkbox" name="privacyAcknowledged" value="1" required ${raw(values.privacyAcknowledged ? 'checked' : '')}>
              <span>Leí el <a href="/legales/privacidad" target="_blank">aviso de privacidad</a>. CanCat recibe y conserva mi correo para gestionar el pedido y sus comunicaciones. Mis datos de entrega se comparten solo con el comercio que aceptó el pedido.</span></label>
            <label class="inline"><input type="checkbox" name="marketingConsent" value="1" ${raw(values.marketingConsent ? 'checked' : '')}>
              <span>(Opcional) Acepto recibir por correo, enviadas por CanCat, promociones del comercio vendedor. Mi correo no se comparte con el comercio. No hace falta para comprar y puedo retirarlo cuando quiera.</span></label>
            <label class="inline"><input type="checkbox" name="termsAccepted" value="1" required ${raw(values.termsAccepted ? 'checked' : '')}>
              <span>Revisé los datos del vendedor, el precio final y las condiciones, y acepto los <a href="/legales/terminos" target="_blank">términos</a>.</span></label>
            ${isDemoGateway ? html`<p class="notice small">Esto es una demo: al continuar no se hace ninguna compra, no se cobra, no se descuenta stock y no se emite factura.</p>` : ''}
            <p><button class="block">${submitLabel}</button></p>
          </form>
          <form method="post" action="/pedido/${order.public_code}/cancelar"><input type="hidden" name="t" value="${token}"><button class="secondary">No quiero continuar</button></form>
        </div>
        <aside><div class="card summary"><h2>Resumen</h2>${itemList}${priceLines()}<p class="small muted">Precios en pesos, IVA incluido. CanCat no suma otros cargos.</p></div>${supportLine}</aside></div>`);
    }

    // No concretado.
    if (order.status === S.CANCELADO) {
      const noMerchant = order.cancel_reason === 'sin_comercio_disponible';
      const why = noMerchant
        ? 'Ningún comercio de nuestra red pudo tomar este pedido en tu zona en este momento.'
        : order.cancel_reason === 'reserva_vencida_sin_pago' ? 'Venció el tiempo para completar el pedido y el comercio liberó la reserva.' : 'El pedido fue cancelado.';
      const noCharge = ['no_iniciado', 'integracion_pendiente', 'rechazado', 'simulacion_demo'].includes(order.payment_status);
      const req2 = noMerchant ? alternativeNoticeRequest(ctx, orderId) : undefined;
      return page(req, 'Pedido no concretado', html`${ref}
        <h1>El pedido no se concretó</h1>
        ${errorsBox(errors)}
        ${opts.notice ? html`<p class="success" role="status">${opts.notice}</p>` : ''}
        <div class="card"><p>${why}</p>
        <p><strong>${noCharge ? 'No se realizó ningún cargo y la compra no se confirmó.' : html`Estado del pago: ${order.payment_status}. Si hubo un cargo, lo gestionamos y te contactamos.`}</strong></p></div>
        ${noMerchant ? html`<section class="card" aria-labelledby="aviso" style="margin-top:16px"><h2 id="aviso">¿Querés que te avisemos?</h2>
          ${alternativeNoticeAvailable(ctx)
            ? req2 ? html`<p>Ya registramos tu pedido de aviso. Te enviamos un único correo si aparece una alternativa.</p>`
              : html`<p>Opcional: dejá un correo y CanCat te envía <strong>un único aviso</strong> si aparece un comercio con disponibilidad. Lo conserva CanCat y no se comparte con comercios.</p>
                <form method="post" action="/pedido/${order.public_code}/avisarme" class="row" style="align-items:end"><input type="hidden" name="t" value="${token}">
                <div style="flex:1;min-width:220px"><label for="notifyEmail" style="margin-top:0">Correo (opcional)</label><input id="notifyEmail" name="email" type="email" autocomplete="email"></div><button class="secondary">Avisarme</button></form>`
            : html`<p class="muted">El aviso por correo <strong>no está disponible</strong> todavía: la tienda no tiene un servicio de correo verificado, así que no te pedimos tu correo. Podés volver a intentarlo más tarde.</p>`}
        </section>` : ''}
        <p class="row" style="margin-top:16px"><a class="btn" href="/">Volver al catálogo</a><a class="btn secondary" href="/ayuda">Atención al cliente</a></p>`);
    }

    // Paso 4 en la demo: nunca se presenta como compra.
    if (order.is_simulation) {
      return page(req, 'Demo completada', html`${steps(4)}${ref}
        <h1>Demo completada: esto no es una compra</h1>
        <div class="notice"><strong>Recorrido de demostración.</strong> No se procesó ningún pago (no hay procesador conectado), no se descontó stock del comercio y no corresponde factura. El comercio y la entrega son ficticios.</div>
        <div class="checkout" style="margin-top:16px"><div class="stack">
          <section class="card"><h2>Estado</h2>
            <p>${order.status === S.DEMO_COMPLETADA ? 'Demo completada' : html`${STATUS_LABEL[order.status as keyof typeof STATUS_LABEL]} <span class="badge sim">simulado</span>`}</p>
            <dl class="kv"><dt>Pago</dt><dd>No se procesó ningún pago.</dd><dt>Factura</dt><dd>No corresponde: no hubo venta.</dd>
            <dt>${envio ? 'Envío' : 'Retiro'}</dt><dd>${order.delivery_estimate} <span class="badge sim">simulado</span></dd></dl></section>
          ${deliveryCard}
          ${sellerCard}
          ${secondaryLinks}
        </div>
        <aside><div class="card summary"><h2>Resumen</h2>${itemList}${priceLines('Total de referencia (no cobrado)')}</div></aside></div>`);
    }

    // Paso 4 real: solo con pago capturado por un procesador.
    return page(req, 'Tu pedido', html`${steps(4)}${ref}
      <h1>${order.status === S.CONFIRMADO ? '¡Compra confirmada!' : STATUS_LABEL[order.status as keyof typeof STATUS_LABEL]}</h1>
      <div class="checkout"><div class="stack">
        <section class="card"><h2>Estado</h2><dl class="kv">
          <dt>${envio ? 'Envío' : 'Retiro'}</dt><dd>${order.delivery_estimate}</dd>
          <dt>Factura</dt><dd>${invoice?.status === 'informada_por_comercio'
            ? html`El vendedor informó la factura ${invoice.invoice_type} ${invoice.invoice_number} (${fmtDate(invoice.informed_at)}).`
            : html`La emite ${seller?.legal_name}. Todavía no fue informada.`}</dd>
          <dt>Pago</dt><dd>${order.payment_status === 'capturado' ? html`Acreditado por el procesador (${order.payment_provider}).` : order.payment_status}</dd></dl></section>
        ${deliveryCard}
        ${sellerCard}
        ${secondaryLinks}
      </div>
      <aside><div class="card summary"><h2>Resumen</h2>${itemList}${priceLines('Total')}</div></aside></div>`);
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
  return html`<img class="${large ? 'product-img large' : 'product-img'}" src="${src}" alt="${large ? p.name : ''}" loading="lazy">`;
}
