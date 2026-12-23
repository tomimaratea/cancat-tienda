/* Pantallas de «Administración de base de comercios». Las reglas están en nucleo.js y el guardado en almacen.js. */
(() => {
'use strict';
const N = window.CRMNucleo, A = window.CRMAlmacen; let app = null, ocupado = false, alCerrar = null, dl = null;
const $ = id => document.getElementById(id), esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = n => Number(n || 0).toLocaleString('es-AR'), pl = (n, s, p) => `${num(n)} ${n === 1 ? s : p}`, com = n => pl(n, 'comercio', 'comercios');
const fecha = s => { const d = new Date(s); return isNaN(d) ? '' : d.toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' }) };
const TIPOS = { importar_agregar: 'Importación: agregar', importar_actualizar: 'Importación: actualizar', importar_reemplazar: 'Importación: reemplazar', eliminar_seleccion: 'Eliminación de seleccionados', eliminar_filtro: 'Eliminación por filtros', eliminar_todo: 'Eliminación total', restaurar: 'Restauración', exportar: 'Exportación' };
const body = $('abody'), dlg = $('adm');

function abrir(titulo, html) { $('at').textContent = titulo; body.innerHTML = html; if (!dlg.open) dlg.showModal(); dlg.scrollTop = 0; body.querySelector('[data-foco]')?.focus() }
function cerrar() { if (ocupado) return; const f = alCerrar; alCerrar = null; dlg.close(); f?.() }
dlg.addEventListener('cancel', e => { e.preventDefault(); cerrar() }); $('aclose').addEventListener('click', cerrar);
const on = (id, ev, fn) => $(id)?.addEventListener(ev, fn);
const error = m => { const e = $('aerr'); if (e) { e.textContent = m; e.hidden = false; e.scrollIntoView({ block: 'nearest' }) } };
const ERR = '<p class="err" id="aerr" role="alert" hidden></p>';
const mensaje = e => e instanceof A.ErrorBase ? e.message : e?.code === 'quota_exceeded' ? 'Se llenó el almacenamiento.' : e?.code === 'invalid_argument' ? 'No tenés permiso para modificar la base.' : e?.code ? 'El almacenamiento no respondió.' : e?.message || 'Error inesperado.';

async function bajar(nombre, datos) {
  dl ||= await Promise.resolve(window.claude?.use?.('downloads')).catch(() => null);
  if (!dl) { app.toast('Las descargas no están disponibles en esta vista'); return false }
  try { await dl.save({ filename: nombre, data: datos }); app.toast('Archivo descargado'); return true }
  catch (e) { if (e?.code !== 'declined') app.toast('No se pudo descargar el archivo'); return false }
}
const tabla = (cols, filas, max = 200) => `<div class="scroll"><table class="stack"><thead><tr>${cols.map(c => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${filas.slice(0, max).map(f => `<tr>${f.map(v => `<td>${esc(v)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>${filas.length > max ? `<p class="muted">Se muestran ${num(max)} de ${num(filas.length)}.</p>` : ''}`;
const caja = (t, n, html, abierta) => n ? `<details class="box"${abierta ? ' open' : ''}><summary>${esc(t)} (${num(n)})</summary>${html}</details>` : '';
const kpi = (n, l, r) => `<div class="kpi${r && n ? ' r' : ''}"><b>${num(n)}</b><span>${esc(l)}</span></div>`;
const estado = (id, propio) => app.crm[id] || (propio ? null : actuales.find2(id)?.s0) || null;
let actuales = [];
/* Foto de la base sobre la que se arma la vista previa. */
function foto() { actuales = A.conIndice(app.all().slice()); return { actuales, puntero: app.ver, absorbidos: app.absorbidos } }
const tablaConservar = (t, l) => caja(t, l.length, tabla(['Comercio', 'Municipio', 'Domicilio', 'Por qué se conserva'], l.map(c => [c.n || 'Sin nombre', c.m, c.a || '', c.por.join(', ')])));
const nombresDe = ids => ids.map(i => actuales.find2(i)).map(p => [p.n || 'Sin nombre', p.m, p.a || '', N.ETAPAS[(estado(p.i) || {}).s || 'nuevo']]);
const pedirPalabra = w => `<label>Para confirmar, escribí ${w}<input id="apal" autocomplete="off" autocapitalize="characters" spellcheck="false"></label>`;

/* Corre la operación. Devuelve el resultado o null; ante un cambio de la base, llama a rehacer(). */
async function correr(btn, o, rehacer) {
  ocupado = true; const t = btn.textContent; btn.disabled = true; btn.textContent = 'Guardando copia y aplicando…'; $('aclose').disabled = true; for (const b of body.querySelectorAll('button,input,select')) b.disabled = true;
  try {
    const r = await A.ejecutar(app.db, { ...o, usuario: (await app.user?.id()) || '', actuales: o.f.actuales, punteroVisto: o.f.puntero, absorbidos: o.f.absorbidos, crm: app.crm, hoy: app.today() });
    alCerrar = null; app.SEL.clear(); await app.usarPuntero(r.version); return r;
  } catch (e) {
    if (e.codigo === 'cambio') { ocupado = false; rehacer(); error(e.message); return null }
    for (const b of body.querySelectorAll('button,input,select')) b.disabled = false; btn.textContent = t; error(`${mensaje(e)} ${e.codigo === 'confirmacion' ? '' : 'No se modificó la base: sigue como estaba.'}`); return null;
  } finally { ocupado = false; $('aclose').disabled = false }
}
function final(titulo, r, lineas) {
  abrir(titulo, `<p>${lineas.map(esc).join('<br>')}</p>${r.avisoAuditoria ? '<p class="err">La operación se hizo, pero no se pudo anotar en el historial.</p>' : ''}<p class="muted">Quedó una copia de seguridad de la base anterior. Podés volver a ella desde «Restaurar copia de seguridad».</p><div class="foot"><button class="btn pri" id="afin" data-foco>Listo</button></div>`); on('afin', 'click', cerrar);
}

/* ---------- importar ---------- */
const MODOS = { agregar: ['Agregar', 'Suma los comercios nuevos. Los que ya están no se tocan.'], actualizar: ['Actualizar', 'Actualiza los datos de los que ya están y suma los nuevos, sin duplicar.'], reemplazar: ['Reemplazar', 'La base pasa a ser el contenido del archivo. Se conservan los comercios protegidos.'] };
let im = null;
function importar1() {
  const m = im?.modo || 'agregar';
  abrir('Importar comercios', `${ERR}<label>Archivo CSV o XLSX (hasta 10 MB y ${num(N.LIMITES.filas)} filas)<input type="file" id="afile" accept=".csv,.xlsx"></label>
    <fieldset class="opts"><legend>Qué hacer con los datos</legend>${Object.entries(MODOS).map(([k, [t, d]]) => `<label class="opt"><input type="radio" name="amodo" value="${k}"${k === m ? ' checked' : ''}><span><b>${t}</b>${d}</span></label>`).join('')}</fieldset>
    <p class="muted">Todavía no se guarda nada: primero ves la vista previa. Las notas, etapas y demás seguimiento de los comercios que ya están no se modifican en ninguna modalidad.</p>
    <div class="foot"><button class="btn pri" id="asig">Continuar</button><button class="btn" id="apla">Descargar plantilla</button></div>`);
  on('apla', 'click', plantilla);
  on('asig', 'click', async () => {
    const f = $('afile').files[0]; if (!f) return error('Elegí un archivo.'); if (f.size > N.LIMITES.bytes) return error('El archivo supera los 10 MB.');
    try { const hojas = N.leerArchivo(f.name, new Uint8Array(await f.arrayBuffer())); im = { archivo: f.name, hojas, h: 0, modo: body.querySelector('[name=amodo]:checked').value, dudosos: 'omitir' }; ponerHoja(0); importar2() } catch (e) { error(e.message) }
  });
}
function ponerHoja(i) { im.h = i; im.enc = N.filaEncabezado(im.hojas[i].filas); mapear() }
function mapear() { const F = im.hojas[im.h].filas; im.ancho = Math.max(...F.slice(0, 200).map(f => f.length)); im.titulos = Array.from({ length: im.ancho }, (_, i) => F[im.enc]?.[i] || ''); im.mapa = N.sugerirMapeo(im.titulos) }
function importar2() {
  const F = im.hojas[im.h].filas, ej = F.slice(im.enc + 1).filter(f => f.some(Boolean)).slice(0, 6), total = F.slice(im.enc + 1).filter(f => f.some(Boolean)).length;
  const ops = s => `<option value="">No importar</option>` + N.CAMPOS.map(c => `<option value="${c.k}"${c.k === s ? ' selected' : ''}>${esc(c.l)}${c.req ? ' (obligatorio)' : ''}</option>`).join('');
  abrir('Vista previa y columnas', `${ERR}<p><b>${esc(im.archivo)}</b> · ${pl(total, 'fila', 'filas')} · ${MODOS[im.modo][0]}</p>
    <div class="row2">${im.hojas.length > 1 ? `<label>Hoja<select id="ahoja">${im.hojas.map((h, i) => `<option value="${i}"${i === im.h ? ' selected' : ''}>${esc(h.nombre)}</option>`).join('')}</select></label>` : ''}<label>Fila con los títulos<input id="aenc" type="number" min="1" max="${F.length}" value="${im.enc + 1}"></label></div>
    <p class="muted">Indicá a qué campo del CRM va cada columna. Ya marcamos las que reconocimos.</p>
    <div class="scroll"><table class="map"><thead><tr>${im.titulos.map((t, i) => `<th>${esc(t || `Columna ${i + 1}`)}<select data-c="${i}" aria-label="Campo para ${esc(t || `columna ${i + 1}`)}">${ops(im.mapa[i])}</select></th>`).join('')}</tr></thead><tbody>${ej.map(f => `<tr>${im.titulos.map((_, i) => `<td>${esc(f[i] || '')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
    <div class="foot"><button class="btn pri" id="arev">Revisar importación</button><button class="btn" id="avol">Volver</button><button class="btn" id="acan">Cancelar</button></div>`);
  on('ahoja', 'change', e => { ponerHoja(+e.target.value); importar2() });
  on('aenc', 'change', e => { im.enc = Math.min(F.length, Math.max(1, +e.target.value || 1)) - 1; mapear(); importar2() });
  body.querySelectorAll('[data-c]').forEach(s => s.addEventListener('change', () => { im.mapa[+s.dataset.c] = s.value }));
  on('avol', 'click', importar1); on('acan', 'click', cerrar);
  on('arev', 'click', () => { if (im.hojas[im.h].exceso) return error(`Esta hoja supera las ${num(N.LIMITES.filas)} filas. Elegí otra o dividila.`); const m = N.errorMapeo(im.mapa); if (m) return error(m); importar3() });
}
function importar3() {
  if (!app.listo) return error('Todavía se están cargando los datos guardados. Probá en unos segundos.');
  const f = foto(), pre = Date.now().toString(36), munis = Object.entries(app.MUNI).flatMap(([c, l]) => l.map(m => ({ m, c }))); let plan;
  const armar = est => { let k = 0; return N.planImportar({ filas: im.hojas[im.h].filas, encabezado: im.enc, mapa: im.mapa, modo: im.modo, dudosos: im.dudosos, actuales: f.actuales, estado: est, hoy: app.today(), nuevoId: () => `m-${pre}-${(k++).toString(36)}`, munis }) };
  try { plan = armar(estado) } catch (e) { return error(e.message) }
  const c = plan.cuenta, firma = N.firmaPlan(plan), rep = im.modo === 'reemplazar', bloq = plan.sinValidas ? 'Ninguna fila del archivo se puede cargar.' : plan.vacio ? 'No hay cambios para aplicar.' : '';
  const cancelada = () => A.registrar(app.db, { tipo: 'importar_' + im.modo, archivo: im.archivo, resultado: 'cancelada', cuenta: c, u: im.u || '' }).catch(() => {});
  app.user?.id().then(u => { im.u = u }); alCerrar = cancelada;
  const de = a => plan.items.filter(a);
  abrir('Revisar importación', `${ERR}<p><b>${esc(im.archivo)}</b> · ${MODOS[im.modo][0]} · ${pl(c.filas, 'fila', 'filas')}. Nada cambió todavía.</p>
    <div class="nums">${kpi(c.agregar, 'se incorporan')}${kpi(c.actualizar, 'se actualizan')}${kpi(c.eliminar, 'se eliminan', true)}${kpi(c.preservar, rep ? 'se preservan aunque no estén en el archivo' : 'se preservan sin cambios')}${kpi(c.omitir, 'filas omitidas')}</div>
    <p>La base pasa de ${num(c.antes)} a <b>${com(c.despues)}</b>.${c.iguales ? ` ${pl(c.iguales, 'fila ya coincide', 'filas ya coinciden')} con el CRM y no cambia${c.iguales === 1 ? '' : 'n'} nada.` : ''}${c.sucursales ? ` ${pl(c.sucursales, 'fila se toma', 'filas se toman')} como otra sucursal de un comercio conocido.` : ''}</p>
    ${c.omitir ? `<p class="muted">Motivos de las omitidas. ${[[c.existentes, 'ya están en el CRM'], [c.duplicados, 'repetidas en el archivo'], [im.dudosos === 'omitir' ? c.dudosos : 0, 'posibles duplicados'], [c.invalidos, 'con errores']].filter(x => x[0]).map(x => `${x[1]}: ${num(x[0])}`).join(' · ')}</p>` : ''}
    ${c.dudosos ? `<fieldset class="opts"><legend>${pl(c.dudosos, 'posible duplicado', 'posibles duplicados')} sin datos para confirmar</legend><label class="opt"><input type="radio" name="adud" value="omitir"${im.dudosos === 'omitir' ? ' checked' : ''}><span><b>No cargarlos</b>El comercio que ya está en el CRM se conserva.</span></label><label class="opt"><input type="radio" name="adud" value="agregar"${im.dudosos === 'agregar' ? ' checked' : ''}><span><b>Cargarlos como comercios nuevos</b>Usalo si revisaste la lista y son locales distintos.</span></label></fieldset>` : ''}
    ${caja('Posibles duplicados', c.dudosos, tabla(['Fila', 'En el archivo', 'Domicilio', 'Motivo'], de(x => x.dudoso).map(x => [x.fila, x.n, x.a, x.por])))}
    ${caja('Se incorporan', c.agregar, tabla(['Fila', 'Comercio', 'Municipio', 'Domicilio'], de(x => x.accion === 'agregar').map(x => [x.fila, x.n, x.m, x.a])))}
    ${caja('Se actualizan', c.actualizar, tabla(['Fila', 'Comercio', 'Cambios', 'Reconocido por'], de(x => x.accion === 'actualizar').map(x => [x.fila, x.conN || x.n, x.cambios.map(d => `${d.campo}: ${d.antes || 'vacío'} → ${d.despues}`).join('; '), x.por])))}
    ${caja('Se eliminan', c.eliminar, tabla(['Comercio', 'Municipio', 'Domicilio', 'Etapa'], nombresDe(plan.eliminar)))}
    ${rep ? tablaConservar('Se preservan', plan.conservar) : ''}
    ${caja('Errores, avisos y filas omitidas', plan.incidencias.length, tabla(['Fila', 'Resultado', 'Campo', 'Valor', 'Detalle'], N.filasInforme(plan.incidencias).slice(1)))}
    ${bloq ? `<p class="note" style="margin:0">${bloq}</p>` : c.eliminar ? pedirPalabra('REEMPLAZAR') : ''}
    <div class="foot">${bloq ? '' : `<button class="btn ${c.eliminar ? 'bad' : 'pri'}" id="aok"${c.eliminar ? ' disabled' : ''}>${c.eliminar ? `Reemplazar y eliminar ${com(c.eliminar)}` : `Importar`}</button>`}${plan.incidencias.length ? '<button class="btn" id="ainf">Descargar informe de errores</button>' : ''}<button class="btn" id="avol">Volver</button><button class="btn" id="acan">Cancelar</button></div>`);
  body.querySelectorAll('[name=adud]').forEach(r => r.addEventListener('change', () => { im.dudosos = r.value; importar3() }));
  on('apal', 'input', e => { $('aok').disabled = e.target.value.trim() !== 'REEMPLAZAR' });
  on('ainf', 'click', () => bajar('informe-importacion.csv', N.escribirCSV(N.filasInforme(plan.incidencias))));
  on('avol', 'click', () => { alCerrar = null; importar2() }); on('acan', 'click', cerrar);
  on('aok', 'click', async e => { const r = await correr(e.target, { f, tipo: 'importar_' + im.modo, archivo: im.archivo, firma, plan: armar, confirmacion: $('apal')?.value.trim(), informe: plan.incidencias }, importar3);
    if (r) final('Importación completada', r, [`${pl(c.agregar, 'comercio incorporado', 'comercios incorporados')}, ${pl(c.actualizar, 'actualizado', 'actualizados')}, ${pl(c.eliminar, 'eliminado', 'eliminados')} y ${pl(c.omitir, 'fila omitida', 'filas omitidas')}.`, `La base tiene ahora ${com(c.despues)}.`]) });
}

/* ---------- eliminar ---------- */
function eliminar0() {
  const s = app.SEL.size, fl = app.filtros(), n = fl.length ? app.filtered().length : 0, t = app.all().length;
  abrir('Eliminar comercios', `${ERR}<div class="opts">
    <label class="opt"><input type="radio" name="aq" value="seleccion"${s ? ' checked' : ' disabled'}><span><b>Los seleccionados (${num(s)})</b>${s ? 'Los que marcaste en la lista.' : 'Marcá comercios en la lista para usar esta opción.'}</span></label>
    <label class="opt"><input type="radio" name="aq" value="filtro"${n ? (s ? '' : ' checked') : ' disabled'}><span><b>Los que coinciden con los filtros (${num(n)})</b>${fl.length ? esc(fl.join(' · ')) : 'No hay filtros aplicados.'}</span></label>
    <label class="opt"><input type="radio" name="aq" value="todo"${t ? '' : ' disabled'}><span><b>Todos los prospectos (${num(t)})</b>Vacía el CRM, salvo los comercios protegidos.</span></label></div>
    <p class="muted">Nunca se borran los adheridos, las altas en curso, los clientes activos de CanCat ni los que tienen acuerdo vigente u operaciones en curso.</p>
    <div class="foot"><button class="btn pri" id="asig">Continuar</button><button class="btn" id="acan">Cancelar</button></div>`);
  on('acan', 'click', cerrar); on('asig', 'click', () => { const q = body.querySelector('[name=aq]:checked')?.value; if (!q) return error('Elegí qué eliminar.'); eliminar1(q) });
}
function eliminar1(que, fijos) {
  if (!app.listo) { if (!dlg.open) abrir('Eliminar comercios', ERR); return error('Todavía se están cargando los datos guardados. Probá en unos segundos.') }
  const f = foto(), fl = app.filtros(), ids = fijos || (que === 'todo' ? f.actuales : que === 'filtro' ? app.filtered() : [...app.SEL].map(i => ({ i }))).map(p => p.i);
  const armar = est => N.planEliminar(ids, f.actuales, est, app.today()), plan = armar(estado), c = plan.cuenta, firma = N.firmaPlan(plan), todo = que === 'todo';
  abrir(c.eliminar ? `Eliminar ${com(c.eliminar)}` : 'Eliminar comercios', `${ERR}<div class="nums">${kpi(c.eliminar, 'se eliminan', true)}${kpi(c.preservar, 'protegidos, se conservan')}${kpi(c.despues, 'quedan en la base')}</div>
    ${que === 'filtro' ? `<p class="muted">Filtros: ${esc(fl.join(' · '))}</p>` : ''}
    ${caja('Se eliminan', c.eliminar, tabla(['Comercio', 'Municipio', 'Domicilio', 'Etapa'], nombresDe(plan.eliminar)))}${tablaConservar('Se conservan', plan.conservar)}
    ${!c.eliminar ? '<p class="note" style="margin:0">No hay comercios para eliminar: todos los elegidos están protegidos.</p>' : `<p>Antes de eliminar se guarda una copia de seguridad, desde la que podés restaurar.</p>${todo ? pedirPalabra('ELIMINAR') : `<label class="conf"><input type="checkbox" id="achk"> Confirmo que quiero eliminar ${com(c.eliminar)}</label>`}`}
    <div class="foot">${c.eliminar ? `<button class="btn bad" id="aok" disabled>Eliminar ${com(c.eliminar)}</button>` : ''}<button class="btn" id="acan">Cancelar</button></div>`);
  on('acan', 'click', cerrar); on('achk', 'change', e => { $('aok').disabled = !e.target.checked }); on('apal', 'input', e => { $('aok').disabled = e.target.value.trim() !== 'ELIMINAR' });
  on('aok', 'click', async e => { const r = await correr(e.target, { f, tipo: 'eliminar_' + que, archivo: '', firma, plan: armar, confirmacion: $('apal')?.value.trim() }, () => eliminar1(que, ids));
    if (r) final('Eliminación completada', r, [`Se eliminaron ${com(c.eliminar)}${c.preservar ? ` y se conservaron ${num(c.preservar)} protegidos` : ''}.`, `La base tiene ahora ${com(c.despues)}.`]) });
}

/* ---------- exportar y plantilla ---------- */
const libro = (l, est) => N.escribirXLSX([{ nombre: 'Comercios', filas: N.filasExportar(l, est) }, { nombre: 'Historial de etapas', filas: N.filasHistorial(l, est) }]);
const dia = () => app.today();
function exportar() {
  const fl = app.filtros(), n = app.filtered().length;
  abrir('Exportar comercios', `${ERR}<fieldset class="opts"><legend>Qué exportar</legend><label class="opt"><input type="radio" name="aq" value="todo" checked><span><b>Toda la base (${num(app.all().length)})</b>Incluye el seguimiento, las notas y las calificaciones.</span></label><label class="opt"><input type="radio" name="aq" value="filtro"${fl.length ? '' : ' disabled'}><span><b>Solo lo filtrado (${num(fl.length ? n : 0)})</b>${fl.length ? esc(fl.join(' · ')) : 'No hay filtros aplicados.'}</span></label></fieldset>
    <div class="foot"><button class="btn pri" id="ax">Descargar XLSX</button><button class="btn" id="ac">Descargar CSV</button></div><p class="muted">El XLSX suma una hoja con el historial de etapas. Los dos archivos se pueden volver a importar.</p>`);
  const go = async x => { if (!app.listo) return error('Todavía se están cargando los datos guardados. Probá en unos segundos.'); const q = body.querySelector('[name=aq]:checked').value, l = q === 'todo' ? app.all() : app.filtered(), est = i => app.st(l.i2.get(i)); l.i2 = new Map(l.map(p => [p.i, p]));
    const nom = `comercios-cancat-${dia()}.${x}`; if (await bajar(nom, x === 'xlsx' ? libro(l, est) : N.escribirCSV(N.filasExportar(l, est)))) A.registrar(app.db, { tipo: 'exportar', archivo: nom, resultado: 'completada', afectados: l.length, u: (await app.user?.id()) || '' }).catch(() => {}) };
  on('ax', 'click', () => go('xlsx')); on('ac', 'click', () => go('csv'));
}
function plantilla() {
  abrir('Descargar plantilla de importación', `<p>Completá una fila por comercio. Las columnas con asterisco son obligatorias. La fila de ejemplo no se carga.</p>
    ${tabla(['Campo', 'Qué va'], N.CAMPOS.filter(c => c.k !== 'i').map(c => [c.l + (c.req ? ' *' : ''), c.k === 't' ? Object.values(N.TIPOS).join(', ') : c.k === 'g_s' ? Object.values(N.ETAPAS).join(', ') : c.k === 'g_ag' || c.k === 'g_op' ? 'Sí o No' : c.k === 'g_d' || c.k === 'g_agu' ? 'Día/mes/año' : c.k === 'f' ? 'Separadas por punto y coma' : c.ej ? `Ej.: ${c.ej}` : '']))}
    <div class="foot"><button class="btn pri" id="ax">Descargar XLSX</button><button class="btn" id="ac">Descargar CSV</button></div>`);
  on('ax', 'click', () => bajar('plantilla-comercios.xlsx', N.escribirXLSX([{ nombre: 'Comercios', filas: N.filasPlantilla() }]))); on('ac', 'click', () => bajar('plantilla-comercios.csv', N.escribirCSV(N.filasPlantilla())));
}

/* ---------- historial y restauración ---------- */
const leer = async col => (await app.db.collection(col).get()).docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => a.at < b.at ? 1 : -1);
const nombres = async l => { const ids = [...new Set(l.map(x => x.u).filter(Boolean))], p = ids.length ? await app.user?.profiles(ids) : {}, yo = await app.user?.me(); return u => p?.[u]?.name || (u && u === yo?.id ? yo.name || 'Vos' : 'Sin identificar') };
async function historial(todas) {
  abrir('Historial de importaciones', `${ERR}<p class="muted">Cargando…</p>`);
  let ops, cps, nom; try { [ops, cps] = await Promise.all([leer('operaciones'), leer('copias')]); nom = await nombres(ops) } catch (e) { return error(mensaje(e)) }
  const hay = new Set(cps.filter(c => c.ok).map(c => c.id)), l = ops.filter(o => todas || /^importar/.test(o.tipo)), det = o => { const c = o.cuenta || {}; return [[c.agregar, 'nuevos'], [c.actualizar, 'actualizados'], [c.eliminar, 'eliminados'], [c.preservar, 'preservados'], [c.omitir, 'omitidos']].filter(x => x[0]).map(x => `${x[1]}: ${num(x[0])}`).join(' · ') };
  abrir('Historial de importaciones', `${ERR}<label>Mostrar<select id="afil"><option value="">Solo importaciones</option><option value="1"${todas ? ' selected' : ''}>Todas las operaciones masivas</option></select></label>
    ${l.length ? `<div class="scroll"><table class="stack"><thead><tr><th>Fecha y hora</th><th>Usuario</th><th>Operación</th><th>Archivo</th><th>Registros afectados</th><th>Resultado</th><th>Copia de seguridad</th></tr></thead><tbody>${l.slice(0, 300).map(o => `<tr style="cursor:default"><td>${esc(fecha(o.at))}</td><td>${esc(nom(o.u))}</td><td>${esc(TIPOS[o.tipo] || o.tipo)}</td><td>${esc(o.archivo || '—')}${o.informe ? `<br><button class="btn" data-inf="${esc(o.id)}">Informe</button>` : ''}</td><td>${num(o.afectados)}${o.resultado === 'completada' && det(o) ? `<br><span class="muted">${esc(det(o))}</span>` : ''}</td><td><span class="pill ${o.resultado === 'fallida' ? 'won' : o.resultado === 'cancelada' ? 'lost' : ''}">${esc({ completada: 'Completada', fallida: 'Falló, sin cambios', cancelada: 'Cancelada' }[o.resultado] || o.resultado)}</span>${o.error ? `<br><span class="muted">${esc(o.error)}</span>` : ''}</td><td>${hay.has(o.copia) ? `<button class="btn" data-cop="${esc(o.copia)}">Ver copia</button>` : o.copia ? 'Vencida' : '—'}</td></tr>`).join('')}</tbody></table></div>` : `<p>Todavía no hay ${todas ? 'operaciones' : 'importaciones'} registradas.</p>`}`);
  on('afil', 'change', e => historial(e.target.value));
  body.querySelectorAll('[data-inf]').forEach(b => b.addEventListener('click', () => bajar('informe-importacion.csv', N.escribirCSV(N.filasInforme(ops.find(o => o.id === b.dataset.inf).informe)))));
  body.querySelectorAll('[data-cop]').forEach(b => b.addEventListener('click', () => restaurar1(b.dataset.cop)));
}
async function restaurar0() {
  abrir('Restaurar copia de seguridad', `${ERR}<p class="muted">Cargando…</p>`); let l, nom; try { l = (await leer('copias')).filter(c => c.ok); nom = await nombres(l) } catch (e) { return error(mensaje(e)) }
  abrir('Restaurar copia de seguridad', `${ERR}<p class="muted">Se guarda una copia antes de cada importación, eliminación o restauración. Quedan las últimas ${A.COPIAS}.</p>${l.length ? `<div class="scroll"><table class="stack"><thead><tr><th>Fecha y hora</th><th>Guardada antes de</th><th>Usuario</th><th>Comercios</th><th></th></tr></thead><tbody>${l.map(c => `<tr style="cursor:default"><td>${esc(fecha(c.at))}</td><td>${esc(TIPOS[c.motivo] || c.motivo)}</td><td>${esc(nom(c.u))}</td><td>${num(c.n)}</td><td data-l="Copia"><button class="btn" data-cop="${esc(c.id)}">Ver y restaurar</button></td></tr>`).join('')}</tbody></table></div>` : '<p>Todavía no hay copias. La primera se guarda sola antes de la primera operación masiva.</p>'}`);
  body.querySelectorAll('[data-cop]').forEach(b => b.addEventListener('click', () => restaurar1(b.dataset.cop)));
}
async function restaurar1(id) {
  abrir('Restaurar copia de seguridad', `${ERR}<p class="muted">Comprobando la copia…</p>`); let cp; try { cp = await A.leerCopia(app.db, id) } catch (e) { return error(mensaje(e)) }
  if (!app.listo) return error('Todavía se están cargando los datos guardados. Probá en unos segundos.');
  const f = foto(), armar = est => N.planRestaurar(cp, f.actuales, est, app.today()), plan = armar(estado), c = plan.cuenta, firma = N.firmaPlan(plan), nada = !c.agregar && !c.actualizar && !c.eliminar;
  abrir('Restaurar copia de seguridad', `${ERR}<p>Copia del <b>${esc(fecha(cp.cab.at))}</b> con ${com(cp.base.length)}.</p>
    <div class="nums">${kpi(c.agregar, 'vuelven a la base')}${kpi(c.actualizar, 'recuperan sus datos')}${kpi(c.eliminar, 'se quitan: no estaban en la copia', true)}${kpi(c.preservar, 'protegidos que se conservan')}${kpi(c.despues, 'quedan en la base')}</div>
    ${caja('Se quitan', c.eliminar, tabla(['Comercio', 'Municipio', 'Domicilio', 'Etapa'], nombresDe(plan.eliminar)))}${tablaConservar('Se conservan', plan.conservar)}
    <p class="muted">Se restauran la lista y los datos de cada comercio. El seguimiento cargado después de la copia (etapas, notas, historial) no se pierde.</p>
    ${nada ? '<p class="note" style="margin:0">La base ya es igual a esta copia.</p>' : pedirPalabra('RESTAURAR')}
    <div class="foot">${nada ? '' : '<button class="btn pri" id="aok" disabled>Restaurar</button>'}<button class="btn" id="abaj">Descargar esta copia (XLSX)</button><button class="btn" id="acan">Cancelar</button></div>`);
  on('acan', 'click', cerrar); on('apal', 'input', e => { $('aok').disabled = e.target.value.trim() !== 'RESTAURAR' });
  on('abaj', 'click', () => { const m = new Map(cp.base.map(p => [p.i, p])); bajar(`copia-comercios-${cp.cab.at.slice(0, 10)}.xlsx`, libro(cp.base, i => cp.estado[i] || m.get(i)?.s0)) });
  on('aok', 'click', async e => { const r = await correr(e.target, { f, tipo: 'restaurar', archivo: '', firma, plan: armar, confirmacion: $('apal').value.trim() }, () => restaurar1(id)); if (r) final('Copia restaurada', r, [`La base tiene ahora ${com(c.despues)}.`]) });
}

const ACC = { importar: () => { im = null; importar1() }, exportar, eliminar: eliminar0, historial: () => historial(''), restaurar: restaurar0, plantilla };
function resumen() { if (!app?.admin) return; $('admsec').hidden = $('irbase').hidden = false; if (!app.listo) { $('admsub').textContent = 'Cargando la base…'; return } const l = app.all(), h = app.today(); $('admsub').textContent = `${com(l.length)} en la base, ${pl(l.filter(p => N.proteccion(p, app.st(p), h).length).length, 'protegido', 'protegidos')} de eliminaciones masivas. Antes de cada cambio se guarda una copia de seguridad.` }
function iniciar() { app = window.CRMApp; if (!app || iniciar.ya) return; iniciar.ya = true; resumen(); if (!app.admin) return; document.querySelector('.acts').addEventListener('click', e => { const b = e.target.closest('[data-a]'); if (b) ACC[b.dataset.a]() }); $('seldel').addEventListener('click', () => eliminar1('seleccion')) }
addEventListener('crm-app', iniciar); addEventListener('crm-base', resumen); iniciar();
})();
