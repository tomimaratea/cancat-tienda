import { Router, Request, Response, NextFunction } from 'express';
import { RESPONSIBLES } from '../../config/defaults.js';
import { listReasons } from '../../services/issues.js';
import { deliveredByMerchant, VERIFICATION_LABEL } from '../../services/delivery.js';
import { Ctx } from '../../context.js';
import { all, get, run } from '../../db/index.js';
import { STATUS_LABEL } from '../../domain/states.js';
import { OfferError, offerNext, respondToOffer } from '../../services/assignment.js';
import { money } from '../../services/core.js';
import { ticketsForMerchant, withdrawalsForMerchant } from '../../services/customer-care.js';
import {
  merchantOrders, merchantOrderView, merchantReportInvoice, merchantUpdateFulfillment, pendingOffersForMerchant, updateInventory, escalatePaidCancellation,
} from '../../services/orders.js';
import { cookies, setCookie } from '../cookies.js';
import { errorsBox, fmtDate, html, layout, raw, Raw } from '../html.js';
import { OFFER_ALERT_JS } from '../offer-alert.js';

/**
 * Portal de comercios. En la demo se entra eligiendo un comercio ficticio.
 * PENDIENTE para operar: autenticación real de cada comercio (usuarios, contraseñas o SSO).
 */
