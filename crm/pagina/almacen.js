/* Guardado de la base de comercios en el almacenamiento de la página.

   base/actual                    puntero: qué versión está vigente. Cambiarlo es UNA sola escritura.
   versiones/{v} + /partes/{n}    lista completa de comercios de cada versión (partida: límite de 256 KB por documento)
   copias/{c}    + /partes/{n}    copia de seguridad: lista de comercios + seguimiento (crm/*) de ese momento
   operaciones/{id}               auditoría
   bloqueo/base                   evita dos operaciones masivas a la vez
   crm/{id}, extra/{id}           como siempre: seguimiento y altas a mano. Las operaciones masivas NUNCA los modifican ni borran.

   Una operación masiva escribe primero la copia y la versión nueva, las relee para comprobarlas y recién ahí mueve
   el puntero. Si algo falla antes, la base vigente queda intacta porque nadie la tocó. */
(function (raiz) {
'use strict';
const N = typeof require === 'function' ? require('./nucleo.js') : raiz.CRMNucleo;
const PARTE = 150000, COPIAS = 40;
const bytes = s => { let n = s.length; for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); if (c > 127) n += c > 2047 ? 2 : 1 } return n };
const uid = p => p + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
class ErrorBase extends Error { constructor(msg, codigo) { super(msg); this.codigo = codigo } }

function partir(lista) { const out = []; let a = [], t = 0; for (const x of lista) { const b = bytes(JSON.stringify(x)) + 1; if (b > 240000) throw new ErrorBase('Un registro es demasiado grande para guardarlo.'); if (t + b > PARTE && a.length) { out.push(a); a = []; t = 0 } a.push(x); t += b } if (a.length) out.push(a); return out }
/* Los fallos pasajeros se reintentan una vez. */
async function firme(fn) { try { return await fn() } catch (e) { if (e?.code !== 'unavailable') throw e; await new Promise(r => setTimeout(r, 300 + Math.random() * 500)); return fn() } }

async function escribirConjunto(db, ruta, meta, grupos) {
  const partes = []; for (const [g, lista] of Object.entries(grupos)) for (const r of partir(lista)) partes.push({ g, r });
  const h = N.huella(partes.map(p => N.canon(p)).join('\n'));
  await firme(() => db.doc(ruta).set({ ...meta, partes: partes.length, huella: h, ok: false }));
  for (let i = 0; i < partes.length; i++) await firme(() => db.doc(`${ruta}/partes/${String(i).padStart(4, '0')}`).set(partes[i]));
  await leerConjunto(db, ruta, { partes: partes.length, huella: h }); // releer antes de darlo por bueno
  await firme(() => db.doc(ruta).update({ ok: true }));
}
async function leerConjunto(db, ruta, cab) {
  if (!cab) { const s = await firme(() => db.doc(ruta).get()); cab = s.exists ? s.data() : null; if (!cab || !cab.ok) throw new ErrorBase('No se encontró una versión completa de esos datos.', 'incompleta') }
  const partes = []; for (let i = 0; i < cab.partes; i += 6) partes.push(...await Promise.all(Array.from({ length: Math.min(6, cab.partes - i) }, async (_, j) => { const s = await firme(() => db.doc(`${ruta}/partes/${String(i + j).padStart(4, '0')}`).get()); if (!s.exists) throw new ErrorBase('Faltan datos guardados.', 'incompleta'); return s.data() })));
  if (N.huella(partes.map(p => N.canon({ g: p.g, r: p.r })).join('\n')) !== cab.huella) throw new ErrorBase('Los datos guardados no pasan el control de integridad.', 'dañada');
  const out = {}; for (const p of partes) (out[p.g] ||= []).push(...p.r); return { cab, ...out };
}
async function borrarConjunto(db, ruta, partes) { for (let i = 0; i < (partes || 0); i++) await db.doc(`${ruta}/partes/${String(i).padStart(4, '0')}`).delete(); await db.doc(ruta).delete() }

