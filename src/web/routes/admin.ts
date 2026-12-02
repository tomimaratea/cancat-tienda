import { Router, Request, Response, NextFunction } from 'express';
import { timingSafeEqual, createHash } from 'node:crypto';
import { ISSUE_KINDS, IssueKind, RESPONSIBLES, Responsible, SCORE_FACTORS, STORE_CONFIG } from '../../config/defaults.js';
import { Ctx } from '../../context.js';
import { all, get, run } from '../../db/index.js';
import { ORDER_STATUS, STATUS_LABEL } from '../../domain/states.js';
import { describeAttemptsForAdmin, processTimeouts } from '../../services/assignment.js';
import { money } from '../../services/core.js';
import { alternativeNoticeAvailable, alternativeNoticeRequest, notifyAlternative } from '../../services/orders.js';
import { resolveTicket } from '../../services/customer-care.js';
import { assignReviewer, IssueError, kindLabel, listReasons, reclassify, registerIssue, responsibleLabel, saveReason } from '../../services/issues.js';
import { activeOpsFilters, DELIVERY_STATES, filterOrders, FILTER_KEYS, listIssueEvents, OpsFilters, parseOpsFilters, summarizeEvents, toQuery } from '../../services/ops-filters.js';
import { explainScore } from '../../domain/scoring.js';
import { fallbackMinutes, OFFER_REASON, onboardingConfig, onboardingSummary } from '../../services/onboarding.js';
import { DeliveryError, registerVerifiedDelivery, VERIFICATION_LABEL } from '../../services/delivery.js';
import { getActiveConfig, recalculateAll, saveConfig } from '../../services/scores.js';
import { dashboard, reasonLabel, referenceBusinesses } from '../../services/dashboard.js';
import { simulateResponses, simulateScenario, SimulationError } from '../../services/simulation.js';
import { DemoClock } from '../../context.js';
import {
  COMMISSION_KINDS, COMMISSION_STATUS_LABEL, createOriginCode, currentDefaultPct, DashGroup, firstPurchasesForReview, listCommissions,
  monthlySettlement, ORIGIN_KINDS, originDashboard, recordPayout, referrerSummary, ReferralError, registerReturn, returnedByProduct, setCodePct, setDefaultPct,
} from '../../services/referrals.js';
import { cookies, setCookie } from '../cookies.js';
import { errorsBox, fmtDate, html, layout, raw, Raw } from '../html.js';

const digest = (s: string) => createHash('sha256').update(s).digest();


const pesos = (n: number) => money(n * 100).replace(/,00$/, '');
const sel = (on: boolean) => raw(on ? 'selected' : '');

/** Formulario de filtros internos (mismo para pedidos y eventos), con filtros activos y limpiar. */
function opsFilterUi(ctx: Ctx, action: string, f: OpsFilters, opts: { events: boolean; errors: string[]; count: number; noun: [string, string] }): Raw {
  const merchants = all<any>(ctx.db, 'SELECT id, trade_name FROM merchants ORDER BY trade_name');
  const reasons = listReasons(ctx, { includeInactive: true });
  const q = toQuery(f);
  const href = (over: Record<string, string>) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...q, ...over })) if (v) p.set(k, v);
    const str = p.toString();
    return str ? `${action}?${str}` : action;
  };
  const active = activeOpsFilters(ctx, f, pesos).filter((a) => opts.events || !a.keys.some((k) => k === 'tipo' || k === 'responsable'));
  return html`<form class="card filters-admin" method="get" action="${action}" aria-label="Filtros">
      <div><label for="f-desde">Desde</label><input id="f-desde" type="date" name="desde" value="${f.desde ?? ''}"></div>
      <div><label for="f-hasta">Hasta</label><input id="f-hasta" type="date" name="hasta" value="${f.hasta ?? ''}"></div>
      <div><label for="f-estado">Estado del pedido</label><select id="f-estado" name="estado"><option value="">Todos</option>
        ${Object.entries(STATUS_LABEL).map(([k, v]) => html`<option value="${k}" ${sel(f.estado === k)}>${v}</option>`)}</select></div>
      <div><label for="f-entrega">Estado de la entrega</label><select id="f-entrega" name="entrega"><option value="">Todos</option>
        ${Object.entries(DELIVERY_STATES).map(([k, v]) => html`<option value="${k}" ${sel(f.entrega === k)}>${v}</option>`)}</select></div>
      <div><label for="f-comercio">Comercio</label><select id="f-comercio" name="comercio"><option value="">Todos</option>
        ${merchants.map((m) => html`<option value="${m.id}" ${sel(f.comercio === m.id)}>${m.trade_name}</option>`)}</select></div>
      <div><label for="f-imin">Importe desde (ARS)</label><input id="f-imin" name="importe_min" inputmode="numeric" value="${f.importeMin ?? ''}"></div>
      <div><label for="f-imax">Importe hasta (ARS)</label><input id="f-imax" name="importe_max" inputmode="numeric" value="${f.importeMax ?? ''}"></div>
      <div><label for="f-motivo">Motivo</label><select id="f-motivo" name="motivo"><option value="">Todos</option>
        ${reasons.map((r) => html`<option value="${r.code}" ${sel(f.motivo === r.code)}>${r.label}</option>`)}</select></div>
      ${opts.events ? html`<div><label for="f-tipo">Tipo de evento</label><select id="f-tipo" name="tipo"><option value="">Todos</option>
        ${Object.entries(ISSUE_KINDS).map(([k, v]) => html`<option value="${k}" ${sel(f.tipo === k)}>${v}</option>`)}</select></div>
      <div><label for="f-resp">Responsable</label><select id="f-resp" name="responsable"><option value="">Todos</option>
        ${Object.entries(RESPONSIBLES).map(([k, v]) => html`<option value="${k}" ${sel(f.responsable === k)}>${v}</option>`)}</select></div>` : ''}
      <div><button>Filtrar</button></div>
    </form>
    ${errorsBox(opts.errors)}
    ${active.length ? html`<div class="active-filters" aria-label="Filtros activos"><span class="small muted">Filtros activos:</span>
      ${active.map((a) => html`<a class="fchip" href="${href(Object.fromEntries(a.keys.map((k) => [k, ''])))}" aria-label="Quitar filtro ${a.label}">${a.label} <span aria-hidden="true">×</span></a>`)}
      <a class="small" href="${action}">Limpiar filtros</a></div>` : ''}
    <p class="small muted" role="status">${opts.count} ${opts.count === 1 ? opts.noun[0] : opts.noun[1]}${active.length ? ' con estos filtros' : ''}</p>`;
}

const respBadge = (r: string) => html`<span class="badge ${r === 'comercio' ? 'badb' : r === 'a_determinar' ? 'warnb' : 'okb'}">${responsibleLabel(r)}</span>`;

/**
 * `openAccess` solo se usa en la demo que corre en el navegador del propio usuario
 * (página privada): ahí no hay servidor ni otros usuarios a los que proteger.
 */
