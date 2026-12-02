import { Router, Request } from 'express';
import { STORE_CONFIG } from '../../config/defaults.js';
import { Ctx } from '../../context.js';
import { createTicket, requestWithdrawal } from '../../services/customer-care.js';
import { PRIVACY_NOTICE_VERSION } from '../../services/orders.js';
import { cfg, errorsBox, html, layout, Raw } from '../html.js';

const PEND = (what: string) => html`<span class="pending">A completar antes de operar: ${what}</span>`;
const DRAFT = html`<p class="warn small"><strong>Borrador para revisión legal.</strong> Este texto es orientativo y debe validarlo un abogado antes de operar con pedidos reales.</p>`;

export function careRoutes(ctx: Ctx): Router {
  const r = Router();
  const page = (title: string, body: Raw) => layout({ title, demo: ctx.demoMode, section: 'tienda' }, body);

  // ---------- Botón de arrepentimiento ----------
  const withdrawalForm = (values: any = {}, errors?: string[]) => page('Botón de arrepentimiento', html`
    <h1>Botón de arrepentimiento</h1>
    <p>Podés revocar tu compra dentro de los <strong>${STORE_CONFIG.withdrawalDays} días corridos</strong> contados desde que recibiste el producto o desde que se confirmó la compra, lo que haya ocurrido último. No necesitás registrarte ni explicar el motivo. Los gastos de devolución del producto no están a tu cargo.</p>
    <p>Al enviar este formulario te damos en el momento un <strong>código de gestión</strong> y te lo mandamos por correo.</p>
    <p class="small muted">La ley prevé excepciones (por ejemplo, productos ya usados o consumidos, o perecederos). Igual registramos tu solicitud y la revisa una persona: nunca se rechaza automáticamente.</p>
    ${errorsBox(errors)}
    <form method="post" action="/arrepentimiento" class="card">
      <label for="orderCode">Número de pedido (si lo tenés)</label><input id="orderCode" name="orderCode" value="${values.orderCode ?? ''}" placeholder="CC-XXXXXXXX">
      <label for="fullName">Nombre y apellido</label><input id="fullName" name="fullName" required value="${values.fullName ?? ''}">
      <label for="email">Correo electrónico usado en la compra</label><input id="email" name="email" type="email" required value="${values.email ?? ''}">
      <label for="phone">Teléfono (opcional)</label><input id="phone" name="phone" value="${values.phone ?? ''}">
      <label for="reason">Comentario (opcional)</label><textarea id="reason" name="reason" rows="3">${values.reason ?? ''}</textarea>
      <p><button>Solicitar arrepentimiento</button></p>
    </form>`);

  r.get('/arrepentimiento', (req, res) => res.send(withdrawalForm({ orderCode: req.query.pedido })));
  r.post('/arrepentimiento', async (req, res) => {
    const input = {
      orderCode: String(req.body.orderCode ?? ''), fullName: String(req.body.fullName ?? ''),
      email: String(req.body.email ?? ''), phone: String(req.body.phone ?? ''), reason: String(req.body.reason ?? ''),
    };
    const out = await requestWithdrawal(ctx, input);
    if (!out.ok) return res.status(400).send(withdrawalForm(input, out.errors));
    res.send(page('Solicitud registrada', html`
      <h1>Recibimos tu solicitud</h1>
      <div class="card"><p>Código de gestión: <strong style="font-size:24px">${out.code}</strong></p>
      <p>Guardalo. También te lo enviamos a ${input.email}.</p>
      ${out.orderLinked ? html`<p>La vinculamos con el pedido ${input.orderCode.toUpperCase()}.</p>`
        : html`<p class="muted">No pudimos vincularla automáticamente con un pedido. Igual quedó registrada y la revisa una persona del equipo.</p>`}
      <p>Te vamos a contactar para coordinar la devolución del producto y el reintegro.</p></div>`));
  });

  // ---------- Atención ----------
  const helpForm = (values: any = {}, errors?: string[]) => page('Atención al cliente', html`
    <h1>Atención al cliente CanCat</h1>
    <p>CanCat recibe todas las consultas y reclamos sobre compras hechas en esta tienda, aunque el vendedor sea un comercio asociado. Si hace falta, lo gestionamos con el comercio y te respondemos nosotros.</p>
    <dl class="kv card" style="margin-bottom:16px"><dt>Correo</dt><dd>${cfg(STORE_CONFIG.support.email)}</dd><dt>Horario</dt><dd>${cfg(STORE_CONFIG.support.hours)}</dd><dt>Formulario</dt><dd>Siempre disponible, acá abajo.</dd></dl>
    ${errorsBox(errors)}
    <form method="post" action="/ayuda" class="card">
      <label for="kind">Tipo</label><select id="kind" name="kind"><option value="consulta">Consulta</option><option value="reclamo" ${values.kind === 'reclamo' ? 'selected' : ''}>Reclamo</option></select>
      <label for="orderCode">Número de pedido (opcional)</label><input id="orderCode" name="orderCode" value="${values.orderCode ?? ''}">
      <label for="fullName">Nombre y apellido</label><input id="fullName" name="fullName" required value="${values.fullName ?? ''}">
      <label for="email">Correo electrónico</label><input id="email" name="email" type="email" required value="${values.email ?? ''}">
      <label for="message">Mensaje</label><textarea id="message" name="message" rows="5" required>${values.message ?? ''}</textarea>
      <p><button>Enviar</button></p>
    </form>
    <p class="small">También podés presentar un reclamo ante la autoridad de defensa del consumidor: <a href="${STORE_CONFIG.consumerAgencyUrl}" target="_blank" rel="noopener">Defensa de las y los consumidores</a>.</p>`);

  r.get('/ayuda', (req, res) => res.send(helpForm({ orderCode: req.query.pedido })));
  r.post('/ayuda', async (req, res) => {
    const input = {
      kind: req.body.kind === 'reclamo' ? 'reclamo' as const : 'consulta' as const,
      orderCode: String(req.body.orderCode ?? ''), fullName: String(req.body.fullName ?? ''),
      email: String(req.body.email ?? ''), message: String(req.body.message ?? ''),
    };
    const out = await createTicket(ctx, input);
    if (!out.ok) return res.status(400).send(helpForm(input, out.errors));
    res.send(page('Recibimos tu mensaje', html`<h1>Recibimos tu ${input.kind}</h1><div class="card"><p>Código: <strong>${out.code}</strong></p><p>Te respondemos a ${input.email}.</p></div>`));
  });

  // ---------- Textos legales ----------
  r.get('/legales/privacidad', (_req, res) => res.send(page('Aviso de privacidad', html`
    <h1>Aviso de privacidad</h1>${DRAFT}
    <p class="small muted">Versión ${PRIVACY_NOTICE_VERSION}</p>
    <h2>Quién trata tus datos</h2>
    <p>${cfg(STORE_CONFIG.operator.legalName)} (CanCat), CUIT ${cfg(STORE_CONFIG.operator.cuit)}, con domicilio en ${cfg(STORE_CONFIG.operator.address)}, opera esta tienda y es responsable de los datos que nos das al comprar. El comercio asociado que acepta tu pedido pasa a ser responsable de los datos que le compartimos para venderte y entregarte.</p>
    <h2>Qué datos usamos y para qué</h2>
    <ul>
      <li><strong>Código postal, modalidad de entrega, productos y cantidades:</strong> para encontrar un comercio que pueda venderte y entregarte el pedido. Es lo único que pedimos antes de que un comercio acepte.</li>
      <li><strong>Correo electrónico:</strong> lo recibe y conserva CanCat para gestionar tu pedido y sus comunicaciones (avisos del pedido, consultas, reclamos y arrepentimiento). <strong>No se comparte con los comercios</strong>, ni con los candidatos ni con el vendedor. Si dejás tu correo para que te avisemos de una alternativa cuando ningún comercio pudo tomar el pedido, también lo conserva CanCat y solo lo usamos para ese único aviso.</li>
      <li><strong>Nombre, teléfono, domicilio (solo para envío) y DNI/CUIT (si lo das):</strong> los pedimos recién cuando un comercio aceptó tu pedido, y los recibe solo ese comercio para venderte, facturarte y entregarte el pedido.</li>
    </ul>
    <h2>Con quién los compartimos</h2>
    <ul>
      <li><strong>Comercios candidatos:</strong> mientras buscamos quién puede tomar tu pedido, los comercios consultados solo ven los productos, las cantidades, la zona (código postal) y la modalidad de entrega. No ven tu nombre ni tus datos de contacto.</li>
      <li><strong>Comercio vendedor:</strong> solo el comercio que aceptó tu pedido recibe tus datos de entrega y facturación (no tu correo), una vez completado el pedido, y únicamente para vender, facturar y entregar. Registramos cada vez que se le comparten.</li>
      <li><strong>Proveedores de CanCat</strong> (procesamiento de pagos, envío de correos, alojamiento): solo para prestar el servicio. ${PEND('completar con los proveedores efectivamente contratados y, si corresponde, informar transferencias internacionales.')}</li>
    </ul>
    <h2>Publicidad</h2>
    <p>Usar tu correo para gestionar el pedido no habilita a enviarte publicidad. Solo si lo aceptás en forma separada y opcional, CanCat puede enviarte promociones del comercio vendedor, sin compartirle tu correo. Comprar no requiere ese consentimiento y podés retirarlo cuando quieras escribiendo a <a href="/ayuda">Atención al cliente</a>.</p>
    <h2>Conservación</h2><p>${PEND('plazo de conservación según obligaciones legales y fiscales, a definir con asesoramiento profesional.')}</p>
    <h2>Tus derechos</h2>
    <p>Podés pedir acceso, rectificación, actualización o supresión de tus datos desde <a href="/ayuda">Atención al cliente</a>. El titular de los datos personales tiene la facultad de ejercer el derecho de acceso a los mismos en forma gratuita a intervalos no inferiores a seis meses, salvo que se acredite un interés legítimo al efecto conforme lo establecido en el artículo 14, inciso 3 de la Ley N° 25.326. La Agencia de Acceso a la Información Pública, en su carácter de órgano de control de la Ley N° 25.326, tiene la atribución de atender las denuncias y reclamos que interpongan quienes resulten afectados en sus derechos por incumplimiento de las normas vigentes en materia de protección de datos personales.</p>
    <p>Este aviso explica cómo usamos tus datos. No reemplaza ni limita los derechos que te reconoce la ley.</p>`)));

  r.get('/legales/terminos', (_req, res) => res.send(page('Términos y condiciones', html`
    <h1>Términos y condiciones de compra</h1>${DRAFT}
    <h2>Cómo funciona</h2>
    <p>CanCat opera esta tienda en línea, publica el catálogo y administra la experiencia de compra. Cada compra la concreta un comercio asociado (el <strong>vendedor</strong>), que factura y entrega o prepara el pedido para retiro. El vendedor se asigna automáticamente según cobertura, disponibilidad y capacidad de entrega, y te mostramos su identidad y datos antes de que confirmes la compra.</p>
    <h2>Precio y pago</h2>
    <p>El precio final, el costo de envío y los medios de pago se informan antes de confirmar. La compra queda confirmada recién cuando el vendedor aceptó el pedido y el pago fue procesado.</p>
    <h2>Entrega, cambios y devoluciones</h2><p>Ver <a href="/legales/cambios-y-devoluciones">Envíos, cambios y devoluciones</a>.</p>
    <h2>Arrepentimiento</h2><p>Podés revocar la compra dentro de los ${STORE_CONFIG.withdrawalDays} días corridos desde la entrega o la celebración del contrato, lo último que ocurra, desde el <a href="/arrepentimiento">botón de arrepentimiento</a>.</p>
    <h2>Atención</h2><p>CanCat recibe consultas y reclamos en <a href="/ayuda">Atención al cliente</a> y los gestiona con el vendedor cuando corresponde.</p>
    <h2>Responsabilidad</h2><p>Nada de estos términos limita los derechos que te reconoce la Ley de Defensa del Consumidor ni las responsabilidades que la ley asigne a CanCat o al comercio vendedor.</p>`)));

  r.get('/legales/cambios-y-devoluciones', (_req, res) => res.send(page('Envíos, cambios y devoluciones', html`
    <h1>Envíos, cambios y devoluciones</h1>${DRAFT}
    <ul>
      <li><strong>Envío o retiro:</strong> el costo y el plazo dependen del vendedor asignado y se muestran antes de confirmar.</li>
      <li><strong>Arrepentimiento:</strong> ${STORE_CONFIG.withdrawalDays} días corridos, sin costo para vos; los gastos de devolución están a cargo del vendedor.</li>
      <li><strong>Garantía:</strong> garantía legal para bienes nuevos cuando corresponda. Si un producto llega dañado o no es el pedido, avisanos desde <a href="/ayuda">Atención al cliente</a>.</li>
      <li><strong>Cambios por otros motivos:</strong> ${PEND('política comercial a definir por CanCat y la red de comercios.')}</li>
    </ul>`)));

  r.get('/legales/como-funciona', (_req, res) => res.send(page('Cómo funciona la venta', html`
    <h1>Cómo funciona la venta</h1>
    <ol>
      <li>Elegís productos y nos indicás tu código postal y si querés envío o retiro. Todavía no te pedimos datos personales.</li>
      <li>Buscamos automáticamente un comercio de nuestra red que cubra tu zona, tenga los productos y pueda entregarlos.</li>
      <li>Ese comercio confirma el pedido y su stock. Te mostramos quién es, el precio final, el costo y plazo de entrega, y recién ahí te pedimos tus datos, que solo recibe ese comercio.</li>
      <li>Confirmás y pagás. Recién ahí se concreta la venta y te enviamos un único correo de confirmación.</li>
      <li>Si ningún comercio puede tomarlo, te lo decimos en pantalla y no se cobra nada.</li>
    </ol>
    <p>La asignación se basa en criterios operativos objetivos (cobertura, disponibilidad, cumplimiento de plazos, atención) y rota entre comercios de desempeño equivalente.</p>`)));

  return r;
}