const leerVersion = (db, v) => leerConjunto(db, 'versiones/' + v).then(r => ({ lista: r.base || [], absorbidos: r.cab.abs || [] }));
const leerCopia = (db, c) => leerConjunto(db, 'copias/' + c).then(r => ({ cab: r.cab, base: r.base || [], estado: Object.fromEntries((r.estado || []).map(x => [x.i, x.e])) }));

/* Seguimiento de último momento: lo que protege a un comercio pudo cambiar en otro dispositivo. */
async function protegidosFrescos(db) {
  const c = db.collection('crm'), out = {};
  for (const q of [c.where('s', 'in', ['ganado', 'alta']), c.where('ag', '==', true), c.where('op', '==', true)]) for (const d of (await firme(() => q.get())).docs) out[d.id] = d.data();
  return out;
}

/* Ejecuta una operación masiva.
   o: { tipo, usuario, archivo, punteroVisto, actuales, crm, extras(ids), hoy, firma, plan(estado) -> plan, confirmacion, informe }
   Devuelve { plan, copia, operacion } o lanza un error con la base intacta. */
async function ejecutar(db, o) {
  let copia = null, version = null, plan = null, movido = false; const quien = o.usuario || '', titular = uid('t');
  const auditar = async (resultado, extra) => { const id = uid('op'); const inc = (o.informe || []).slice(0, 400);
    const doc = { at: new Date().toISOString(), u: quien, tipo: o.tipo, archivo: o.archivo || '', afectados: resultado === 'completada' && plan ? (plan.cuenta.agregar || 0) + (plan.cuenta.actualizar || 0) + (plan.cuenta.eliminar || 0) : 0, resultado, copia: movido || resultado === 'completada' ? copia || '' : '', cuenta: plan?.cuenta || {}, ...extra };
    if (inc.length && bytes(JSON.stringify(inc)) < 180000) { doc.informe = inc; doc.informeTotal = o.informe.length } await firme(() => db.doc('operaciones/' + id).set(doc)); return id };
  if (o.tipo === 'eliminar_todo' && o.confirmacion !== 'ELIMINAR') throw new ErrorBase('Para eliminar todos los prospectos hay que escribir ELIMINAR.', 'confirmacion');
  if (!o.firma) throw new ErrorBase('Falta la vista previa de la operación.', 'confirmacion');
  const tomar = () => firme(() => db.doc('bloqueo/base').acquire({ holder: titular, ttlMs: 180000 }));
  let bl = await tomar(); const falta = Date.parse(bl.expiresAt) - Date.now(); // la reserva anterior tarda un segundo en liberarse
  if (!bl.acquired && falta < 2500) { await new Promise(r => setTimeout(r, Math.max(0, falta) + 300)); bl = await tomar() }
  if (!bl.acquired) throw new ErrorBase('Hay otra operación masiva en curso. Esperá unos minutos y probá de nuevo.', 'ocupado');
  try {
    const vig = await firme(() => db.doc('base/actual').get()), v0 = vig.exists ? vig.data().v : '';
    if (v0 !== (o.punteroVisto || '')) throw new ErrorBase('La base cambió desde la vista previa. Revisá los números de nuevo.', 'cambio');
    const fres = await protegidosFrescos(db), crm = { ...o.crm, ...fres }, estado = (id, propio) => crm[id] || (propio ? null : o.actuales.find2(id)?.s0) || null;
    plan = o.plan(estado);
    if (N.firmaPlan(plan) !== o.firma) throw new ErrorBase('La base cambió desde la vista previa. Revisá los números de nuevo.', 'cambio');
    if (o.tipo === 'importar_reemplazar' && plan.cuenta.eliminar && o.confirmacion !== 'REEMPLAZAR') throw new ErrorBase('Para reemplazar la base hay que escribir REEMPLAZAR.', 'confirmacion');
    if (o.tipo === 'restaurar' && o.confirmacion !== 'RESTAURAR') throw new ErrorBase('Para restaurar hay que escribir RESTAURAR.', 'confirmacion');
    // Controles finales, independientes de cómo se armó el plan.
    const ids = new Set(plan.resultado.map(p => p.i));
    if (ids.size !== plan.resultado.length) throw new ErrorBase('La operación dejaría identificadores repetidos.');
    for (const p of o.actuales) if (!ids.has(p.i) && N.proteccion(p, estado(p.i), o.hoy).length) throw new ErrorBase('La operación borraría un comercio protegido.', 'protegido');
    if (plan.resultado.some(p => !p.i || !p.m)) throw new ErrorBase('La operación dejaría registros sin datos obligatorios.');
    const at = new Date().toISOString();
    copia = uid('c'); version = uid('v');
    await escribirConjunto(db, 'copias/' + copia, { at, u: quien, motivo: o.tipo, n: o.actuales.length }, { base: o.actuales, estado: Object.entries(crm).map(([i, e]) => ({ i, e })) });
    await escribirConjunto(db, 'versiones/' + version, { at, u: quien, n: plan.resultado.length, abs: o.absorbidos }, { base: plan.resultado });
    const r = await firme(() => db.doc('bloqueo/base').acquire({ holder: titular, ttlMs: 60000 })); if (!r.acquired) throw new ErrorBase('La operación tardó demasiado y se canceló.', 'ocupado');
    try { await firme(() => db.doc('base/actual').set({ v: version, at, u: quien, n: plan.resultado.length })); movido = true }
    catch (e) { // la respuesta pudo perderse con el cambio ya hecho: se consulta antes de informar
      const s = await firme(() => db.doc('base/actual').get()); if (s.exists && s.data().v === version) movido = true; else throw e }
    let operacion = '', avisoAuditoria = false; try { operacion = await auditar('completada') } catch { avisoAuditoria = true }
    await limpiar(db, version, v0).catch(() => {});
    return { plan, copia, version, operacion, avisoAuditoria };
  } catch (e) {
    // Si no se sabe si el puntero cambió, no se borra nada.
    let seguro = false; if (!movido) try { const s = await db.doc('base/actual').get(); seguro = !(s.exists && s.data().v === version) } catch {}
    if (seguro) { for (const [c, id] of [['versiones', version], ['copias', copia]]) if (id) try { const s = await db.doc(`${c}/${id}`).get(); if (s.exists) await borrarConjunto(db, `${c}/${id}`, s.data().partes) } catch {} }
    if (e?.codigo !== 'cambio' && e?.codigo !== 'confirmacion') await auditar('fallida', { error: String(e?.message || e?.code || e).slice(0, 300) }).catch(() => {});
    throw e;
  } finally { await db.doc('bloqueo/base').acquire({ holder: titular, ttlMs: 1000 }).catch(() => {}) }
}
/* Deja la versión vigente y las últimas copias. La versión anterior ya está completa en su copia. */
async function limpiar(db, vigente, anterior) {
  if (anterior && anterior !== vigente) { const s = await db.doc('versiones/' + anterior).get(); if (s.exists) await borrarConjunto(db, 'versiones/' + anterior, s.data().partes) }
  const c = (await db.collection('copias').get()).docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => a.at < b.at ? 1 : -1);
  for (const x of c.slice(COPIAS)) await borrarConjunto(db, 'copias/' + x.id, x.partes);
}
async function registrar(db, doc) { await firme(() => db.doc('operaciones/' + uid('op')).set({ at: new Date().toISOString(), archivo: '', copia: '', cuenta: {}, afectados: 0, ...doc })) }
/* Lista con búsqueda por id. */
function conIndice(lista) { const m = new Map(lista.map(p => [p.i, p])); Object.defineProperty(lista, 'find2', { value: id => m.get(id), configurable: true }); return lista }

const api = { ErrorBase, COPIAS, ejecutar, leerVersion, leerCopia, registrar, conIndice, uid, partir };
if (typeof module === 'object' && module.exports) module.exports = api; else raiz.CRMAlmacen = api;
})(typeof window === 'undefined' ? globalThis : window);