export function adminRoutes(ctx: Ctx, adminToken: string | undefined, openAccess = false): Router {
  const r = Router();
  const NAV_BY_TITLE: Record<string, string> = { 'Comercios de referencia': 'Prospectos', 'Parámetros de asignación': 'Asignación' };
  const page = (title: string, body: Raw, nav?: string) =>
    layout({ title, demo: ctx.demoMode, section: 'admin', nav: nav ?? NAV_BY_TITLE[title] ?? (title.startsWith('Pedido ') ? 'Pedidos' : title.startsWith('Comercio ') ? 'Comercios' : undefined) }, body);

  r.use((req, res, next) => {
    if (openAccess) return next();
    if (!adminToken) {
      return res.status(503).send(page('Administración', html`<h1>Administración deshabilitada</h1><p>Definí la variable de entorno ADMIN_TOKEN para habilitar el panel.</p>`));
    }
    next();
  });

  r.get('/entrar', (_req, res) => res.send(page('Ingresar', html`<h1>Administración</h1>
    <form method="post" action="/admin/entrar" class="card"><label for="token">Token de administración</label><input id="token" name="token" type="password"><p><button>Ingresar</button></p></form>`)));
  r.post('/entrar', (req, res) => {
    const ok = timingSafeEqual(digest(String(req.body.token ?? '')), digest(adminToken!));
    if (!ok) return res.status(401).redirect(303, '/admin/entrar');
    setCookie(res, 'admin', createHash('sha256').update(`admin:${adminToken}`).digest('hex'), 60 * 60 * 8);
    res.redirect(303, '/admin');
  });

  const auth = (req: Request, res: Response, next: NextFunction) => {
    if (openAccess) return next();
    const expected = createHash('sha256').update(`admin:${adminToken}`).digest('hex');
    const got = cookies(req).admin ?? '';
    if (got.length !== expected.length || !timingSafeEqual(Buffer.from(got), Buffer.from(expected))) {
      return res.redirect(303, '/admin/entrar');
    }
    next();
  };
  r.use(auth);

  r.get('/', (req, res) => {
    const d = dashboard(ctx);
    const k = d.kpis;
    const pct = (x: number | null) => (x === null ? '-' : `${Math.round(x * 100)} %`);
    const num = (x: number | null, unit: string) => (x === null ? '-' : `${x < 10 ? x.toFixed(1) : Math.round(x)} ${unit}`);
    const tile = (label: string, value: string, sub?: string) => html`<div class="card tile"><div class="small muted">${label}</div><div class="kpi">${value}</div>${sub ? html`<div class="small muted">${sub}</div>` : ''}</div>`;
    const maxReason = Math.max(1, ...d.reasons.map((r) => r.n));
    const demo = ctx.demoMode && ctx.clock instanceof DemoClock;
    const msg = req.query.msg ? String(req.query.msg) : '';
    res.send(page('Tablero', html`<div class="page-head"><h1>Tablero de control</h1>${demo ? html`<span class="small muted">Reloj de la demo: ${fmtDate(d.now)}</span>` : ''}</div>
      ${msg ? html`<p class="success" role="status">${msg}</p>` : ''}
      ${ctx.demoMode ? html`<p class="notice small"><strong>Datos ficticios.</strong> Comercios, compradores y pedidos de esta demo son simulados. Los comercios reales relevados figuran solo en <a href="/admin/prospectos">Prospectos</a>, como no adheridos. Los recorridos de demo nunca cuentan como ventas.</p>` : ''}
      ${demo ? html`<details class="card demo-panel"><summary>Simulador de la demo</summary>
        <div class="row">
          <form method="post" action="/admin/demo/generar"><button>Generar 30 pedidos simulados (14 días)</button></form>
          <form method="post" action="/admin/demo/responder"><button class="secondary">Simular respuestas pendientes</button></form>
          <form method="post" action="/admin/demo/avanzar"><input type="hidden" name="min" value="15"><button class="secondary">Adelantar 15 min</button></form>
          <form method="post" action="/admin/demo/avanzar"><input type="hidden" name="min" value="120"><button class="secondary">Adelantar 2 h</button></form>
          <form method="post" action="/admin/demo/avanzar"><input type="hidden" name="min" value="1440"><button class="secondary">Adelantar 1 día</button></form>
        </div><p class="small muted">Adelantar el reloj vence ofertas sin respuesta (pasa al siguiente comercio), reservas sin pago y mueve los envíos simulados.</p></details>` : ''}
      <h2>Pedidos y ventas</h2>
      <div class="tiles">
        ${tile('Pedidos', String(k.pedidos), `${k.enCurso} en curso`)}
        ${tile('Ventas confirmadas (pago capturado)', String(k.confirmados), money(k.ventasCents))}
        <div class="card tile" style="background:var(--demo);color:var(--demo-ink)"><div class="small">Recorridos demo completados <span class="badge sim">simulado</span></div><div class="kpi">${k.demosCompletadas}</div><div class="small">No son ventas: sin pago, stock ni factura</div></div>
        ${tile('Sin comercio disponible', String(k.sinComercio), `${k.reservaVencida} reservas vencidas sin pago`)}
      </div>
      <h2>Asignación y cumplimiento</h2>
      <div class="tiles">
        ${tile('Asignados al 1.er intento', pct(k.asignadosPrimerIntento), `${num(k.intentosPromedio, 'intentos')} en promedio`)}
        ${tile('Hasta que un comercio acepta', num(k.minutosHastaAceptacion, 'min'), `respuesta media ${num(k.minutosRespuestaComercio, 'min')}`)}
        ${tile('Hasta la confirmación', num(k.minutosHastaConfirmacion, 'min'), 'desde que el cliente inicia')}
        ${tile('Confirmación a entrega', num(k.horasHastaEntrega, 'h'), `${k.entregados} entregados · ${k.entregasSimuladas} entregas simuladas`)}
      </div>
      <h2>Atención</h2>
      <div class="tiles">
        ${tile('Reclamos y consultas', `${k.reclamosAbiertos} abiertos`, `${k.reclamosResueltos} resueltos · ${num(k.horasResolucion, 'h')} promedio`)}
        ${tile('Arrepentimientos', String(k.arrepentimientos))}
        ${tile('Descuentos absorbidos por CanCat', money(k.descuentoCanCatCents), 'cupones de origen')}
      </div>

      <h2>Comercios adheridos</h2>
      <p class="small muted">Puntaje = desempeño operativo (no usa volumen mayorista ni precios). <a href="/admin/prospectos">Ver comercios de referencia no adheridos</a>.</p>
      <div class="tablewrap"><table><thead><tr><th>Comercio</th><th>Estado</th><th>Envíos</th><th>Puntaje</th><th>Ofertas</th><th>Aceptó</th><th>Rechazos (motivo)</th><th>Sin respuesta</th><th>Resp. media</th><th>Ventas</th><th>Demos</th><th>Entregas a tiempo</th><th>Reclamos (atribuibles)</th></tr></thead><tbody>
      ${d.merchants.map((m) => html`<tr><td><a href="/admin/comercios/${m.id}">${m.trade_name}</a>${m.is_demo ? html` <span class="badge sim">ficticio</span>` : ''}<br><span class="small muted">${m.locality ?? ''} · ${m.distanceToCenterKm.toFixed(1)} km de El Cantón</span></td>
        <td><span class="badge">${m.status}</span></td><td class="small">${m.delivery_mode === 'propia' ? 'Reparto propio' : 'Tercerizado'}</td>
        <td>${m.score ?? '-'}</td><td>${m.offers}</td><td>${m.offers ? `${m.accepted} (${Math.round((m.accepted / m.offers) * 100)} %)` : '0'}</td>
        <td class="small">${m.rejections.length ? m.rejections.map(([c, n]: [string, number]) => html`${reasonLabel(ctx, c)}: ${n}<br>`) : '-'}</td>
        <td>${m.noResponse}</td><td>${m.avgResponseMin === null ? '-' : `${m.avgResponseMin.toFixed(1)} min`}</td>
        <td>${m.sold}</td><td>${m.demos}</td><td>${m.delivered ? `${m.onTime}/${m.delivered}` : '-'}</td><td>${m.claims} (${m.claimsAttributable})</td></tr>`)}
      </tbody></table></div>

      <div class="grid-wide">
        <div class="card"><h2>Por qué no se tomaron pedidos</h2>
          ${d.reasons.length ? d.reasons.map((r) => html`<div class="bar-row" title="${r.label}: ${r.n}"><span class="bar-label">${r.label}</span><span class="bar-track"><span class="bar" style="width:${Math.round((r.n / maxReason) * 100)}%"></span></span><span class="bar-value">${r.n}</span></div>`) : html`<p class="muted">Todavía no hay rechazos.</p>`}
        </div>
        <div class="card"><h2>Origen de las compras (cupones)</h2>
          <div class="tablewrap"><table><thead><tr><th>Origen</th><th>Cupón</th><th>Pedidos</th><th>Confirmados</th><th>Demos</th><th>Ventas</th><th>Descuento CanCat</th></tr></thead><tbody>
          ${d.origins.map((o) => html`<tr><td>${o.origin}</td><td>${o.coupon_code ?? '-'}</td><td>${o.pedidos}</td><td>${o.confirmados}</td><td>${o.demos}</td><td>${money(o.ventas_cents)}</td><td>${money(o.descuento_cancat_cents)}</td></tr>`)}
          </tbody></table></div></div>
      </div>

      <h2>Últimos pedidos y orden de asignación</h2>
      <div class="tablewrap"><table><thead><tr><th>Pedido</th><th>Creado</th><th>Estado</th><th>Origen</th><th>Recorrido de asignación</th></tr></thead><tbody>
      ${d.recent.map((o) => html`<tr><td><a href="/admin/pedidos/${o.id}">${o.public_code}</a><br><span class="small muted">CP ${o.postal_code} · ${o.delivery_method}</span></td><td class="small">${fmtDate(o.created_at)}</td>
        <td>${STATUS_LABEL[o.status as keyof typeof STATUS_LABEL]}${o.is_simulation ? html` <span class="badge">simulado</span>` : ''}${o.cancel_reason ? html`<br><span class="small muted">${o.cancel_reason}</span>` : ''}</td><td>${o.origin ?? '-'}</td>
        <td class="small">${o.chain.length ? o.chain.map((c: any) => html`<div>${c.n}. ${c.merchant}: <strong class="${c.outcome === 'aceptado' ? 'ok' : c.outcome === 'pendiente' ? '' : 'warn'}">${c.outcome === 'aceptado' ? 'aceptó' : c.outcome === 'pendiente' ? 'esperando respuesta' : c.reason}</strong>${c.minutes === null ? '' : ` · ${c.minutes.toFixed(0)} min`}</div>`) : html`<span class="muted">ningún comercio elegible</span>`}</td></tr>`)}
      </tbody></table></div>

      <h2>Reclamos y resoluciones</h2>
      <div class="tablewrap"><table><thead><tr><th>Código</th><th>Tipo</th><th>Pedido</th><th>Comercio</th><th>Recibido</th><th>Estado</th><th>Resolución</th></tr></thead><tbody>
      ${d.tickets.map((t) => html`<tr><td>${t.code}</td><td>${t.kind}</td><td>${t.public_code ?? '-'}</td><td>${t.trade_name ?? '-'}</td><td class="small">${fmtDate(t.created_at)}</td><td>${t.status}</td>
        <td class="small">${t.resolved_at ? html`${t.resolution_note} (${Math.round((Date.parse(t.resolved_at) - Date.parse(t.created_at)) / 3600000)} h)${t.attributable_to_merchant ? html` <strong>· atribuible al comercio</strong>` : ''}` : html`<a href="/admin/atencion">Resolver</a>`}</td></tr>`)}
      </tbody></table></div>`));
  });

  r.post('/demo/generar', async (_req, res) => {
    try {
      const s = await simulateScenario(ctx, 30, 14, Math.floor(Math.random() * 1e9));
      res.redirect(303, `/admin?msg=${encodeURIComponent(`Simulados ${s.pedidos} pedidos: ${s.demosCompletadas} recorridos demo completados (sin venta real), ${s.sinComercio} sin comercio, ${s.reclamos} consultas/reclamos.`)}`);
    } catch (e) {
      if (e instanceof SimulationError) return res.redirect(303, `/admin?msg=${encodeURIComponent(e.message)}`);
      throw e;
    }
  });
  r.post('/demo/responder', async (_req, res) => {
    try {
      const n = await simulateResponses(ctx);
      res.redirect(303, `/admin?msg=${encodeURIComponent(`${n} respuesta(s) simulada(s).`)}`);
    } catch (e) {
      if (e instanceof SimulationError) return res.redirect(303, `/admin?msg=${encodeURIComponent(e.message)}`);
      throw e;
    }
  });
  r.post('/demo/avanzar', async (req, res) => {
    if (!(ctx.demoMode && ctx.clock instanceof DemoClock)) return res.redirect(303, '/admin');
    const min = Math.min(10080, Math.max(1, Number(req.body.min) || 15));
    ctx.clock.advanceMinutes(min);
    const r2 = await processTimeouts(ctx);
    res.redirect(303, `/admin?msg=${encodeURIComponent(`Reloj adelantado ${min} min: ${r2.expiredOffers} ofertas vencidas, ${r2.expiredReservations} reservas vencidas, ${r2.shipmentsAdvanced} movimientos de envíos.`)}`);
  });

  r.get('/prospectos', (_req, res) => {
    const refs = referenceBusinesses(ctx);
    res.send(page('Comercios de referencia', html`<h1>Comercios de referencia (no adheridos)</h1>
      <div class="card"><p><strong>Estos comercios son reales y NO participan de CanCat.</strong> Se relevaron de OpenStreetMap (© colaboradores de OpenStreetMap, licencia ODbL) en un radio de 15 km de El Cantón para planificar la red. No reciben pedidos, no se muestran a compradores y no se cargaron datos legales ni personales. El relevamiento es parcial: OSM no lista todos los comercios.</p></div>
      <div class="tablewrap"><table><thead><tr><th>Comercio</th><th>Rubro</th><th>Ubicación</th><th>Distancia a El Cantón</th><th>Adherido demo más cercano</th><th>Estado comercial</th><th>Fuente</th></tr></thead><tbody>
      ${refs.map((r) => html`<tr><td>${r.name} <span class="badge">no adherido</span></td><td>${r.kind}</td><td class="small">${r.address ?? 's/d'} · ${r.locality ?? ''}</td><td>${r.distanceKm.toFixed(1)} km</td>
        <td class="small">${r.nearestAdherent ? `${r.nearestAdherent.name} (${r.nearestAdherent.km.toFixed(1)} km)` : '-'}</td>
        <td><form method="post" action="/admin/prospectos/${r.id}"><select name="status" aria-label="Estado comercial">${['sin_contactar', 'contactado', 'en_negociacion', 'adherido', 'descartado'].map((st) => html`<option ${st === r.pipeline_status ? 'selected' : ''}>${st}</option>`)}</select> <button class="secondary">Guardar</button></form></td>
        <td class="small"><a href="${r.source_ref}" target="_blank" rel="noopener">OSM</a></td></tr>`)}
      </tbody></table></div>
      <p class="small muted">Marcar "adherido" acá solo registra el avance comercial; para que reciba pedidos hay que darlo de alta como comercio asociado con sus datos legales y contrato firmado.</p>`));
  });
  r.post('/prospectos/:id', (req, res) => {
    const st = String(req.body.status);
    if (['sin_contactar', 'contactado', 'en_negociacion', 'adherido', 'descartado'].includes(st)) {
      run(ctx.db, 'UPDATE reference_businesses SET pipeline_status = ? WHERE id = ?', st, req.params.id);
    }
    res.redirect(303, '/admin/prospectos');
  });

  r.get('/pedidos', (req, res) => {
    const { filters: f, errors } = parseOpsFilters(ctx, req.query as Record<string, unknown>);
    const orders = filterOrders(ctx, f);
    const shown = orders.slice(0, 300);
    res.send(page('Pedidos', html`<h1>Pedidos</h1>
      ${ctx.demoMode ? html`<p class="small muted">Los pedidos marcados <span class="badge sim">simulado</span> son recorridos de demostración: no hubo pago, consumo de stock ni factura.</p>` : ''}
      ${opsFilterUi(ctx, '/admin/pedidos', f, { events: false, errors, count: orders.length, noun: ['pedido', 'pedidos'] })}
      ${orders.length === 0 ? html`<div class="card empty"><h2>No hay pedidos con estos filtros</h2><p class="muted">Quitá algún filtro o ampliá el rango de fechas.</p><p><a class="btn secondary" href="/admin/pedidos">Ver todos los pedidos</a></p></div>` : html`
      <div class="tablewrap"><table><thead><tr><th>Pedido</th><th>Creado</th><th>Estado</th><th>Entrega</th><th>Comercio asignado</th><th>Motivos registrados</th><th>Pago</th><th>Total</th></tr></thead><tbody>
      ${shown.map((o) => html`<tr><td><a href="/admin/pedidos/${o.id}">${o.public_code}</a></td><td class="small">${fmtDate(o.created_at)}</td>
        <td>${STATUS_LABEL[o.status as keyof typeof STATUS_LABEL]}${o.is_simulation ? html` <span class="badge sim">simulado</span>` : ''}</td>
        <td class="small">${(DELIVERY_STATES as Record<string, string>)[o.delivery_state]}${o.delivered_at ? html`<br><span class="${o.delivery_verified_by ? 'muted' : 'warn'}">${o.delivery_verified_by ? VERIFICATION_LABEL[o.delivery_verified_by] ?? o.delivery_verified_by : 'sin verificación'}</span>` : ''}${o.buyer_confirmed_at ? html`<br><span class="ok">comprador confirmó</span>` : ''}</td>
        <td>${o.trade_name ?? '-'}</td>
        <td class="small">${o.reasons.length ? o.reasons.map((c: string) => html`${reasonLabel(ctx, c)}<br>`) : '-'}</td>
        <td class="small">${o.payment_status}${o.payment_provider ? ` (${o.payment_provider})` : ''}</td><td>${money(o.amount_cents)}</td></tr>`)}
      </tbody></table></div>${orders.length > shown.length ? html`<p class="small muted">Se muestran los ${shown.length} más recientes. Acotá los filtros para ver el resto.</p>` : ''}`}
      <form method="post" action="/admin/tick" style="margin-top:12px"><button class="secondary">Procesar vencimientos ahora</button></form>`));
  });

  r.get('/incidencias', (req, res) => {
    const { filters: f, errors } = parseOpsFilters(ctx, req.query as Record<string, unknown>);
    const events = listIssueEvents(ctx, f);
    const sum = summarizeEvents(ctx, events);
    const maxR = Math.max(1, ...sum.byReason.map((x) => x.n));
    const shown = events.slice(0, 300);
    const back = req.originalUrl;
    const msg = req.query.msg ? [String(req.query.msg)] : [];
    res.send(page('Incidencias', html`<h1>Faltas de entrega, rechazos y cancelaciones</h1>
      <p class="small muted" style="max-width:80ch">Cada caso tiene un motivo de la lista configurable (<a href="/admin/motivos">Motivos</a>) y un responsable. Solo los casos con responsable <strong>Comercio</strong> cuentan en el puntaje. Lo causado por el comprador, CanCat, el operador logístico o fuerza mayor no se le atribuye, y "a determinar" queda neutro hasta que CanCat lo revise.</p>
      ${opsFilterUi(ctx, '/admin/incidencias', f, { events: true, errors: [...errors, ...msg], count: events.length, noun: ['evento', 'eventos'] })}
      ${events.length === 0 ? html`<div class="card empty"><h2>No hay eventos con estos filtros</h2><p class="muted">Quitá algún filtro o ampliá el rango de fechas.</p><p><a class="btn secondary" href="/admin/incidencias">Ver todos</a></p></div>` : html`
      <div class="tiles">
        ${sum.byResponsible.map((x) => html`<div class="card tile"><div class="small muted">${x.label}</div><div class="kpi">${x.n}</div><div class="small muted">${Math.round((x.n / sum.total) * 100)} % de los eventos</div></div>`)}
        <div class="card tile"><div class="small muted">Para revisar (sin responsable firme)</div><div class="kpi">${sum.needsReview}</div><div class="small ${sum.overdue ? 'warn' : 'muted'}">${sum.overdue} con el plazo de ${getActiveConfig(ctx).cfg.issueReviewHours ?? 48} h vencido · no cuentan en el puntaje hasta revisarlos</div></div>
        <div class="card tile"><div class="small muted">Declarados por el comercio, a revisar</div><div class="kpi">${sum.pendingReview}</div><div class="small muted">causa ajena declarada, sin revisión</div></div>
      </div>
      <div class="grid-wide">
        <div class="card"><h2>Por motivo</h2>
          ${sum.byReason.map((x) => html`<div class="bar-row"><span class="bar-label"><a href="/admin/incidencias?${new URLSearchParams({ ...Object.fromEntries(Object.entries(toQuery(f)).filter(([, v]) => v)), motivo: x.code }).toString()}">${x.label}</a></span><span class="bar-track"><span class="bar" style="width:${Math.round((x.n / maxR) * 100)}%"></span></span><span class="bar-value">${x.n}</span></div>`)}</div>
        <div class="card"><h2>Por comercio</h2>
          <div class="tablewrap"><table><thead><tr><th>Comercio</th><th>Atribuibles</th><th>Otras causas</th><th>A revisar</th></tr></thead><tbody>
          ${sum.byMerchant.map((m) => html`<tr><td><a href="/admin/comercios/${m.id}">${m.name}</a></td><td>${m.attributable}</td><td>${m.other}</td><td>${m.pending}</td></tr>`)}
          </tbody></table></div><p class="small muted">Por tipo: ${sum.byKind.map((k) => `${k.label} ${k.n}`).join(' · ')}</p></div>
      </div>
      <div class="tablewrap"><table><thead><tr><th>Fecha</th><th>Tipo</th><th>Pedido</th><th>Comercio</th><th>Motivo</th><th>Responsable</th><th>Importe</th><th>Revisión de CanCat</th></tr></thead><tbody>
      ${shown.map((e) => html`<tr><td class="small">${fmtDate(e.at)}</td><td class="small">${kindLabel(e.kind)}</td>
        <td><a href="/admin/pedidos/${e.orderId}">${e.publicCode}</a>${e.isSimulation ? html` <span class="badge sim">simulado</span>` : ''}<br><span class="small muted">${DELIVERY_STATES[e.deliveryState]}</span></td>
        <td>${e.merchantName ?? '-'}</td>
        <td class="small">${reasonLabel(ctx, e.reasonCode)}${e.detail ? html`<br><span class="muted">${e.detail}</span>` : ''}</td>
        <td>${respBadge(e.responsible)}${e.pendingReview ? html`<br><span class="small warn">Declarado por el comercio</span>` : ''}</td>
        <td class="small">${money(e.amountCents)}</td>
        <td class="small">${e.needsReview ? html`<span class="${e.overdue ? 'warn' : ''}">${e.overdue ? 'Revisión vencida' : 'A revisar'} · plazo ${fmtDate(e.dueAt)}</span><br>Revisor: ${e.assignee ?? html`<em>sin asignar</em>`}
            <details><summary>${e.assignee ? 'Cambiar revisor' : 'Asignar revisor'}</summary><form method="post" action="/admin/incidencias/asignar">
              <input type="hidden" name="source" value="${e.source}"><input type="hidden" name="id" value="${String(e.id)}"><input type="hidden" name="back" value="${back}">
              <label for="ra-${e.source}-${String(e.id)}">Revisor interno</label><input id="ra-${e.source}-${String(e.id)}" name="assignee" required value="${e.assignee ?? ''}">
              <p><button class="secondary">Asignar</button></p></form></details>` : ''}
          ${e.history.length ? html`<ul class="small" style="margin:4px 0;padding-left:16px">${e.history.map((h) => html`<li>${fmtDate(h.at)} · ${h.reviewer}: ${responsibleLabel(h.before)} → ${responsibleLabel(h.after)}<br><span class="muted">Evidencia: ${h.evidence}</span></li>`)}</ul>`
            : e.reviewed ? html`${e.reviewed.by} · ${fmtDate(e.reviewed.at)}<br><span class="muted">${e.reviewed.note}</span>` : ''}
          ${e.source !== 'pedido' && e.kind !== 'sin_respuesta' ? html`<details><summary>Reclasificar</summary><form method="post" action="/admin/incidencias/reclasificar">
            <input type="hidden" name="source" value="${e.source}"><input type="hidden" name="id" value="${String(e.id)}"><input type="hidden" name="back" value="${back}">
            <label for="rb-${e.source}-${String(e.id)}">Quién revisa</label><input id="rb-${e.source}-${String(e.id)}" name="by" required value="${e.assignee ?? ''}">
            <label for="rr-${e.source}-${String(e.id)}">Responsable</label><select id="rr-${e.source}-${String(e.id)}" name="responsible">${Object.entries(RESPONSIBLES).map(([k, v]) => html`<option value="${k}" ${sel(e.responsible === k)}>${v}</option>`)}</select>
            <label for="rn-${e.source}-${String(e.id)}">Evidencia</label><input id="rn-${e.source}-${String(e.id)}" name="note" required>
            <p><button class="secondary">Guardar</button></p></form></details>` : ''}</td></tr>`)}
      </tbody></table></div>${events.length > shown.length ? html`<p class="small muted">Se muestran los ${shown.length} más recientes.</p>` : ''}`}`));
  });

  r.post('/incidencias/reclasificar', (req, res) => {
    const back = String(req.body.back ?? '');
    const dest = back.startsWith('/admin/') ? back : '/admin/incidencias';
    try {
      const source = req.body.source === 'intento' ? 'intento' : 'incidencia';
      reclassify(ctx, source, Number(req.body.id), String(req.body.responsible) as Responsible, String(req.body.note ?? ''), String(req.body.by ?? ''));
      res.redirect(303, dest);
    } catch (e) {
      if (!(e instanceof IssueError)) throw e;
      res.redirect(303, `${dest}${dest.includes('?') ? '&' : '?'}msg=${encodeURIComponent(e.message)}`);
    }
  });

  r.post('/incidencias/asignar', (req, res) => {
    const back = String(req.body.back ?? '');
    const dest = back.startsWith('/admin/') ? back : '/admin/incidencias';
    try {
      assignReviewer(ctx, req.body.source === 'intento' ? 'intento' : 'incidencia', Number(req.body.id), String(req.body.assignee ?? ''));
      res.redirect(303, dest);
    } catch (e) {
      if (!(e instanceof IssueError)) throw e;
      res.redirect(303, `${dest}${dest.includes('?') ? '&' : '?'}msg=${encodeURIComponent(e.message)}`);
    }
  });

  r.get('/motivos', (req, res) => {
    const reasons = listReasons(ctx, { includeInactive: true });
    const msg = req.query.msg ? [String(req.query.msg)] : undefined;
    const kindsBoxes = (sel2: IssueKind[], id: string) => html`<div class="row small">${Object.entries(ISSUE_KINDS).map(([k, v]) => html`<label class="inline"><input type="checkbox" name="kinds" value="${k}" ${raw(sel2.includes(k as IssueKind) ? 'checked' : '')} aria-describedby="${id}"> ${v}</label>`)}</div>`;
    const respSel = (cur: string, id: string) => html`<select id="${id}" name="responsible">${Object.entries(RESPONSIBLES).map(([k, v]) => html`<option value="${k}" ${sel(cur === k)}>${v}</option>`)}</select>`;
    res.send(page('Motivos', html`<h1>Motivos de rechazo, faltante, cancelación y falta de entrega</h1>${errorsBox(msg)}
      <p class="small muted" style="max-width:80ch">El responsable por defecto se aplica a los casos nuevos con ese motivo; CanCat puede reclasificar cada caso con evidencia en <a href="/admin/incidencias">Incidencias</a>. Cambiar un motivo no modifica los casos ya registrados. Los motivos del sistema no los puede elegir el comercio.</p>
      <div class="tablewrap"><table><thead><tr><th>Motivo</th><th>Responsable por defecto</th><th>Tipos de evento</th><th>Opciones</th><th></th></tr></thead><tbody>
      ${reasons.map((r) => html`<tr><td colspan="5"><form method="post" action="/admin/motivos" class="row" style="align-items:flex-start">
        <input type="hidden" name="code" value="${r.code}">
        <div style="flex:2;min-width:200px"><label for="l-${r.code}">Etiqueta <span class="small muted">(${r.code}${r.systemOnly ? ' · del sistema' : ''})</span></label><input id="l-${r.code}" name="label" value="${r.label}" required></div>
        <div style="flex:1;min-width:160px"><label for="r-${r.code}">Responsable</label>${respSel(r.responsible, `r-${r.code}`)}</div>
        <div style="flex:3;min-width:260px"><span class="small" id="k-${r.code}">Tipos</span>${kindsBoxes(r.kinds, `k-${r.code}`)}</div>
        <div style="flex:1;min-width:160px" class="small"><label class="inline"><input type="checkbox" name="countsAsStock" value="1" ${raw(r.countsAsStock ? 'checked' : '')}> Afecta stock</label><br>
          <label class="inline"><input type="checkbox" name="requiresDetail" value="1" ${raw(r.requiresDetail ? 'checked' : '')}> Exige detalle</label><br>
          <label class="inline"><input type="checkbox" name="active" value="1" ${raw(r.active ? 'checked' : '')}> Activo</label></div>
        <div><button class="secondary">Guardar</button></div></form></td></tr>`)}
      </tbody></table></div>
      <h2>Nuevo motivo</h2>
      <form method="post" action="/admin/motivos" class="card">
        <label for="n-code">Código</label><input id="n-code" name="code" required pattern="[a-z][a-z0-9_]{2,40}" placeholder="ej. rotura_en_transito">
        <label for="n-label">Etiqueta</label><input id="n-label" name="label" required>
        <label for="n-resp">Responsable por defecto</label>${respSel('a_determinar', 'n-resp')}
        <span class="small" id="n-kinds">Tipos de evento</span>${kindsBoxes([], 'n-kinds')}
        <label class="inline"><input type="checkbox" name="countsAsStock" value="1"> Afecta stock</label>
        <label class="inline"><input type="checkbox" name="requiresDetail" value="1"> Exige detalle</label>
        <input type="hidden" name="active" value="1">
        <p><button>Agregar motivo</button></p></form>`));
  });

  r.post('/motivos', (req, res) => {
    const kinds = ([] as string[]).concat(req.body.kinds ?? []) as IssueKind[];
    const errs = saveReason(ctx, {
      code: String(req.body.code ?? '').trim(), label: String(req.body.label ?? ''), responsible: String(req.body.responsible) as Responsible,
      kinds, countsAsStock: req.body.countsAsStock === '1', requiresDetail: req.body.requiresDetail === '1', active: req.body.active === '1',
    }, 'admin');
    res.redirect(303, `/admin/motivos${errs.length ? `?msg=${encodeURIComponent(errs.join(' '))}` : ''}`);
  });

  r.post('/tick', async (_req, res) => {
    await processTimeouts(ctx);
    res.redirect(303, '/admin/pedidos');
  });

  r.get('/pedidos/:id', (req, res) => {
    const o = get<any>(ctx.db, 'SELECT * FROM orders WHERE id = ?', req.params.id);
    if (!o) return res.status(404).send(page('Pedido', html`<p>No encontrado</p>`));
    const attempts = describeAttemptsForAdmin(ctx, o.id);
    const runs = all<any>(ctx.db, 'SELECT * FROM assignment_runs WHERE order_id = ? ORDER BY id', o.id);
    const events = all<any>(ctx.db, 'SELECT * FROM order_events WHERE order_id = ? ORDER BY id', o.id);
    const payments = all<any>(ctx.db, 'SELECT * FROM payment_operations WHERE order_id = ? ORDER BY id', o.id);
    const emails = all<any>(ctx.db, 'SELECT kind, to_address, status, provider, created_at FROM emails WHERE order_id = ?', o.id);
    const disclosures = all<any>(ctx.db, 'SELECT * FROM buyer_data_disclosures WHERE order_id = ?', o.id);
    const shipment = get<any>(ctx.db, 'SELECT * FROM shipments WHERE order_id = ?', o.id);
    const alt = alternativeNoticeRequest(ctx, o.id);
    const issues = all<any>(ctx.db, 'SELECT * FROM order_issues WHERE order_id = ? ORDER BY id', o.id);
    const msg = req.query.msg ? [String(req.query.msg)] : undefined;
    res.send(page(`Pedido ${o.public_code}`, html`<p><a href="/admin/pedidos">← Pedidos</a></p><h1>Pedido ${o.public_code}</h1>${errorsBox(msg)}
      ${o.is_simulation ? html`<p class="notice small"><strong>Pedido de demostración (simulado).</strong> Sin pago, sin consumo de stock y sin factura.</p>` : ''}
      <p>Estado: <strong>${STATUS_LABEL[o.status as keyof typeof STATUS_LABEL]}</strong> ${o.cancel_reason ?? ''} · Pago: ${o.payment_status} · Factura: ${o.invoice_status} · Config v${o.config_version_id}</p>
      <p>Código de origen: <strong>${o.origin_code ?? 'compra directa'}</strong>${o.commission_pct !== null ? ` · comisión ${o.commission_pct} % fijada al comprar` : ''} · Cupón/campaña: <strong>${o.origin ?? 'directo'}</strong>${o.coupon_code ? html` · cupón ${o.coupon_code}: -${money(o.discount_cents)} (absorbe ${o.discount_funded_by})` : ''} · Subtotal ${money(o.subtotal_cents)} · Envío ${money(o.shipping_cents)} · Total ${money(o.total_cents)}</p>
      <p>Entrega: ${o.delivered_at ? html`<strong>${fmtDate(o.delivered_at)}</strong> · ${o.delivery_verified_by ? VERIFICATION_LABEL[o.delivery_verified_by] ?? o.delivery_verified_by : html`<span class="warn">sin verificación</span>`}${o.delivery_verification_note ? ` (${o.delivery_verification_note})` : ''}` : 'pendiente'}
        · Comprador: ${o.buyer_confirmed_at ? `confirmó la recepción ${fmtDate(o.buyer_confirmed_at)}` : o.buyer_problem_at ? html`<strong class="warn">informó un problema ${fmtDate(o.buyer_problem_at)}</strong>` : 'sin respuesta'}
        ${o.delivery_code_failures ? html` · <span class="warn">${o.delivery_code_failures} intento(s) con código incorrecto</span>` : ''}</p>
      ${o.status === 'enviado' || o.status === 'listo_para_retiro' ? html`<details class="card"><summary>Registrar la entrega con evidencia (CanCat)</summary>
        <form method="post" action="/admin/pedidos/${o.id}/entrega"><label for="ev">Evidencia (p. ej. foto del remito, llamada al comprador)</label><textarea id="ev" name="nota" required></textarea><p><button class="secondary">Registrar entrega</button></p></form>
        <p class="small muted">Usalo solo si el comercio no pudo usar el código (por ejemplo, se bloqueó) y verificaste la entrega por otro medio.</p></details>` : ''}
      ${shipment ? html`<p>Envío tercerizado: ${shipment.provider}${shipment.is_simulated ? ' (simulado)' : ''} · seguimiento ${shipment.tracking_code ?? '-'} · <strong>${shipment.status}</strong> · costo ${money(shipment.cost_cents)}</p>` : ''}
      <h2>Intentos de asignación</h2>
      <div class="tablewrap"><table><thead><tr><th>#</th><th>Comercio</th><th>Por qué se le ofreció</th><th>Puntaje</th><th>Ofrecido</th><th>Plazo</th><th>Respuesta</th><th>Resultado</th><th>Motivo</th><th>Responsable</th><th>Tiempo de respuesta</th></tr></thead><tbody>
      ${attempts.map((a) => html`<tr><td>${a.attempt_number}</td><td>${a.trade_name}</td><td class="small">${OFFER_REASON[(a.offer_reason ?? 'ranking') as keyof typeof OFFER_REASON] ?? a.offer_reason}</td><td>${a.score ?? '-'}</td><td>${fmtDate(a.offered_at)}</td><td>${fmtDate(a.deadline_at)}</td><td>${fmtDate(a.responded_at)}</td><td>${a.outcome}</td><td>${reasonLabel(ctx, a.reason_code)}${a.reason ? html`<br><span class="small muted">${a.reason}</span>` : ''}</td>
        <td>${a.outcome === 'aceptado' || a.outcome === 'pendiente' ? '-' : respBadge(a.responsible ?? 'comercio')}</td>
        <td>${a.responded_at ? `${Math.round((Date.parse(a.responded_at) - Date.parse(a.offered_at)) / 60000)} min` : '-'}</td></tr>`)}
      </tbody></table></div>
      <h2>Corridas de elegibilidad</h2>
      ${runs.map((rn, i) => {
        const ev = JSON.parse(rn.evaluation_json);
        const cands = [...ev.candidatos].sort((a: any, b: any) => (a.rank ?? 99) - (b.rank ?? 99));
        return html`<div class="card"><p><strong>Corrida ${i + 1}</strong> · ${fmtDate(rn.run_at)} · elegido: <strong>${rn.selected_merchant_id ?? 'ninguno'}</strong></p>
        <div class="tablewrap"><table><thead><tr><th>Orden</th><th>Comercio</th><th>Puntaje</th><th>Banda</th><th>Aceptados recientes</th><th>Distancia</th><th>Por qué no es elegible</th></tr></thead><tbody>
        ${cands.map((c: any) => html`<tr><td>${c.rank ?? '-'}</td><td>${c.merchantId}</td><td>${c.score}</td><td>${c.band}</td><td>${c.acceptedInRotationWindow}</td><td>${c.distanceKm === null ? '-' : `${c.distanceKm.toFixed(1)} km`}</td>
          <td class="small">${c.eligible ? html`<span class="ok">elegible</span>` : c.checks.filter((x: any) => !x.ok).map((x: any) => html`${x.name}${x.detail ? ` (${x.detail})` : ''}<br>`)}</td></tr>`)}
        </tbody></table></div><details><summary>JSON completo</summary><pre>${JSON.stringify(ev, null, 2)}</pre></details></div>`;
      })}
      <h2>Eventos</h2><div class="tablewrap"><table><tbody>${events.map((e) => html`<tr><td>${fmtDate(e.created_at)}</td><td>${e.type}</td><td>${e.from_status ?? ''} → ${e.to_status ?? ''}</td><td>${e.actor}</td><td class="small">${e.data_json ?? ''}</td></tr>`)}</tbody></table></div>
      <h2>Pagos</h2><div class="tablewrap"><table><tbody>${payments.map((p) => html`<tr><td>${fmtDate(p.created_at)}</td><td>${p.provider}</td><td>${p.operation}</td><td>${p.result}</td><td>${p.reference ?? ''}</td><td>${p.detail ?? ''}</td></tr>`)}</tbody></table></div>
      <h2>Datos del comprador compartidos</h2>${disclosures.length ? html`<ul>${disclosures.map((d) => html`<li>${fmtDate(d.disclosed_at)} · ${d.merchant_id} · ${d.fields} · ${d.purpose}</li>`)}</ul>` : html`<p>No se compartieron.</p>`}
      <h2>Correos</h2>${emails.length ? html`<ul>${emails.map((e) => html`<li>${e.kind} → ${e.to_address} · ${e.status} (${e.provider})</li>`)}</ul>` : html`<p class="muted">Ninguno.</p>`}
      ${o.cancel_reason === 'sin_comercio_disponible' ? html`<h2>Aviso de alternativa al comprador</h2>
        ${alternativeNoticeAvailable(ctx)
          ? alt ? alt.notified_at ? html`<p>Aviso enviado el ${fmtDate(alt.notified_at)}.</p>`
            : html`<form method="post" action="/admin/pedidos/${o.id}/avisar-alternativa" class="card"><p>El comprador pidió un único aviso si aparece una alternativa. Envialo solo si verificaste que hay un comercio con disponibilidad.</p><button>Enviar aviso único</button></form>`
            : html`<p class="muted">El comprador no pidió aviso.</p>`
          : html`<p class="muted">No disponible: no hay un servicio de correo verificado, así que la tienda no ofrece el aviso ni guarda correos.</p>`}` : ''}
      ${o.delivered_at ? (() => {
        const its = all<any>(ctx.db, 'SELECT * FROM order_items WHERE order_id = ?', o.id);
        const done = returnedByProduct(ctx, o.id);
        const rets = all<any>(ctx.db, 'SELECT * FROM order_returns WHERE order_id = ? ORDER BY id', o.id);
        return html`<h2>Devoluciones</h2>
        ${rets.length ? html`<ul class="small">${rets.map((x) => html`<li>${fmtDate(x.created_at)} · ${x.quantity} × ${its.find((i) => i.product_id === x.product_id)?.name_snapshot ?? x.product_id} · ${money(x.amount_cents)} · ${x.created_by}: ${x.note}</li>`)}</ul>` : html`<p class="muted small">Sin devoluciones registradas.</p>`}
        <details class="card"><summary>Registrar devolución (parcial o total)</summary>
          <form method="post" action="/admin/pedidos/${o.id}/devolucion">
          ${its.map((i) => html`<label for="ret-${i.product_id}">${i.name_snapshot} (compró ${i.quantity}, ya devolvió ${done.get(i.product_id)?.quantity ?? 0})</label>
            <input id="ret-${i.product_id}" name="q_${i.product_id}" type="number" min="0" max="${i.quantity - (done.get(i.product_id)?.quantity ?? 0)}" value="0" style="width:100px">`)}
          <label for="ret-note">Motivo y evidencia</label><textarea id="ret-note" name="nota" required></textarea>
          <label for="ret-by">Quién registra</label><input id="ret-by" name="by" required>
          <p class="small muted">Solo registra la devolución: no ejecuta ningún reintegro. Ajusta la base de la comisión del referente (si es total, la anula).</p>
          <p><button class="secondary">Registrar devolución</button></p></form></details>`;
      })() : ''}
      <h2>Registrar falta de entrega, faltante, cancelación o reclamo</h2>
      <form method="post" action="/admin/pedidos/${o.id}/incidente" class="card">
        <label for="tipo">Tipo</label><select id="tipo" name="tipo">${(['falta_entrega', 'faltante', 'cancelacion', 'reclamo'] as IssueKind[]).map((k) => html`<option value="${k}">${ISSUE_KINDS[k]}</option>`)}</select>
        <label for="motivo">Motivo</label><select id="motivo" name="motivo">${listReasons(ctx).filter((r) => r.kinds.some((k) => ['falta_entrega', 'faltante', 'cancelacion', 'reclamo'].includes(k))).map((r) => html`<option value="${r.code}">${r.label} (${responsibleLabel(r.responsible)})</option>`)}</select>
        <label for="resp">Responsable</label><select id="resp" name="responsable"><option value="">El del motivo</option>${Object.entries(RESPONSIBLES).map(([k, v]) => html`<option value="${k}">${v}</option>`)}</select>
        <label for="nota">Evidencia o detalle</label><textarea id="nota" name="nota" required></textarea>
        <p class="small muted">Solo cuenta en el puntaje del comercio si el responsable es el comercio. ${o.assigned_merchant_id ? '' : 'Este pedido no tiene comercio asignado: no se puede atribuir a un comercio.'}</p>
        <p><button>Registrar</button></p></form>
      ${issues.length ? html`<h2>Incidencias registradas</h2><div class="tablewrap"><table><tbody>${issues.map((i) => html`<tr><td class="small">${fmtDate(i.created_at)}</td><td>${kindLabel(i.kind)}</td><td>${reasonLabel(ctx, i.reason_code)}</td><td>${respBadge(i.responsible)}</td><td class="small">${i.detail ?? ''}<br><span class="muted">${i.declared_by}</span></td></tr>`)}</tbody></table></div>` : ''}`));
  });

  r.post('/pedidos/:id/avisar-alternativa', async (req, res) => {
    const out = await notifyAlternative(ctx, req.params.id, 'admin');
    res.redirect(303, `/admin/pedidos/${req.params.id}${out.ok ? '' : `?msg=${encodeURIComponent(out.message)}`}`);
  });

  r.post('/pedidos/:id/entrega', (req, res) => {
    try {
      registerVerifiedDelivery(ctx, req.params.id, String(req.body.nota ?? ''), 'admin');
      res.redirect(303, `/admin/pedidos/${req.params.id}`);
    } catch (e) {
      if (!(e instanceof DeliveryError)) throw e;
      res.redirect(303, `/admin/pedidos/${req.params.id}?msg=${encodeURIComponent(e.message)}`);
    }
  });

  r.post('/pedidos/:id/devolucion', (req, res) => {
    const lines = Object.entries(req.body).filter(([k]) => k.startsWith('q_')).map(([k, v]) => ({ productId: k.slice(2), quantity: Number(v) || 0 }));
    try {
      registerReturn(ctx, req.params.id, lines, String(req.body.nota ?? ''), String(req.body.by ?? '').trim() || 'admin');
      res.redirect(303, `/admin/pedidos/${req.params.id}`);
    } catch (e) {
      if (!(e instanceof ReferralError)) throw e;
      res.redirect(303, `/admin/pedidos/${req.params.id}?msg=${encodeURIComponent(e.message)}`);
    }
  });

  // ---------- Origen de los pedidos ----------
  r.get('/origenes', (req, res) => {
    const group = (['origen', 'comercio', 'producto'].includes(String(req.query.por)) ? String(req.query.por) : 'origen') as DashGroup;
    const rows = originDashboard(ctx, group);
    const first = firstPurchasesForReview(ctx);
    const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)} %` : '-');
    const tab = (g: DashGroup, label: string) => html`<a class="${group === g ? 'btn' : 'btn secondary'}" href="/admin/origenes?por=${g}">${label}</a>`;
    res.send(page('Origen', html`<h1>Origen de los pedidos</h1>
      <p class="small muted" style="max-width:80ch">Cada pedido se atribuye a un solo código de origen (el último con el que entró el comprador, o el que escribió en el checkout). Los códigos de origen son distintos de los cupones: no cambian el precio. ${ctx.demoMode ? 'Incluye pedidos simulados de la demo (columna Simulados).' : ''}</p>
      <p class="row">${tab('origen', 'Por origen')}${tab('comercio', 'Por comercio')}${tab('producto', 'Por producto')}</p>
      ${rows.length ? html`<div class="tablewrap"><table><thead><tr><th>${group === 'origen' ? 'Origen' : group === 'comercio' ? 'Comercio' : 'Producto'}</th><th>Iniciados</th><th>Confirmados</th><th>Entregados</th><th>Devueltos</th><th>Entregas a tiempo</th><th>Tiempo de confirmación (mediana)</th><th>Simulados</th></tr></thead><tbody>
        ${rows.map((x) => html`<tr><td>${x.label}</td><td>${x.started}</td><td>${x.confirmed} <span class="small muted">(${pct(x.confirmed, x.started)})</span></td><td>${x.delivered}</td><td>${x.returned}</td>
          <td>${x.onTime} de ${x.delivered} <span class="small muted">(${pct(x.onTime, x.delivered)})</span></td><td>${x.medianConfirmMinutes === null ? '-' : `${x.medianConfirmMinutes.toFixed(1)} min`}</td><td>${x.simulated}</td></tr>`)}
      </tbody></table></div>
      <p class="small muted">Iniciados: pedidos creados. Confirmados: pagados (o demo completada). Tiempo de confirmación: desde que se creó el pedido hasta que un comercio lo aceptó. En la vista por producto, un pedido con varios productos cuenta en cada uno.</p>` : html`<div class="card empty"><p class="muted">Todavía no hay pedidos.</p></div>`}
      <h2>Primeras compras entregadas y no devueltas (para revisar referidos)</h2>
      <p class="small muted">Primera compra de ese comprador (por correo, que queda en CanCat y no se muestra acá) que entró con un código, se entregó y no tuvo devoluciones. <strong>No se paga ninguna recompensa automáticamente</strong>: es una lista para revisión manual.</p>
      ${first.length ? html`<div class="tablewrap"><table><thead><tr><th>Pedido</th><th>Código</th><th>Referente</th><th>Entregado</th></tr></thead><tbody>
        ${first.map((f) => html`<tr><td><a href="/admin/pedidos/${f.id}">${f.public_code}</a>${f.is_simulation ? html` <span class="badge sim">simulado</span>` : ''}</td><td>${f.origin_code}</td><td>${f.holder_name}</td><td>${fmtDate(f.delivered_at)}</td></tr>`)}
      </tbody></table></div>` : html`<p class="muted">Ninguna por ahora.</p>`}`));
  });

  // ---------- Referentes y comisiones ----------
  const base = (req: Request) => `${req.protocol}://${req.get('host')}`;
  r.get('/referentes', (req, res) => {
    const rows = referrerSummary(ctx);
    const msg = req.query.msg ? [String(req.query.msg)] : undefined;
    res.send(page('Referentes', html`<h1>Referentes y comisiones</h1>${errorsBox(msg)}
      <div class="notice small"><strong>La comisión la paga CanCat</strong>; el pet shop sigue cobrando y facturando la venta. Acá no se transfiere dinero: la liquidación mensual es un resumen para revisión manual. El tratamiento fiscal y laboral de la comisión está pendiente (ver checklist de salida).</div>
      <form method="post" action="/admin/referentes/porcentaje" class="row card" style="align-items:end;margin-top:12px">
        <div><label for="dp" style="margin-top:0">Porcentaje general de comisión (paseadores y adiestradores)</label><input id="dp" name="pct" type="number" step="0.1" min="0" max="50" value="${currentDefaultPct(ctx)}" style="width:120px"> %</div>
        <button class="secondary">Guardar</button>
        <p class="small muted" style="flex-basis:100%;margin:0">Se aplica a las compras que se confirmen desde ahora. Cada pedido guarda el porcentaje vigente al comprar. ${ctx.demoMode ? 'Valor de demostración: a definir por CanCat.' : ''}</p></form>
      <div class="tablewrap"><table><thead><tr><th>Código</th><th>Referente</th><th>Enlace</th><th>%</th><th>Pedidos atribuidos</th><th>Ventas cobradas</th><th>Base de cálculo</th><th>Pendiente</th><th>Liquidable</th><th>Pagada</th></tr></thead><tbody>
        ${rows.map((x) => html`<tr><td><a href="/admin/referentes/${x.code}">${x.code}</a></td><td>${x.holder_name}<br><span class="small muted">${ORIGIN_KINDS[x.kind as keyof typeof ORIGIN_KINDS]}${x.is_demo ? ' · ficticio' : ''}</span></td>
          <td class="small"><code>${base(req)}/r/${x.code}</code></td>
          <td>${x.earnsCommission ? `${x.pctNow} %${x.commission_pct !== null ? ' (propio)' : ''}` : html`<span class="muted">no cobra</span>`}</td>
          <td>${x.ordersStarted} <span class="small muted">(${x.ordersCharged} cobrados)</span></td><td>${money(x.salesCents)}</td>
          <td>${x.earnsCommission ? money(x.baseCents) : '-'}</td><td>${x.earnsCommission ? money(x.pendingCents) : '-'}</td><td>${x.earnsCommission ? money(x.liquidableCents) : '-'}</td><td>${x.earnsCommission ? money(x.paidCents) : '-'}</td></tr>`)}
      </tbody></table></div>
      <p><a class="btn" href="/admin/referentes/liquidacion">Resumen de liquidación mensual</a></p>
      <h2>Nuevo código de origen</h2>
      <form method="post" action="/admin/referentes/nuevo" class="card">
        <div class="two"><div><label for="nc">Código</label><input id="nc" name="code" required pattern="[A-Za-z0-9-]{3,40}" placeholder="ej. PASEO-LAURA"></div>
        <div><label for="nk">Tipo</label><select id="nk" name="kind">${Object.entries(ORIGIN_KINDS).map(([k, v]) => html`<option value="${k}">${v}${COMMISSION_KINDS.includes(k as any) ? ' (cobra comisión)' : ''}</option>`)}</select></div></div>
        <label for="nh">Nombre del referente</label><input id="nh" name="holder" required>
        <p><button>Crear código</button></p></form>
      <p class="small muted">QR: el QR de cada referente apunta a su enlace <code>/r/CÓDIGO</code>. La generación de la imagen del QR dentro del panel queda pendiente (requiere sumar una librería); mientras tanto se puede generar con cualquier herramienta a partir del enlace.</p>`));
  });

  r.post('/referentes/porcentaje', (req, res) => {
    try {
      setDefaultPct(ctx, Number(req.body.pct), 'admin');
      res.redirect(303, '/admin/referentes');
    } catch (e) {
      if (!(e instanceof ReferralError)) throw e;
      res.redirect(303, `/admin/referentes?msg=${encodeURIComponent(e.message)}`);
    }
  });

  r.post('/referentes/nuevo', (req, res) => {
    try {
      const code = createOriginCode(ctx, { code: String(req.body.code ?? ''), kind: String(req.body.kind ?? ''), holderName: String(req.body.holder ?? '') }, 'admin');
      res.redirect(303, `/admin/referentes/${code}`);
    } catch (e) {
      if (!(e instanceof ReferralError)) throw e;
      res.redirect(303, `/admin/referentes?msg=${encodeURIComponent(e.message)}`);
    }
  });

  r.get('/referentes/liquidacion', (req, res) => {
    const month = /^\d{4}-\d{2}$/.test(String(req.query.mes ?? '')) ? String(req.query.mes) : ctx.clock.now().toISOString().slice(0, 7);
    const rows = monthlySettlement(ctx, month);
    const msg = req.query.msg ? [String(req.query.msg)] : undefined;
    res.send(page('Liquidación', html`<p><a href="/admin/referentes">← Referentes</a></p><h1>Liquidación de comisiones · ${month}</h1>${errorsBox(msg)}
      <form method="get" class="row" style="align-items:end"><div><label for="mes" style="margin-top:0">Mes</label><input id="mes" name="mes" type="month" value="${month}"></div><button class="secondary">Ver</button></form>
      <div class="notice small" style="margin-top:12px"><strong>Para revisión manual.</strong> Incluye las comisiones que ya son liquidables (pedido entregado y cerrado el plazo de devolución de ${STORE_CONFIG.withdrawalDays} días) y todavía no se registraron como pagadas. El sistema no transfiere dinero: CanCat paga por fuera y registra acá la referencia. Los pedidos simulados de la demo no se pueden registrar como pagados.</div>
      ${rows.length ? rows.map((x) => html`<section class="card" style="margin-top:12px"><h2>${x.holderName} · ${x.code}</h2>
        ${x.orders.length ? html`<div class="tablewrap"><table><thead><tr><th>Pedido</th><th>%</th><th>Productos netos de descuento</th><th>Devuelto</th><th>Base (sin IVA)</th><th>Comisión</th></tr></thead><tbody>
          ${x.orders.map((c) => html`<tr><td><a href="/admin/pedidos/${c.orderId}">${c.publicCode}</a>${c.isSimulation ? html` <span class="badge sim">simulado</span>` : ''}</td><td>${c.pct} %</td><td>${money(c.productsNetCents)}</td><td>${money(c.returnedCents)}</td><td>${money(c.baseCents)}</td><td>${money(c.amountCents)}</td></tr>`)}
          <tr><td colspan="4"><strong>Total a revisar</strong></td><td><strong>${money(x.baseCents)}</strong></td><td><strong>${money(x.amountCents)}</strong></td></tr>
        </tbody></table></div>
        ${x.hasSimulated ? html`<p class="small muted">Incluye pedidos simulados: no se registran como pagados.</p>` : html`<form method="post" action="/admin/referentes/liquidacion" class="row" style="align-items:end">
          <input type="hidden" name="code" value="${x.code}"><input type="hidden" name="mes" value="${month}">
          <div style="flex:1;min-width:220px"><label for="ref-${x.code}">Referencia del pago hecho por fuera</label><input id="ref-${x.code}" name="reference" required></div>
          <button class="secondary">Registrar como pagada</button></form>`}` : ''}
        ${x.alreadyPaid.length ? html`<p class="small">Ya registradas como pagadas este mes: ${x.alreadyPaid.map((c) => c.publicCode).join(', ')}.</p>` : ''}
      </section>`) : html`<div class="card empty" style="margin-top:12px"><p class="muted">No hay comisiones liquidables para este mes.</p></div>`}`));
  });

  r.post('/referentes/liquidacion', (req, res) => {
    const month = String(req.body.mes ?? '');
    try {
      recordPayout(ctx, String(req.body.code ?? ''), month, String(req.body.reference ?? ''), 'admin');
      res.redirect(303, `/admin/referentes/liquidacion?mes=${encodeURIComponent(month)}`);
    } catch (e) {
      if (!(e instanceof ReferralError)) throw e;
      res.redirect(303, `/admin/referentes/liquidacion?mes=${encodeURIComponent(month)}&msg=${encodeURIComponent(e.message)}`);
    }
  });

  r.get('/referentes/:code', (req, res) => {
    const x = referrerSummary(ctx).find((r2) => r2.code === req.params.code);
    if (!x) return res.status(404).send(page('Referente', html`<p>No encontrado</p>`));
    const comms = listCommissions(ctx, { code: x.code });
    const link = `${base(req)}/r/${x.code}`;
    const msg = req.query.msg ? [String(req.query.msg)] : undefined;
    res.send(page(`Referente ${x.code}`, html`<p><a href="/admin/referentes">← Referentes</a></p><h1>${x.holder_name} · ${x.code}</h1>${errorsBox(msg)}
      <div class="two"><div class="card"><h2>Código, enlace y QR</h2>
        <p>Código para escribir en el checkout: <strong>${x.code}</strong></p>
        <p>Enlace: <code>${link}</code></p>
        <p class="small muted">El QR apunta a este enlace. Un pedido se atribuye a un solo referente; una recompra cuenta de nuevo si vuelve a entrar por este enlace o código.</p></div>
      <div class="card"><h2>Comisión</h2>
        ${x.earnsCommission ? html`<p>Porcentaje vigente: <strong>${x.pctNow} %</strong> ${x.commission_pct !== null ? '(propio de este referente)' : '(general)'}</p>
          <form method="post" action="/admin/referentes/${x.code}/porcentaje" class="row" style="align-items:end"><div><label for="cp" style="margin-top:0">Porcentaje propio (vacío = general)</label><input id="cp" name="pct" type="number" step="0.1" min="0" max="50" value="${x.commission_pct ?? ''}" style="width:120px"></div><button class="secondary">Guardar</button></form>
          <dl class="kv"><dt>Ventas atribuidas</dt><dd>${x.ordersStarted} pedidos (${x.ordersCharged} cobrados) · ${money(x.salesCents)}</dd>
          <dt>Base de cálculo</dt><dd>${money(x.baseCents)} <span class="small muted">(productos cobrados, neto de descuento, IVA, envío y devoluciones)</span></dd>
          <dt>Pendiente</dt><dd>${money(x.pendingCents)}</dd><dt>Liquidable</dt><dd>${money(x.liquidableCents)}</dd><dt>Pagada</dt><dd>${money(x.paidCents)}</dd></dl>`
          : html`<p class="muted">Este tipo de código (${ORIGIN_KINDS[x.kind as keyof typeof ORIGIN_KINDS]}) solo mide el origen: no cobra comisión.</p>`}</div></div>
      ${x.earnsCommission ? html`<h2>Pedidos</h2>${comms.length ? html`<div class="tablewrap"><table><thead><tr><th>Pedido</th><th>Fecha</th><th>%</th><th>Productos netos</th><th>Devuelto</th><th>Base</th><th>Comisión</th><th>Estado</th><th>Por qué</th></tr></thead><tbody>
        ${comms.map((c) => html`<tr><td><a href="/admin/pedidos/${c.orderId}">${c.publicCode}</a>${c.isSimulation ? html` <span class="badge sim">simulado</span>` : ''}</td><td class="small">${fmtDate(c.createdAt)}</td><td>${c.pct} %</td><td>${money(c.productsNetCents)}</td><td>${money(c.returnedCents)}</td><td>${money(c.baseCents)}</td><td>${money(c.amountCents)}</td><td>${COMMISSION_STATUS_LABEL[c.status]}</td><td class="small">${c.why}${c.status === 'pendiente' && c.liquidableFrom ? ` Liquidable desde ${fmtDate(c.liquidableFrom)}.` : ''}</td></tr>`)}
      </tbody></table></div>` : html`<p class="muted">Sin pedidos cobrados todavía.</p>`}` : ''}`));
  });

  r.post('/referentes/:code/porcentaje', (req, res) => {
    const raw2 = String(req.body.pct ?? '').trim();
    try {
      setCodePct(ctx, req.params.code, raw2 === '' ? null : Number(raw2), 'admin');
      res.redirect(303, `/admin/referentes/${req.params.code}`);
    } catch (e) {
      if (!(e instanceof ReferralError)) throw e;
      res.redirect(303, `/admin/referentes/${req.params.code}?msg=${encodeURIComponent(e.message)}`);
    }
  });

  r.post('/pedidos/:id/incidente', (req, res) => {
    try {
      const resp = String(req.body.responsable ?? '');
      registerIssue(ctx, {
        orderId: req.params.id, kind: String(req.body.tipo) as any, reasonCode: String(req.body.motivo ?? ''),
        responsible: resp ? (resp as Responsible) : undefined, detail: String(req.body.nota ?? ''), by: 'admin',
      });
      res.redirect(303, `/admin/pedidos/${req.params.id}`);
    } catch (e: any) {
      if (!(e instanceof IssueError)) throw e;
      res.redirect(303, `/admin/pedidos/${req.params.id}?msg=${encodeURIComponent(e.message)}`);
    }
  });

  r.get('/comercios', (_req, res) => {
    const ms = all<any>(ctx.db, 'SELECT * FROM merchants ORDER BY trade_name');
    const cfgNow = getActiveConfig(ctx).cfg;
    const ob0 = onboardingConfig(cfgNow);
    const snaps = new Map(
      all<any>(ctx.db, 'SELECT s.* FROM merchant_score_snapshots s WHERE s.id IN (SELECT MAX(id) FROM merchant_score_snapshots GROUP BY merchant_id)').map((s) => [s.merchant_id, s]),
    );
    res.send(page('Comercios', html`<h1>Comercios asociados</h1>
      <p class="small muted">Respaldo de última instancia: ${fallbackMinutes(cfgNow) ? `si ningún comercio acepta en ${fallbackMinutes(cfgNow)} minutos (o se agotan antes), el pedido pasa a CanCat como vendedor directo.` : 'desactivado.'} <strong>Pendiente de validación legal y fiscal.</strong></p>
      <p class="small muted">Regla de arranque: ${ob0.every ? `1 de cada ${ob0.every} pedidos de cada zona (${ob0.radiusKm} km alrededor del domicilio) se ofrece primero a un comercio nuevo elegible (con stock confirmado, cobertura y plazo); si hay varios, rotan.` : 'desactivada.'} Un comercio deja de ser nuevo al llegar a ${ob0.threshold} ofertas con resultado evaluable (entregas y rechazos, vencimientos o cancelaciones atribuibles al local).</p>
      <form method="post" action="/admin/comercios/recalcular"><button class="secondary">Recalcular puntajes</button></form>
      <div class="tablewrap"><table><thead><tr><th>Comercio</th><th>Datos legales</th><th>Estado</th><th>Cobertura</th><th>Puntaje</th><th>Oportunidades</th><th>Programa (no afecta asignación)</th></tr></thead><tbody>
      ${ms.map((m) => {
        const s = snaps.get(m.id);
        const ob = onboardingSummary(ctx, m.id, cfgNow);
        if (m.is_operator) {
          const n = get<{ n: number }>(ctx.db, "SELECT COUNT(*) n FROM assignment_attempts WHERE merchant_id = ?", m.id)!.n;
          return html`<tr><td><a href="/admin/comercios/${m.id}">${m.trade_name}</a> <span class="badge">última instancia</span></td>
            <td class="small" colspan="3">No compite en el ranking. Recibe el pedido solo si ningún comercio lo aceptó en ${fallbackMinutes(cfgNow) || '-'} minutos o si se agotaron antes. Datos legales: ${m.legal_name}.</td>
            <td>-</td><td class="small">${n} pedidos de respaldo</td><td>-</td></tr>`;
        }
        const cps = all<any>(ctx.db, 'SELECT postal_code FROM merchant_coverage WHERE merchant_id = ?', m.id).map((c) => c.postal_code).join(', ');
        return html`<tr><td><a href="/admin/comercios/${m.id}">${m.trade_name}</a>${m.is_demo ? html` <span class="badge sim">ficticio</span>` : ''}</td>
          <td class="small">${m.legal_name}<br>${m.cuit} · ${m.iva_condition}<br>${m.legal_address}</td>
          <td><form method="post" action="/admin/comercios/${m.id}/estado"><select name="status" aria-label="Estado">${['pendiente_alta', 'activo', 'suspendido', 'baja'].map((st) => html`<option ${st === m.status ? 'selected' : ''}>${st}</option>`)}</select> <button class="secondary">Guardar</button></form></td>
          <td class="small">${cps}<br>Radio ${m.coverage_radius_km} km · ${m.daily_capacity} abiertos a la vez${m.orders_per_slot ? ` · cupo ${m.orders_per_slot} por franja` : ''}</td>
          <td>${s ? html`${s.score}<br><span class="small muted">${fmtDate(s.computed_at)}</span>` : '-'}</td>
          <td class="small">${ob.opportunities} ofertas${ob.arranque ? ` (${ob.arranque} por arranque)` : ''}<br>${ob.isNew ? html`<span class="badge">Nuevo</span> ${ob.evaluable.total}/${ob.threshold} evaluables` : html`Compite por puntaje`}</td>
          <td class="small">${m.wholesale_tier ?? '-'} · ${money(m.wholesale_volume_12m_cents)}</td></tr>`;
      })}
      </tbody></table></div>`));
  });

  r.post('/comercios/recalcular', (_req, res) => {
    recalculateAll(ctx);
    res.redirect(303, '/admin/comercios');
  });

  r.post('/comercios/:id/cupo', (req, res) => {
    const raw = String(req.body.ordersPerSlot ?? '').trim();
    const n = raw === '' ? null : Number(raw);
    if (n === null || (Number.isInteger(n) && n >= 1 && n <= 99)) {
      const before = get<any>(ctx.db, 'SELECT orders_per_slot FROM merchants WHERE id = ?', req.params.id);
      run(ctx.db, 'UPDATE merchants SET orders_per_slot = ?, updated_at = ? WHERE id = ?', n, ctx.clock.now().toISOString(), req.params.id);
      run(ctx.db, 'INSERT INTO admin_audit (action, detail, created_at) VALUES (?, ?, ?)', 'cupo_por_franja', JSON.stringify({ merchant_id: req.params.id, antes: before?.orders_per_slot ?? null, ahora: n }), ctx.clock.now().toISOString());
    }
    res.redirect(303, `/admin/comercios/${req.params.id}`);
  });

  r.post('/comercios/:id/estado', (req, res) => {
    const st = String(req.body.status);
    if (['pendiente_alta', 'activo', 'suspendido', 'baja'].includes(st)) {
      run(ctx.db, 'UPDATE merchants SET status = ?, updated_at = ? WHERE id = ?', st, ctx.clock.now().toISOString(), req.params.id);
    }
    res.redirect(303, '/admin/comercios');
  });

  const onboardingBlock = (merchantId: string, cfg: any) => {
    const ob = onboardingSummary(ctx, merchantId, cfg);
    const e = ob.evaluable;
    return html`<p class="small">${ob.isNew ? html`<strong>Nuevo:</strong> ${e.total} de ${ob.threshold} ofertas evaluables. Además del ranking general, puede recibir pedidos por la regla de arranque.` : html`<strong>Compite por puntaje</strong> como los demás (${e.total} ofertas evaluables, umbral ${ob.threshold}).`}</p>
      <p class="small">Oportunidades recibidas: ${ob.opportunities} (${ob.ranking} por ranking general, ${ob.arranque} por arranque).</p>
      <p class="small muted">Evaluables: ${e.delivered} entregas, ${e.attributableRejections} rechazos o vencimientos atribuibles, ${e.attributableCancellations} cancelaciones atribuibles${e.history ? `, ${e.history} del historial previo` : ''}. No cuentan fallas de CanCat, del comprador ni de la logística externa.</p>`;
  };

  r.get('/comercios/:id', (req, res) => {
    const m = get<any>(ctx.db, 'SELECT * FROM merchants WHERE id = ?', req.params.id);
    if (!m) return res.status(404).send(page('Comercio', html`<p>No encontrado</p>`));
    const active = getActiveConfig(ctx);
    const snaps = all<any>(ctx.db, 'SELECT * FROM merchant_score_snapshots WHERE merchant_id = ? ORDER BY id DESC LIMIT 30', m.id);
    const inv = all<any>(ctx.db, 'SELECT p.name, i.quantity, i.offered, i.updated_at FROM merchant_inventory i JOIN products p ON p.id = i.product_id WHERE i.merchant_id = ? ORDER BY p.name', m.id);
    const comp = get<any>(ctx.db, 'SELECT * FROM merchant_compliance WHERE merchant_id = ?', m.id);
    const last = snaps[0] && JSON.parse(snaps[0].factors_json);
    const prev = snaps[1] && JSON.parse(snaps[1].factors_json);
    const why = last ? explainScore(last, active.cfg) : null;
    const series = [...snaps].reverse();
    const minS = Math.min(...series.map((x) => x.score), 100);
    const maxS = Math.max(...series.map((x) => x.score), 0);
    const delta = (a: number, b: number | undefined) => (b === undefined ? '' : a - b === 0 ? '=' : `${a - b > 0 ? '+' : ''}${(a - b).toFixed(2)}`);
    // Lugar del comercio entre los demás (último puntaje de cada uno) y su banda de equivalencia.
    const latest = all<any>(ctx.db, `SELECT s.merchant_id, s.score, mm.trade_name FROM merchant_score_snapshots s JOIN merchants mm ON mm.id = s.merchant_id
      WHERE s.id IN (SELECT MAX(id) FROM merchant_score_snapshots GROUP BY merchant_id) AND mm.status = 'activo' ORDER BY s.score DESC`);
    const band = last ? Math.floor(last.score / active.cfg.equivalenceBandPoints) : null;
    const sameBand = latest.filter((x) => Math.floor(x.score / active.cfg.equivalenceBandPoints) === band && x.merchant_id !== m.id);
    const higherBands = latest.filter((x) => Math.floor(x.score / active.cfg.equivalenceBandPoints) > (band ?? 0)).length;
    const since = new Date(ctx.clock.now().getTime() - active.cfg.metricsWindowDays * 86400_000).toISOString().slice(0, 10);
    const evidence = listIssueEvents(ctx, { ...parseOpsFilters(ctx, {}).filters, comercio: m.id, desde: since });
    const attempts = all<any>(ctx.db, `SELECT a.*, o.public_code, s.score snap_score, r.evaluation_json FROM assignment_attempts a
        JOIN orders o ON o.id = a.order_id LEFT JOIN merchant_score_snapshots s ON s.id = a.score_snapshot_id
        LEFT JOIN assignment_runs r ON r.id = a.run_id WHERE a.merchant_id = ? ORDER BY a.offered_at DESC LIMIT 30`, m.id);
    const rankOf = (a: any) => {
      try { const ev = JSON.parse(a.evaluation_json); const c = ev.candidatos.find((x: any) => x.merchantId === m.id); return c?.rank ? `${c.rank} de ${ev.candidatos.filter((x: any) => x.eligible).length}` : '-'; } catch { return '-'; }
    };
    const FACTOR_LABEL: Record<string, string> = {
      inventario: 'Disponibilidad y precisión del inventario', aceptacion_y_plazos: 'Aceptación y cumplimiento de plazos',
      incumplimientos: 'Cancelaciones, faltantes y reclamos atribuibles', atencion_posventa: 'Atención y posventa', capacitacion_marca: 'Capacitación y estándares de marca',
    };
    res.send(page(`Comercio ${m.trade_name}`, html`<p><a href="/admin/comercios">← Comercios</a></p><h1>${m.trade_name}${m.is_demo ? html` <span class="badge sim">ficticio</span>` : ''}</h1>
      <div class="two"><div class="card"><h2>Puntaje: ${last?.score ?? '-'}</h2>
        ${last ? html`<p class="small muted">Calculado ${fmtDate(snaps[0].computed_at)} con la configuración v${snaps[0].config_version_id}. Ventana de ${active.cfg.metricsWindowDays} días.${prev ? ` Cambio respecto del cálculo anterior: ${delta(last.score, prev.score)}.` : ''}</p>
        ${series.length > 1 ? html`<p class="small" style="margin-bottom:4px">Tendencia (últimos ${series.length} cálculos, ${minS.toFixed(0)} a ${maxS.toFixed(0)} puntos):</p>
          <div class="spark" role="img" aria-label="Puntaje de ${series[0].score} a ${series[series.length - 1].score}">${series.map((x) => html`<i title="${fmtDate(x.computed_at)}: ${x.score}" style="height:${4 + Math.round(((x.score - minS) / Math.max(1, maxS - minS)) * 24)}px"></i>`)}</div>` : html`<p class="small muted">Todavía hay un solo cálculo: no hay tendencia.</p>`}
        <h3>Cómo influye en la asignación</h3>
        ${m.status !== 'activo' ? html`<p class="small warn">Estado ${m.status}: hoy no recibe ofertas, aunque tenga puntaje.</p>` : ''}
        <p class="small">Solo entre comercios elegibles para cada pedido (cobertura, stock completo y actualizado, capacidad, modalidad). Banda de ${active.cfg.equivalenceBandPoints} puntos: este comercio está en la banda ${band} (${band! * active.cfg.equivalenceBandPoints} a ${(band! + 1) * active.cfg.equivalenceBandPoints} puntos). Los comercios de bandas más altas reciben la oferta antes (${higherBands} hoy); dentro de la misma banda (${sameBand.length ? sameBand.map((x) => x.trade_name).join(', ') : 'ningún otro'}) se rota por pedidos aceptados recientes y antigüedad de la última asignación. Puntaje mínimo para ser elegible: ${active.cfg.minScore}.</p>
        <p class="small muted">No usa precio de reventa ni volumen de compra mayorista.</p>` : html`<p class="muted">Sin cálculos todavía.</p>`}
        <h3>Comercio nuevo y oportunidades</h3>
        ${onboardingBlock(m.id, active.cfg)}</div>
      <div class="card"><h2>Datos y operación</h2><p class="small">${m.legal_name} · CUIT ${m.cuit} · ${m.iva_condition}<br>${m.legal_address}</p>
        <p class="small">Envío: ${m.offers_delivery ? `sí, ${money(m.shipping_cost_cents)}, ${m.delivery_days_min}-${m.delivery_days_max} días hábiles` : 'no'} · Retiro: ${m.offers_pickup ? `sí, ${m.pickup_ready_hours} h` : 'no'}</p>
        <h3>Capacidad</h3>
        <p class="small">Son dos límites distintos. <strong>Pedidos abiertos a la vez:</strong> ${m.daily_capacity} (aceptados en las últimas 24 h que todavía no se entregaron ni cancelaron). <strong>Cupo por franja de ${active.cfg.capacitySlotHours ?? 4} h:</strong> ${m.orders_per_slot ?? 'sin límite'} (pedidos aceptados dentro de la misma franja horaria).</p>
        <form method="post" action="/admin/comercios/${m.id}/cupo" class="row" style="align-items:end">
          <div><label for="slot" style="margin-top:0">Cupo por franja (vacío = sin límite)</label><input id="slot" name="ordersPerSlot" type="number" min="1" max="99" value="${m.orders_per_slot ?? ''}" style="width:110px"></div>
          <button class="secondary">Guardar cupo</button></form>
        <p class="small muted">El largo de la franja se cambia en Configuración (capacitySlotHours).</p>
        <p class="small">Capacitaciones ${comp?.trainings_completed ?? 0}/${comp?.trainings_required ?? 0} · Auditoría de marca ${comp?.brand_audit_items_passed ?? 0}/${comp?.brand_audit_items_total ?? 0} (${fmtDate(comp?.audited_at)})${comp?.evidence_note ? ` · ${comp.evidence_note}` : ''}</p>
        <p class="small muted">Programa mayorista (no afecta la asignación): ${m.wholesale_tier ?? '-'} · ${money(m.wholesale_volume_12m_cents)}</p></div></div>
      ${last && why ? html`<h2>Componentes y motivos</h2>
      <div class="tablewrap"><table><thead><tr><th>Factor</th><th>Peso</th><th>Valor</th><th>Aporte</th><th>Cambio</th><th>Por qué</th></tr></thead><tbody>
        ${SCORE_FACTORS.map((f) => html`<tr><td>${FACTOR_LABEL[f]}</td><td style="white-space:nowrap">${Math.round(last.factors[f].weight * 100)} %</td><td style="white-space:nowrap">${Math.round(last.factors[f].value * 100)} %</td><td>${last.factors[f].contribution.toFixed(2)}</td>
          <td class="small">${prev ? delta(last.factors[f].contribution, prev.factors?.[f]?.contribution) : '-'}</td><td class="small">${why[f].map((t) => html`${t}<br>`)}</td></tr>`)}
      </tbody></table></div>
      <details><summary>Insumos del último cálculo</summary><pre>${JSON.stringify(last.inputs, null, 2)}</pre></details>` : ''}
      <h2>Evidencia: faltas en los últimos ${active.cfg.metricsWindowDays} días</h2>
      ${evidence.length ? html`<div class="tablewrap"><table><thead><tr><th>Fecha</th><th>Tipo</th><th>Pedido</th><th>Motivo</th><th>Responsable</th><th>¿Cuenta en el puntaje?</th></tr></thead><tbody>
        ${evidence.slice(0, 40).map((e) => html`<tr><td class="small">${fmtDate(e.at)}</td><td class="small">${kindLabel(e.kind)}</td><td><a href="/admin/pedidos/${e.orderId}">${e.publicCode}</a></td>
          <td class="small">${reasonLabel(ctx, e.reasonCode)}${e.detail ? html`<br><span class="muted">${e.detail}</span>` : ''}</td><td>${respBadge(e.responsible)}</td>
          <td class="small">${e.responsible === 'comercio' ? 'Sí' : e.pendingReview ? 'No (a revisar por CanCat)' : 'No'}</td></tr>`)}
      </tbody></table></div><p class="small"><a href="/admin/incidencias?comercio=${m.id}">Ver y filtrar todas en Incidencias</a></p>` : html`<p class="muted">Sin faltas registradas en la ventana.</p>`}
      <h2>Historial de asignaciones</h2>
      ${attempts.length ? html`<div class="tablewrap"><table><thead><tr><th>Ofrecido</th><th>Pedido</th><th>Intento</th><th>Por qué se le ofreció</th><th>Orden en la corrida</th><th>Puntaje al ofrecer</th><th>Resultado</th><th>Motivo</th><th>Responsable</th></tr></thead><tbody>
        ${attempts.map((a) => html`<tr><td class="small">${fmtDate(a.offered_at)}</td><td><a href="/admin/pedidos/${a.order_id}">${a.public_code}</a></td><td>${a.attempt_number}</td><td class="small">${a.offer_reason === 'arranque' ? 'Arranque (comercio nuevo)' : a.offer_reason === 'respaldo_cancat' ? 'Respaldo: CanCat vende directo' : 'Ranking general'}</td><td>${rankOf(a)}</td><td>${a.snap_score ?? '-'}</td>
          <td>${a.outcome}</td><td class="small">${reasonLabel(ctx, a.reason_code)}</td><td>${a.outcome === 'aceptado' || a.outcome === 'pendiente' ? '-' : respBadge(a.responsible ?? 'comercio')}</td></tr>`)}
      </tbody></table></div>` : html`<p class="muted">Todavía no recibió ofertas.</p>`}
      <h2>Historial de puntajes</h2><div class="tablewrap"><table><thead><tr><th>Fecha</th><th>Puntaje</th><th>Config</th></tr></thead><tbody>${snaps.slice(0, 15).map((x) => html`<tr><td class="small">${fmtDate(x.computed_at)}</td><td>${x.score}</td><td>v${x.config_version_id}</td></tr>`)}</tbody></table></div>
      <h2>Inventario</h2><p class="small muted">Se considera actualizado si se informó en las últimas ${active.cfg.maxInventoryAgeHours} h.</p><div class="tablewrap"><table><tbody>${inv.map((i) => html`<tr><td>${i.name}</td><td>${i.quantity}</td><td>${i.offered ? 'ofrecido' : 'no ofrecido'}</td><td>${fmtDate(i.updated_at)}</td></tr>`)}</tbody></table></div>`));
  });

  const configPage = (json: string, errors?: string[], saved?: boolean) => {
    const versions = all<any>(ctx.db, 'SELECT id, created_at, created_by, note, active FROM config_versions ORDER BY id DESC LIMIT 20');
    return page('Parámetros de asignación', html`<h1>Parámetros de asignación y puntuación</h1>
      ${errorsBox(errors)}${saved ? html`<p class="ok">Nueva versión activada.</p>` : ''}
      <p class="small muted">Cada cambio crea una versión nueva; los pedidos en curso conservan la versión con la que se crearon. Los pesos deben sumar 1. El volumen mayorista y los precios de reventa no forman parte del puntaje.</p>
      <form method="post" action="/admin/config" class="card"><label for="cfg">Configuración (JSON)</label><textarea id="cfg" name="json" rows="28" style="font-family:monospace">${json}</textarea>
      <label for="note">Motivo del cambio</label><input id="note" name="note" required><p><button>Guardar nueva versión</button></p></form>
      <h2>Versiones</h2><ul>${versions.map((v) => html`<li>v${v.id} · ${fmtDate(v.created_at)} · ${v.created_by} · ${v.note ?? ''} ${v.active ? html`<strong>(activa)</strong>` : ''}</li>`)}</ul>`);
  };
  r.get('/config', (_req, res) => res.send(configPage(JSON.stringify(getActiveConfig(ctx).cfg, null, 2))));
  r.post('/config', (req, res) => {
    let parsed: any;
    try {
      parsed = JSON.parse(String(req.body.json));
    } catch {
      return res.status(400).send(configPage(String(req.body.json), ['JSON inválido.']));
    }
    const out = saveConfig(ctx, parsed, 'admin', String(req.body.note ?? ''));
    if (!out.ok) return res.status(400).send(configPage(String(req.body.json), out.errors));
    res.send(configPage(JSON.stringify(getActiveConfig(ctx).cfg, null, 2), undefined, true));
  });

  r.get('/atencion', (_req, res) => {
    const ts = all<any>(ctx.db, `SELECT t.*, o.public_code, m.trade_name FROM support_tickets t LEFT JOIN orders o ON o.id = t.order_id LEFT JOIN merchants m ON m.id = t.derived_merchant_id ORDER BY t.created_at DESC`);
    res.send(page('Atención', html`<h1>Consultas y reclamos</h1>
      ${ts.map((t) => html`<div class="card"><p><strong>${t.code}</strong> · ${t.kind} · ${t.status} · ${fmtDate(t.created_at)} · pedido ${t.public_code ?? '-'} · derivado a ${t.trade_name ?? '-'}</p>
        <p>${t.full_name} (${t.email}): ${t.message}</p>
        ${t.status !== 'resuelto' ? html`<form method="post" action="/admin/atencion/${t.id}/resolver"><label for="n${t.id}">Resolución</label><input id="n${t.id}" name="note" required>
          <label class="inline"><input type="checkbox" name="attributable" value="1"> Reclamo procedente y atribuible al comercio (con evidencia)</label><button class="secondary">Marcar resuelto</button></form>`
          : html`<p class="small muted">Resuelto ${fmtDate(t.resolved_at)}: ${t.resolution_note}</p>`}</div>`)}`));
  });
  r.post('/atencion/:id/resolver', (req, res) => {
    try {
      resolveTicket(ctx, Number(req.params.id), String(req.body.note ?? ''), req.body.attributable === '1', 'admin');
    } catch { /* ya resuelto */ }
    res.redirect(303, '/admin/atencion');
  });

  r.get('/arrepentimientos', (_req, res) => {
    const ws = all<any>(ctx.db, `SELECT w.*, o.public_code, m.trade_name FROM withdrawal_requests w LEFT JOIN orders o ON o.id = w.order_id LEFT JOIN merchants m ON m.id = w.merchant_id ORDER BY w.created_at DESC`);
    res.send(page('Arrepentimientos', html`<h1>Solicitudes de arrepentimiento</h1>
      <p class="small muted">"En plazo" es una estimación automática para priorizar la revisión. Ninguna solicitud se rechaza automáticamente.</p>
      <div class="tablewrap"><table><thead><tr><th>Código</th><th>Recibida</th><th>Pedido</th><th>Vendedor</th><th>Contacto</th><th>Fecha de referencia</th><th>Vence (estimado)</th><th>En plazo</th><th>Estado</th></tr></thead><tbody>
      ${ws.map((w) => html`<tr><td>${w.code}</td><td>${fmtDate(w.created_at)}</td><td>${w.public_code ?? w.order_code_input ?? '-'}</td><td>${w.trade_name ?? '-'}</td><td>${w.full_name}<br>${w.email}</td><td>${fmtDate(w.reference_date)}</td><td>${fmtDate(w.deadline_estimate)}</td><td>${w.within_term_estimate}</td><td>${w.status}</td></tr>`)}
      </tbody></table></div>`));
  });

  r.get('/correos', (_req, res) => {
    const es = all<any>(ctx.db, 'SELECT * FROM emails ORDER BY id DESC LIMIT 100');
    res.send(page('Correos', html`<h1>Correos registrados</h1><p class="small muted">Sin proveedor de envío configurado: los correos quedan en cola y no se envían.</p>
      ${es.map((e) => html`<details class="card"><summary>${fmtDate(e.created_at)} · ${e.kind} → ${e.to_address} · <strong>${e.status}</strong></summary><p><strong>${e.subject}</strong></p><pre>${e.body}</pre></details>`)}`));
  });

  r.get('/integraciones', (_req, res) => {
    const rows: [string, string, string][] = [
      ['Pagos', ctx.payments.name === 'demo' ? 'Simulación demo (sin dinero real)' : 'PENDIENTE', 'Elegir procesador con autorización y captura diferida y modelo marketplace/split; definir titular del cobro; credenciales.'],
      ['Facturación', 'Manual: el comercio informa su comprobante', 'Verificación de comprobantes o integración con el sistema del comercio (ARCA).'],
      ['Correo', ctx.mailer.name === 'sin_proveedor' ? 'PENDIENTE (cola local)' : ctx.mailer.name, 'Proveedor transaccional, dominio y remitente verificados.'],
      ['Logística', 'Manual: el comercio marca enviado/entregado', 'Integración con operador logístico si se usa uno.'],
      ['Autenticación de comercios', ctx.demoMode ? 'Solo demo, sin contraseña' : 'PENDIENTE', 'Usuarios por comercio, contraseñas o SSO.'],
      ['Geolocalización', 'Tabla local de CP con centroides aproximados', 'Fuente de datos de CP / geocodificación.'],
    ];
    res.send(page('Integraciones', html`<h1>Estado de integraciones</h1><div class="tablewrap"><table><thead><tr><th>Integración</th><th>Estado</th><th>Qué falta</th></tr></thead><tbody>
      ${rows.map(([a, b, c]) => html`<tr><td>${a}</td><td>${b}</td><td>${c}</td></tr>`)}</tbody></table></div>`));
  });

  return r;
}
