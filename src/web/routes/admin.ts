import { Router, Request, Response, NextFunction } from 'express';
import { timingSafeEqual, createHash } from 'node:crypto';
import { SCORE_FACTORS } from '../../config/defaults.js';
import { Ctx } from '../../context.js';
import { all, get, run } from '../../db/index.js';
import { STATUS_LABEL } from '../../domain/states.js';
import { describeAttemptsForAdmin, processTimeouts } from '../../services/assignment.js';
import { money } from '../../services/core.js';
import { registerAttributableIncident, resolveTicket } from '../../services/customer-care.js';
import { getActiveConfig, recalculateAll, saveConfig } from '../../services/scores.js';
import { cookies, setCookie } from '../cookies.js';
import { errorsBox, fmtDate, html, layout, Raw } from '../html.js';

const digest = (s: string) => createHash('sha256').update(s).digest();

export function adminRoutes(ctx: Ctx, adminToken: string | undefined): Router {
  const r = Router();
  const page = (title: string, body: Raw) => layout({ title, demo: ctx.demoMode, section: 'admin' }, body);

  r.use((req, res, next) => {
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
    const expected = createHash('sha256').update(`admin:${adminToken}`).digest('hex');
    const got = cookies(req).admin ?? '';
    if (got.length !== expected.length || !timingSafeEqual(Buffer.from(got), Buffer.from(expected))) {
      return res.redirect(303, '/admin/entrar');
    }
    next();
  };
  r.use(auth);

  r.get('/', (_req, res) => {
    const orders = all<any>(ctx.db, `SELECT o.*, m.trade_name FROM orders o LEFT JOIN merchants m ON m.id = o.assigned_merchant_id ORDER BY o.created_at DESC LIMIT 200`);
    res.send(page('Pedidos', html`<h1>Pedidos</h1>
      <form method="post" action="/admin/tick"><button class="secondary">Procesar vencimientos ahora</button></form>
      <div class="tablewrap"><table><thead><tr><th>Pedido</th><th>Creado</th><th>Estado</th><th>Comercio asignado</th><th>Pago</th><th>Factura</th><th>Total</th></tr></thead><tbody>
      ${orders.map((o) => html`<tr><td><a href="/admin/pedidos/${o.id}">${o.public_code}</a></td><td>${fmtDate(o.created_at)}</td>
        <td>${STATUS_LABEL[o.status as keyof typeof STATUS_LABEL]}${o.cancel_reason ? html`<br><span class="small muted">${o.cancel_reason}</span>` : ''}</td>
        <td>${o.trade_name ?? '-'}</td><td>${o.payment_status}${o.payment_provider ? ` (${o.payment_provider})` : ''}</td><td>${o.invoice_status}</td><td>${money(o.total_cents ?? o.subtotal_cents)}</td></tr>`)}
      </tbody></table></div>`));
  });

  r.post('/tick', async (_req, res) => {
    await processTimeouts(ctx);
    res.redirect(303, '/admin');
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
    const msg = req.query.msg ? [String(req.query.msg)] : undefined;
    res.send(page(`Pedido ${o.public_code}`, html`<p><a href="/admin">← Pedidos</a></p><h1>Pedido ${o.public_code}</h1>${errorsBox(msg)}
      <p>Estado: <strong>${o.status}</strong> ${o.cancel_reason ?? ''} · Pago: ${o.payment_status} · Factura: ${o.invoice_status} · Config v${o.config_version_id}</p>
      <h2>Intentos de asignación</h2>
      <div class="tablewrap"><table><thead><tr><th>#</th><th>Comercio</th><th>Puntaje</th><th>Ofrecido</th><th>Plazo</th><th>Respuesta</th><th>Resultado</th><th>Motivo</th><th>Tiempo de respuesta</th></tr></thead><tbody>
      ${attempts.map((a) => html`<tr><td>${a.attempt_number}</td><td>${a.trade_name}</td><td>${a.score ?? '-'}</td><td>${fmtDate(a.offered_at)}</td><td>${fmtDate(a.deadline_at)}</td><td>${fmtDate(a.responded_at)}</td><td>${a.outcome}</td><td>${a.reason ?? ''}</td>
        <td>${a.responded_at ? `${Math.round((Date.parse(a.responded_at) - Date.parse(a.offered_at)) / 60000)} min` : '-'}</td></tr>`)}
      </tbody></table></div>
      <h2>Corridas de elegibilidad</h2>
      ${runs.map((rn) => html`<details><summary>${fmtDate(rn.run_at)} · elegido: ${rn.selected_merchant_id ?? 'ninguno'}</summary><pre>${JSON.stringify(JSON.parse(rn.evaluation_json), null, 2)}</pre></details>`)}
      <h2>Eventos</h2><div class="tablewrap"><table><tbody>${events.map((e) => html`<tr><td>${fmtDate(e.created_at)}</td><td>${e.type}</td><td>${e.from_status ?? ''} → ${e.to_status ?? ''}</td><td>${e.actor}</td><td class="small">${e.data_json ?? ''}</td></tr>`)}</tbody></table></div>
      <h2>Pagos</h2><div class="tablewrap"><table><tbody>${payments.map((p) => html`<tr><td>${fmtDate(p.created_at)}</td><td>${p.provider}</td><td>${p.operation}</td><td>${p.result}</td><td>${p.reference ?? ''}</td><td>${p.detail ?? ''}</td></tr>`)}</tbody></table></div>
      <h2>Datos del comprador compartidos</h2>${disclosures.length ? html`<ul>${disclosures.map((d) => html`<li>${fmtDate(d.disclosed_at)} · ${d.merchant_id} · ${d.fields} · ${d.purpose}</li>`)}</ul>` : html`<p>No se compartieron.</p>`}
      <h2>Correos</h2><ul>${emails.map((e) => html`<li>${e.kind} → ${e.to_address} · ${e.status} (${e.provider})</li>`)}</ul>
      ${o.assigned_merchant_id ? html`<h2>Registrar incumplimiento atribuible verificado</h2>
      <form method="post" action="/admin/pedidos/${o.id}/incidente" class="card">
        <label for="tipo">Tipo</label><select id="tipo" name="tipo"><option value="faltante">Faltante</option><option value="cancelacion">Cancelación</option><option value="reclamo">Reclamo procedente</option></select>
        <label for="nota">Evidencia</label><textarea id="nota" name="nota" required></textarea><p><button>Registrar</button></p></form>` : ''}`));
  });

  r.post('/pedidos/:id/incidente', (req, res) => {
    try {
      registerAttributableIncident(ctx, req.params.id, req.body.tipo, String(req.body.nota ?? ''), 'admin');
      res.redirect(303, `/admin/pedidos/${req.params.id}`);
    } catch (e: any) {
      res.redirect(303, `/admin/pedidos/${req.params.id}?msg=${encodeURIComponent(e.message)}`);
    }
  });

  r.get('/comercios', (_req, res) => {
    const ms = all<any>(ctx.db, 'SELECT * FROM merchants ORDER BY trade_name');
    const snaps = new Map(
      all<any>(ctx.db, 'SELECT s.* FROM merchant_score_snapshots s WHERE s.id IN (SELECT MAX(id) FROM merchant_score_snapshots GROUP BY merchant_id)').map((s) => [s.merchant_id, s]),
    );
    res.send(page('Comercios', html`<h1>Comercios asociados</h1>
      <form method="post" action="/admin/comercios/recalcular"><button class="secondary">Recalcular puntajes</button></form>
      <div class="tablewrap"><table><thead><tr><th>Comercio</th><th>Datos legales</th><th>Estado</th><th>Cobertura</th><th>Puntaje</th><th>Programa (no afecta asignación)</th></tr></thead><tbody>
      ${ms.map((m) => {
        const s = snaps.get(m.id);
        const cps = all<any>(ctx.db, 'SELECT postal_code FROM merchant_coverage WHERE merchant_id = ?', m.id).map((c) => c.postal_code).join(', ');
        return html`<tr><td><a href="/admin/comercios/${m.id}">${m.trade_name}</a>${m.is_demo ? html` <span class="badge">demo</span>` : ''}</td>
          <td class="small">${m.legal_name}<br>${m.cuit} · ${m.iva_condition}<br>${m.legal_address}</td>
          <td><form method="post" action="/admin/comercios/${m.id}/estado"><select name="status" aria-label="Estado">${['pendiente_alta', 'activo', 'suspendido', 'baja'].map((st) => html`<option ${st === m.status ? 'selected' : ''}>${st}</option>`)}</select> <button class="secondary">Guardar</button></form></td>
          <td class="small">${cps}<br>Radio ${m.coverage_radius_km} km · Capacidad ${m.daily_capacity}/día</td>
          <td>${s ? html`${s.score}<br><span class="small muted">${fmtDate(s.computed_at)}</span>` : '-'}</td>
          <td class="small">${m.wholesale_tier ?? '-'} · ${money(m.wholesale_volume_12m_cents)}</td></tr>`;
      })}
      </tbody></table></div>`));
  });

  r.post('/comercios/recalcular', (_req, res) => {
    recalculateAll(ctx);
    res.redirect(303, '/admin/comercios');
  });

  r.post('/comercios/:id/estado', (req, res) => {
    const st = String(req.body.status);
    if (['pendiente_alta', 'activo', 'suspendido', 'baja'].includes(st)) {
      run(ctx.db, 'UPDATE merchants SET status = ?, updated_at = ? WHERE id = ?', st, ctx.clock.now().toISOString(), req.params.id);
    }
    res.redirect(303, '/admin/comercios');
  });

  r.get('/comercios/:id', (req, res) => {
    const m = get<any>(ctx.db, 'SELECT * FROM merchants WHERE id = ?', req.params.id);
    if (!m) return res.status(404).send(page('Comercio', html`<p>No encontrado</p>`));
    const snaps = all<any>(ctx.db, 'SELECT * FROM merchant_score_snapshots WHERE merchant_id = ? ORDER BY id DESC LIMIT 10', m.id);
    const inv = all<any>(ctx.db, 'SELECT p.name, i.quantity, i.offered, i.updated_at FROM merchant_inventory i JOIN products p ON p.id = i.product_id WHERE i.merchant_id = ? ORDER BY p.name', m.id);
    const comp = get<any>(ctx.db, 'SELECT * FROM merchant_compliance WHERE merchant_id = ?', m.id);
    const last = snaps[0] && JSON.parse(snaps[0].factors_json);
    res.send(page(m.trade_name, html`<p><a href="/admin/comercios">← Comercios</a></p><h1>${m.trade_name}</h1>
      <div class="two"><div class="card"><h2>Datos legales</h2><p>${m.legal_name}<br>CUIT ${m.cuit} · ${m.iva_condition}<br>${m.legal_address}<br>${m.contact_email} · ${m.contact_phone}</p>
        <h2>Operación</h2><p>Envío: ${m.offers_delivery ? `sí, ${money(m.shipping_cost_cents)}, ${m.delivery_days_min}-${m.delivery_days_max} días hábiles` : 'no'}<br>Retiro: ${m.offers_pickup ? `sí, ${m.pickup_ready_hours} h` : 'no'}<br>Capacidad diaria: ${m.daily_capacity}</p>
        <h2>Estándares</h2><p>Capacitaciones ${comp?.trainings_completed ?? 0}/${comp?.trainings_required ?? 0} · Auditoría de marca ${comp?.brand_audit_items_passed ?? 0}/${comp?.brand_audit_items_total ?? 0} (${fmtDate(comp?.audited_at)})</p></div>
      <div class="card"><h2>Último puntaje: ${last?.score ?? '-'}</h2>${last ? html`<table><thead><tr><th>Factor</th><th>Valor</th><th>Peso</th><th>Aporte</th></tr></thead><tbody>
        ${SCORE_FACTORS.map((f) => html`<tr><td>${f}<br><span class="small muted">${JSON.stringify(last.factors[f].detail)}</span></td><td>${last.factors[f].value}</td><td>${last.factors[f].weight}</td><td>${last.factors[f].contribution}</td></tr>`)}
        </tbody></table><details><summary>Insumos</summary><pre>${JSON.stringify(last.inputs, null, 2)}</pre></details>` : ''}</div></div>
      <h2>Historial de puntajes</h2><ul>${snaps.map((s) => html`<li>${fmtDate(s.computed_at)} · ${s.score} · config v${s.config_version_id}</li>`)}</ul>
      <h2>Inventario</h2><div class="tablewrap"><table><tbody>${inv.map((i) => html`<tr><td>${i.name}</td><td>${i.quantity}</td><td>${i.offered ? 'ofrecido' : 'no ofrecido'}</td><td>${fmtDate(i.updated_at)}</td></tr>`)}</tbody></table></div>`));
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