export function merchantRoutes(ctx: Ctx): Router {
  const r = Router();
  // Con un comercio identificado, todas sus páginas avisan cuando le entra un pedido nuevo.
  const alertRoot = (m: any) => html`<div id="offer-alert-root" data-merchant="${m.id}" data-style="${m.alert_style ?? 'cartel'}" data-sound="${m.alert_sound === 0 ? '0' : '1'}" data-interval="5000"></div><script data-run>${raw(OFFER_ALERT_JS)}</script>`;
  const page = (title: string, body: Raw, m?: any) => layout({ title, demo: ctx.demoMode, section: 'comercio' }, m ? html`${body}${alertRoot(m)}` : body);

  r.use((req, res, next) => {
    if (!ctx.demoMode) {
      return res.status(503).send(page('Portal de comercios', html`<h1>Portal de comercios</h1><p>La autenticación de comercios está pendiente de implementación. El portal solo está disponible en modo demo.</p>`));
    }
    next();
  });

  r.get('/', (_req, res) => {
    const ms = all<any>(ctx.db, 'SELECT id, trade_name, status FROM merchants ORDER BY is_operator, trade_name');
    res.send(page('Portal de comercios', html`<h1>Portal de comercios</h1>
      <p class="notice small"><strong>Demo:</strong> se entra sin contraseña eligiendo un comercio ficticio. Para operar falta la autenticación real de cada comercio.</p>
      <ul class="grid" style="list-style:none;padding:0">${ms.map((m) => {
        const n = pendingOffersForMerchant(ctx, m.id).length;
        return html`<li><form class="card stack" method="post" action="/comercio/entrar"><input type="hidden" name="id" value="${m.id}">
        <div><h2 style="margin:0;font-size:18px">${m.trade_name}</h2><p class="row" style="margin:6px 0 0"><span class="badge sim">ficticio</span><span class="badge">${m.status}</span></p></div>
        <p style="margin:0">${n ? html`<strong>${n} pedido${n === 1 ? '' : 's'} para responder</strong>` : html`<span class="muted">Sin pedidos para responder</span>`}</p><button class="${n ? '' : 'secondary'}" aria-label="Entrar como ${m.trade_name}">Entrar</button></form></li>`;
      })}</ul>`));
  });

  r.post('/entrar', (req, res) => {
    const m = get(ctx.db, 'SELECT id FROM merchants WHERE id = ?', String(req.body.id));
    if (!m) return res.redirect(303, '/comercio');
    setCookie(res, 'merchant', String(req.body.id), 60 * 60 * 8);
    res.redirect(303, '/comercio/panel');
  });

  const auth = (req: Request, res: Response, next: NextFunction) => {
    const id = cookies(req).merchant;
    const m = id && get<any>(ctx.db, 'SELECT * FROM merchants WHERE id = ?', id);
    if (!m) return res.redirect(303, '/comercio');
    res.locals.merchant = m;
    next();
  };

  r.get('/panel', auth, (req, res) => {
    const m = res.locals.merchant;
    const offers = pendingOffersForMerchant(ctx, m.id);
    const orders = merchantOrders(ctx, m.id);
    const tickets = ticketsForMerchant(ctx, m.id);
    const withdrawals = withdrawalsForMerchant(ctx, m.id);
    const msg = req.query.msg ? [String(req.query.msg)] : undefined;
    const active = orders.filter((o: any) => ['aceptado_por_comercio', 'confirmado', 'demo_completada', 'enviado', 'listo_para_retiro'].includes(o.status)).length;
    const rejectReasons = listReasons(ctx, { kind: 'rechazo', forMerchant: true });
    res.send(page(m.trade_name, html`<div class="page-head"><h1>${m.trade_name}</h1><a class="btn secondary" href="/comercio/inventario">Actualizar inventario</a></div>
      ${m.is_demo ? html`<p><span class="badge sim">Comercio ficticio de demostración</span></p>` : ''}
      ${errorsBox(msg)}
      <div class="tiles">
        <div class="card tile"><div class="small muted">Pedidos para responder</div><div class="kpi">${offers.length}</div></div>
        <div class="card tile"><div class="small muted">Pedidos en curso</div><div class="kpi">${active}</div></div>
        <div class="card tile"><div class="small muted">Reclamos derivados</div><div class="kpi">${tickets.length}</div></div>
        <div class="card tile"><div class="small muted">Arrepentimientos</div><div class="kpi">${withdrawals.length}</div></div>
      </div>
      <h2>Pedidos para aceptar</h2>
      <p class="small muted">Solo ves productos, cantidades y zona. Los datos del comprador se comparten si aceptás y la compra se confirma.</p>
      ${offers.length === 0 ? html`<p class="card muted">No hay pedidos para responder.</p>` : offers.map((o: any) => html`
        <div class="card" id="oferta-${o.attempt_id}" style="margin-bottom:12px"><p><strong>Zona:</strong> CP ${o.postal_code} ${o.locality ?? ''} · <strong>${o.delivery_method === 'envio' ? 'Envío a domicilio' : 'Retiro en el local'}</strong> · Responder antes de ${fmtDate(o.deadline_at)}</p>
        <ul>${o.items.map((i: any) => html`<li>${i.quantity} × ${i.name_snapshot} (${i.presentation_snapshot}) · ${i.sku}</li>`)}</ul>
        <form method="post" action="/comercio/ofertas/${o.attempt_id}"><button name="decision" value="aceptar">Aceptar y reservar stock</button></form>
        <details style="margin-top:10px"><summary>No puedo tomarlo</summary>
        <form method="post" action="/comercio/ofertas/${o.attempt_id}" style="display:flex;flex-wrap:wrap;gap:8px;align-items:end;margin-top:8px">
          <div style="flex:1;min-width:200px"><label for="code-${o.attempt_id}">No puedo tomarlo porque…</label><select id="code-${o.attempt_id}" name="decision">
            ${rejectReasons.map((r) => html`<option value="${r.code}">${r.label}</option>`)}</select></div>
          <div style="flex:1;min-width:200px"><label for="reason-${o.attempt_id}">Detalle (obligatorio si elegís "otro")</label><input id="reason-${o.attempt_id}" name="reason"></div>
          <button class="secondary">Rechazar</button>
        </form></details></div>`)}
      <details class="card" style="margin:12px 0"><summary><strong>Cómo te avisamos de un pedido nuevo</strong> · ${m.alert_style === 'popup' ? 'aviso en una esquina' : 'cartel en el medio de la pantalla'}${m.alert_sound === 0 ? ', sin sonido' : ', con sonido'}</summary>
        <form method="post" action="/comercio/avisos">
          <fieldset><legend class="sr-only">Tipo de aviso</legend><div class="choices">
            <label class="choice"><input type="radio" name="style" value="cartel" ${raw(m.alert_style !== 'popup' ? 'checked' : '')}><span><strong>Cartel grande</strong><span class="small muted">Aparece en el medio de la pantalla e interrumpe lo que estés haciendo hasta que lo atiendas.</span></span></label>
            <label class="choice"><input type="radio" name="style" value="popup" ${raw(m.alert_style === 'popup' ? 'checked' : '')}><span><strong>Aviso en una esquina</strong><span class="small muted">Aparece abajo a la derecha y te deja seguir trabajando.</span></span></label>
          </div></fieldset>
          <label class="inline"><input type="checkbox" name="sound" value="1" ${raw(m.alert_sound !== 0 ? 'checked' : '')}> <span>Sonido hasta que lo atiendas</span></label>
          <p class="small muted">Dejá esta página abierta: revisamos cada 5 segundos. El navegador solo deja sonar después de que toques la página una vez; si hace falta, el aviso muestra "Activar sonido".</p>
          <p class="row"><button>Guardar</button><button type="button" class="secondary" data-offer-alert-test>Probar aviso</button></p>
        </form></details>
      <h2>Mis pedidos</h2>
      <div class="tablewrap"><table><thead><tr><th>Pedido</th><th>Estado</th><th>Total</th><th>Factura</th><th></th></tr></thead><tbody>
      ${orders.map((o: any) => html`<tr><td>${o.public_code}</td><td>${STATUS_LABEL[o.status as keyof typeof STATUS_LABEL]}${o.is_simulation ? html` <span class="badge sim">simulado</span>` : ''}</td><td>${money(o.total_cents)}</td><td>${o.is_simulation ? 'No corresponde (demo)' : o.invoice_status}</td><td><a href="/comercio/pedidos/${o.id}" aria-label="Ver pedido ${o.public_code}">Ver</a></td></tr>`)}
      </tbody></table></div>
      <h2>Consultas y reclamos derivados por CanCat</h2>
      ${tickets.length ? html`<ul>${tickets.map((t: any) => html`<li>${t.code} · ${t.kind} · pedido ${t.public_code ?? '-'} · ${t.status}: ${t.message}</li>`)}</ul>` : html`<p>Sin derivaciones.</p>`}
      <h2>Solicitudes de arrepentimiento</h2>
      ${withdrawals.length ? html`<ul>${withdrawals.map((w: any) => html`<li>${w.code} · pedido ${w.public_code ?? '-'} · ${fmtDate(w.created_at)} · ${w.status}</li>`)}</ul>` : html`<p>Sin solicitudes.</p>`}`, m));
  });

  r.post('/ofertas/:id', auth, async (req, res, next) => {
    const d = String(req.body.decision);
    if (!d) return res.redirect(303, '/comercio/panel');
    try {
      await respondToOffer(ctx, Number(req.params.id), res.locals.merchant.id, d as any, String(req.body.reason ?? '') || undefined);
      res.redirect(303, '/comercio/panel');
    } catch (e) {
      if (e instanceof OfferError) return res.redirect(303, `/comercio/panel?msg=${encodeURIComponent(e.message)}`);
      next(e);
    }
  });

  /** Ofertas pendientes para el aviso de pedido nuevo. Solo zona, modalidad y productos. */
  r.get('/ofertas/estado', auth, (_req, res) => {
    const m = res.locals.merchant;
    const ofertas = pendingOffersForMerchant(ctx, m.id).map((o: any) => ({
      id: String(o.attempt_id), cp: o.postal_code, localidad: o.locality ?? '', modo: o.delivery_method, vence: o.deadline_at,
      items: o.items.map((i: any) => ({ cantidad: i.quantity, nombre: i.name_snapshot })),
    }));
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.send(JSON.stringify({ ofertas, estilo: m.alert_style ?? 'cartel', sonido: m.alert_sound !== 0 }));
  });

  r.post('/avisos', auth, (req, res) => {
    const m = res.locals.merchant;
    const style = req.body.style === 'popup' ? 'popup' : 'cartel';
    run(ctx.db, 'UPDATE merchants SET alert_style = ?, alert_sound = ?, updated_at = ? WHERE id = ?', style, req.body.sound === '1' ? 1 : 0, ctx.clock.now().toISOString(), m.id);
    res.redirect(303, '/comercio/panel');
  });

  r.get('/pedidos/:id', auth, (req, res) => {
    const m = res.locals.merchant;
    const v = merchantOrderView(ctx, m.id, req.params.id);
    if (!v) return res.status(404).send(page('Pedido', html`<p>Pedido no encontrado.</p>`));
    const cancelReasons = listReasons(ctx, { kind: 'cancelacion', forMerchant: true });
    const byMerchant = deliveredByMerchant(ctx, req.params.id);
    const { order, items, buyer, invoice } = v;
    const msg = req.query.msg ? [String(req.query.msg)] : undefined;
    res.send(page(`Pedido ${order.public_code}`, html`<p><a href="/comercio/panel">← Panel</a></p>
      <h1>Pedido ${order.public_code}</h1>${errorsBox(msg)}
      ${order.is_simulation ? html`<div class="notice"><strong>Recorrido de demostración (simulado).</strong> No hubo pago ni venta: no se descontó stock y no corresponde factura. Los pasos de entrega quedan registrados como simulados.</div>` : ''}
      <p>Estado: <strong>${STATUS_LABEL[order.status as keyof typeof STATUS_LABEL]}</strong> · ${order.delivery_estimate ?? ''}</p>
      <ul>${items.map((i: any) => html`<li>${i.quantity} × ${i.name_snapshot} (${i.presentation_snapshot}) · ${money(i.unit_price_cents * i.quantity)}</li>`)}</ul>
      <p>Envío: ${money(order.shipping_cents)} · ${order.payment_status === 'capturado' ? 'Total cobrado al cliente' : order.is_simulation ? 'Total de referencia (no cobrado)' : 'Total del pedido (sin cobro registrado)'}: <strong>${money(order.total_cents)}</strong></p>
      ${order.discount_cents ? html`<p class="small">Cupón ${order.coupon_code} (${order.origin}): descuento de ${money(order.discount_cents)} absorbido por ${order.discount_funded_by === 'cancat' ? 'CanCat, que te lo compensa' : order.discount_funded_by}.</p>` : ''}
      <div class="card"><h2>Comprador</h2>${buyer ? html`
        <p>${buyer.full_name}<br>Teléfono: ${buyer.phone}<br>DNI/CUIT: ${buyer.document_number ?? 'no informado'}
        ${buyer.street_address ? html`<br>Domicilio: ${buyer.street_address} (CP ${order.postal_code}) ${buyer.address_notes ?? ''}` : ''}</p>
        <p class="small ${buyer.marketing_consent ? 'ok' : 'warn'}">${buyer.marketing_consent
          ? 'El comprador aceptó recibir promociones de tu comercio a través de CanCat. Las envía CanCat: no recibís su correo.'
          : 'El comprador NO aceptó recibir promociones: usá estos datos solo para vender, facturar y entregar este pedido.'}</p>
        <p class="small muted">El correo del comprador lo gestiona CanCat y no se comparte con comercios. Las comunicaciones del pedido las envía CanCat.</p>`
        : html`<p class="muted">Los datos del comprador se comparten cuando la compra queda confirmada.</p>`}</div>
      ${buyer ? html`
      <div class="card"><h2>Entrega</h2>
        ${order.status === 'entregado' ? html`<p class="ok">Entregado ${fmtDate(order.delivered_at)}${order.delivery_verified_by ? html` · ${VERIFICATION_LABEL[order.delivery_verified_by] ?? order.delivery_verified_by}` : ' · sin verificación'}.</p>` : html`
        <form method="post" action="/comercio/pedidos/${order.id}/estado" style="display:flex;flex-wrap:wrap;gap:8px">
          ${order.delivery_method === 'envio' ? html`<button name="action" value="enviado">Marcar enviado</button>` : html`<button name="action" value="listo_para_retiro">Listo para retirar</button>`}
        </form>
        ${byMerchant ? html`<form method="post" action="/comercio/pedidos/${order.id}/estado" class="row" style="align-items:end;margin-top:10px">
          <input type="hidden" name="action" value="entregado">
          <div style="width:180px"><label for="deliveryCode" style="margin-top:0">Código de entrega</label><input id="deliveryCode" name="deliveryCode" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" autocomplete="off" required></div>
          <button>Marcar entregado</button></form>
        <p class="small muted">Pedile al comprador el código de 4 dígitos que ve en su pedido${order.delivery_method === 'retiro' ? ' cuando retire' : ' al entregar'}. Sin ese código no se puede marcar como entregado.</p>`
        : html`<p class="small muted">Envío por operador logístico: la entrega la informa su seguimiento.</p>`}`}
        ${['entregado', 'cancelado'].includes(order.status) ? '' : html`<details style="margin-top:12px"><summary>No puedo cumplir este pedido</summary>
        <form method="post" action="/comercio/pedidos/${order.id}/estado" style="display:flex;flex-wrap:wrap;gap:8px;align-items:end;margin-top:8px">
          <input type="hidden" name="action" value="cancelar">
          <div style="flex:1;min-width:220px"><label for="cancel-code">Motivo</label><select id="cancel-code" name="reasonCode" required>
            ${cancelReasons.map((r) => html`<option value="${r.code}">${r.label}${r.responsible === 'comercio' ? '' : ` (${RESPONSIBLES[r.responsible]})`}</option>`)}</select></div>
          <div style="flex:1;min-width:220px"><label for="cancel-note">Detalle</label><input id="cancel-note" name="note"></div>
          <button class="secondary">Cancelar el pedido</button>
        </form>
        <p class="small muted">Si la causa no es tuya (comprador, operador logístico, fuerza mayor), no cuenta en tu puntaje: CanCat la revisa con la evidencia del caso.</p></details>`}</div>
      ${order.is_simulation ? html`<div class="card"><h2>Factura</h2><p>No corresponde: pedido de demostración, sin venta.</p></div>` : html`<div class="card"><h2>Factura</h2>
        ${invoice?.invoice_number ? html`<p>Informada: ${invoice.invoice_type} ${invoice.invoice_number} (${fmtDate(invoice.informed_at)}). No verificada por CanCat.</p>` : html`<p>Emití la factura desde tu sistema de facturación y luego informala acá.</p>`}
        <form method="post" action="/comercio/pedidos/${order.id}/factura" style="display:flex;flex-wrap:wrap;gap:8px;align-items:end">
          <div><label for="type">Tipo</label><select id="type" name="type"><option>B</option><option>A</option><option>C</option></select></div>
          <div><label for="number">Número</label><input id="number" name="number" placeholder="00001-00000001"></div>
          <button>Informar factura</button></form></div>`}` : ''}`, m));
  });

  r.post('/pedidos/:id/estado', auth, async (req, res) => {
    const a = String(req.body.action);
    if (!['enviado', 'listo_para_retiro', 'entregado', 'cancelar'].includes(a)) return res.redirect(303, `/comercio/pedidos/${req.params.id}`);
    try {
      const out = merchantUpdateFulfillment(ctx, res.locals.merchant.id, req.params.id, a as any, String(req.body.note ?? '').trim() || undefined, req.body.reasonCode ? String(req.body.reasonCode) : undefined, req.body.deliveryCode ? String(req.body.deliveryCode) : undefined);
      // Sin cobro: se busca otro vendedor. Con cobro: no se reasigna, se deriva a atención.
      if (out.reassign) await offerNext(ctx, req.params.id);
      if (out.escalate) await escalatePaidCancellation(ctx, req.params.id);
      if (out.reassign || a === 'cancelar') return res.redirect(303, '/comercio/panel');
      res.redirect(303, `/comercio/pedidos/${req.params.id}`);
    } catch (e: any) {
      res.redirect(303, `/comercio/pedidos/${req.params.id}?msg=${encodeURIComponent(e.message)}`);
    }
  });

  r.post('/pedidos/:id/factura', auth, (req, res) => {
    try {
      merchantReportInvoice(ctx, res.locals.merchant.id, req.params.id, String(req.body.type ?? ''), String(req.body.number ?? '').trim());
      res.redirect(303, `/comercio/pedidos/${req.params.id}`);
    } catch (e: any) {
      res.redirect(303, `/comercio/pedidos/${req.params.id}?msg=${encodeURIComponent(e.message)}`);
    }
  });

  r.get('/inventario', auth, (_req, res) => {
    const m = res.locals.merchant;
    const rows = all<any>(
      ctx.db,
      `SELECT p.id, p.name, p.presentation, i.quantity, i.offered, i.updated_at FROM products p
         LEFT JOIN merchant_inventory i ON i.product_id = p.id AND i.merchant_id = ? ORDER BY p.name`,
      m.id,
    );
    res.send(page('Inventario', html`<p><a href="/comercio/panel">← Panel</a></p><h1>Inventario de ${m.trade_name}</h1>
      <p class="small muted">Mantenerlo actualizado mejora la precisión de la asignación. No se pide ni se usa tu precio de venta.</p>
      <div class="tablewrap"><table><thead><tr><th>Producto</th><th>Actualizado</th><th>Stock / ofrecido</th></tr></thead><tbody>
      ${rows.map((r) => html`<tr><td>${r.name}<br><span class="small muted">${r.presentation}</span></td><td>${fmtDate(r.updated_at)}</td>
        <td><form method="post" action="/comercio/inventario" style="display:flex;gap:8px;align-items:center"><input type="hidden" name="productId" value="${r.id}">
        <input aria-label="Stock" type="number" min="0" name="quantity" value="${r.quantity ?? 0}" style="width:90px">
        <label class="inline"><input type="checkbox" name="offered" value="1" ${r.offered === 0 ? '' : 'checked'}> Ofrecido</label>
        <button class="secondary">Guardar</button></form></td></tr>`)}
      </tbody></table></div>`, m));
  });

  r.post('/inventario', auth, (req, res) => {
    try {
      updateInventory(ctx, res.locals.merchant.id, String(req.body.productId), Number(req.body.quantity), req.body.offered === '1');
    } catch { /* cantidad inválida: se ignora */ }
    res.redirect(303, '/comercio/inventario');
  });

  return r;
}
