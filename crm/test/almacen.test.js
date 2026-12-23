const { test } = require('node:test'), assert = require('node:assert/strict'), N = require('../pagina/nucleo.js'), A = require('../pagina/almacen.js'), { crearDb } = require('./db-falsa.js');
const HOY = '2026-12-23', b = (i, o = {}) => ({ i, t: 'pet', n: 'Comercio ' + i, m: 'Escobar', z: '', c: '', a: 'Calle Ñ ' + i, p: '', w: '', ig: '', e: '', h: '', la: null, lo: null, d: null, f: [], pr: 'C', ...o });
const muchos = n => Array.from({ length: n }, (_, i) => b('n' + (10000 + i)));
/* Lo que ve la página: la versión vigente o, si no hay, la lista original. */
async function ver(db, ctl, original) { const v = ctl.datos('base/actual')?.v || ''; return v ? { v, ...(await A.leerVersion(db, v)) } : { v, lista: original, absorbidos: [] } }
async function op(db, ctl, original, tipo, hacer, extra = {}) {
  const x = await ver(db, ctl, original), actuales = A.conIndice([...x.lista]), crm = Object.fromEntries(ctl.claves('crm/').map(k => [k.slice(4), ctl.datos(k)])), est = i => crm[i] || actuales.find2(i)?.s0 || null;
  const plan = e => hacer(actuales, e), firma = extra.firma ?? N.firmaPlan(plan((i, propio) => crm[i] || (propio ? null : est(i)))); await extra.antes?.();
  return A.ejecutar(db, { tipo, usuario: 'u_1', archivo: extra.archivo, punteroVisto: x.v, actuales, absorbidos: [], crm, hoy: HOY, firma, plan, confirmacion: extra.conf, informe: extra.informe });
}
const borrar = ids => (act, e) => N.planEliminar(ids || act.map(p => p.i), act, e, HOY);
const ops = ctl => ctl.claves('operaciones/').map(ctl.datos);

test('eliminar guarda copia, conserva protegidos, no toca el seguimiento y audita', async () => {
  const B = muchos(3000), { db, ctl } = crearDb({ 'crm/n10000': { s: 'ganado', h: [] }, 'crm/n10001': { s: 'demo', n: 'nota', h: [{ at: 'x', from: 'nuevo', to: 'demo' }] } });
  const r = await op(db, ctl, B, 'eliminar_todo', borrar(), { conf: 'ELIMINAR' });
  const v = await ver(db, ctl, B); assert.deepEqual(v.lista.map(p => p.i), ['n10000']);
  const c = await A.leerCopia(db, r.copia); assert.deepEqual(c.base, B); assert.equal(c.estado.n10001.n, 'nota');
  assert.equal(ctl.datos('crm/n10001').n, 'nota'); const o = ops(ctl)[0]; assert.deepEqual([o.tipo, o.resultado, o.afectados, o.copia, o.u], ['eliminar_todo', 'completada', 2999, r.copia, 'u_1']);
});
test('eliminar todo exige ELIMINAR, controlado al ejecutar', async () => {
  const B = muchos(5), { db, ctl } = crearDb();
  for (const conf of [undefined, 'eliminar', 'SI']) await assert.rejects(op(db, ctl, B, 'eliminar_todo', borrar(), { conf }), /ELIMINAR/); assert.equal(ctl.datos('base/actual'), undefined);
});
test('restaurar devuelve la base exacta y no pierde el seguimiento posterior', async () => {
  const B = muchos(50), { db, ctl } = crearDb({ 'crm/n10003': { s: 'demo', n: 'antes' } });
  const r = await op(db, ctl, B, 'eliminar_seleccion', borrar(['n10003', 'n10004'])); assert.equal((await ver(db, ctl, B)).lista.length, 48);
  await db.doc('crm/n10005').set({ s: 'conversacion', n: 'posterior' }); const cp = await A.leerCopia(db, r.copia);
  await assert.rejects(op(db, ctl, B, 'restaurar', (a, e) => N.planRestaurar(cp, a, e, HOY)), /RESTAURAR/);
  await op(db, ctl, B, 'restaurar', (a, e) => N.planRestaurar(cp, a, e, HOY), { conf: 'RESTAURAR' });
  assert.deepEqual((await ver(db, ctl, B)).lista, B); assert.equal(ctl.datos('crm/n10003').n, 'antes'); assert.equal(ctl.datos('crm/n10005').n, 'posterior');
});
test('atomicidad: un fallo en CUALQUIER escritura deja la base intacta', async () => {
  const B = muchos(1500), base = { 'crm/n10000': { s: 'ganado' } }; let total = 0;
  { const { db, ctl } = crearDb(base); await op(db, ctl, B, 'eliminar_seleccion', borrar(['n10001'])); total = ctl.registro.filter(x => x[0] === 'set' || x[0] === 'update').length }
  assert.ok(total > 8);
  for (let f = 1; f <= total; f++) { const { db, ctl } = crearDb(base); let n = 0, clave = ''; ctl.fallar = (t, k) => { if (t !== 'set' && t !== 'update') return false; if (++n !== f) return false; clave = k; return true };
    let error = null; try { await op(db, ctl, B, 'eliminar_seleccion', borrar(['n10001'])) } catch (e) { error = e } ctl.fallar = null;
    const v = await ver(db, ctl, B);
    if (error) { assert.deepEqual(v.lista, B, 'falló en ' + clave); assert.equal(ctl.claves('versiones/').length + ctl.claves('copias/').length, 0); assert.equal(ops(ctl)[0].resultado, 'fallida') }
    else { assert.match(clave, /^operaciones/); assert.equal(v.lista.length, 1499) } }
});
test('datos guardados a medias o alterados se detectan antes de cambiar la base', async () => {
  const B = muchos(1500), { db, ctl } = crearDb(); const set = ctl.m.set.bind(ctl.m); ctl.m.set = (k, v) => set(k, /^versiones\/.*0001$/.test(k) ? v.replace('Comercio', 'Comercia') : v);
  await assert.rejects(op(db, ctl, B, 'eliminar_seleccion', borrar(['n10001'])), /integridad/); assert.equal(ctl.datos('base/actual'), undefined);
});
test('si la respuesta del cambio final se pierde pero el cambio se hizo, se informa como completada', async () => {
  const B = muchos(10), { db, ctl } = crearDb(); let n = 0; ctl.fallar = (t, k) => t === 'set' && k === 'base/actual' ? (n++ ? true : 'despues') : false;
  const r = await op(db, ctl, B, 'eliminar_seleccion', borrar(['n10001'])); assert.equal(ctl.datos('base/actual').v, r.version); assert.equal((await ver(db, ctl, B)).lista.length, 9);
});
test('un comercio que se vuelve protegido entre la vista previa y la confirmación no se borra', async () => {
  const B = muchos(10), { db, ctl } = crearDb(); await assert.rejects(op(db, ctl, B, 'eliminar_seleccion', borrar(['n10001', 'n10002']), { antes: () => db.doc('crm/n10001').set({ s: 'ganado' }) }), /cambió/); assert.equal(ctl.datos('base/actual'), undefined);
});
test('no se confirma sobre una base que otro cambió, ni dos operaciones a la vez', async () => {
  const B = muchos(10), { db, ctl } = crearDb(); await assert.rejects(op(db, ctl, B, 'eliminar_seleccion', borrar(['n10001']), { antes: () => op(db, ctl, B, 'eliminar_seleccion', borrar(['n10002'])) }), /en curso|cambió/); assert.equal((await ver(db, ctl, B)).lista.length, 9);
  const y = crearDb(); await y.db.doc('bloqueo/base').acquire({ holder: 'otro', ttlMs: 1001 }); await op(y.db, y.ctl, B, 'eliminar_seleccion', borrar(['n10001'])); assert.ok(y.ctl.datos('base/actual'));
  const x = crearDb(); await x.db.doc('bloqueo/base').acquire({ holder: 'otro', ttlMs: 60000 }); await assert.rejects(op(x.db, x.ctl, B, 'eliminar_seleccion', borrar(['n10001'])), /en curso/);
});
test('sin permiso de administrador el almacenamiento rechaza la operación', async () => {
  const B = muchos(10), { db, ctl } = crearDb(); ctl.admin = false; await assert.rejects(op(db, ctl, B, 'eliminar_seleccion', borrar(['n10001']))); assert.equal(ctl.claves('').length, 0);
});
test('se guardan solo las últimas copias', async () => {
  const B = muchos(60), { db, ctl } = crearDb(); for (let i = 0; i < A.COPIAS + 3; i++) await op(db, ctl, B, 'eliminar_seleccion', borrar(['n' + (10000 + i)]));
  assert.equal(ctl.claves('copias/').filter(k => k.split('/').length === 2).length, A.COPIAS); assert.equal(ctl.claves('versiones/').filter(k => k.split('/').length === 2).length, 1); assert.equal(ops(ctl).length, A.COPIAS + 3);
});
