const { test } = require('node:test'), assert = require('node:assert/strict'), N = require('../pagina/nucleo.js');
const p = (i, o = {}) => ({ i, t: 'pet', n: '', m: 'Escobar', z: '', c: 'Resto AMBA', a: '', p: '', w: '', ig: '', e: '', h: '', la: null, lo: null, d: null, f: [], pr: 'C', ...o });
const rel = (a, b) => N.comparar(N.rasgos(p('a', a)), N.rasgos(p('b', b))).rel;
const H = ['Nombre comercial', 'Municipio', 'Domicilio', 'Teléfono', 'Correo electrónico'];
let k = 0;
const plan = (filas, actuales, modo, o = {}) => { const enc = o.enc || H, crm = o.crm || {}; return N.planImportar({ filas: [enc, ...filas], encabezado: 0, mapa: N.sugerirMapeo(enc), modo, dudosos: o.dudosos || 'omitir', actuales, estado: i => crm[i] || actuales.find(x => x.i === i)?.s0 || null, hoy: '2026-12-23', nuevoId: () => 'm-test-' + k++ }) };

test('duplicados: mismo local escrito distinto', () => {
  assert.equal(rel({ n: 'Pet Shop Huellitas', a: 'Av. San Martín 1234', p: '+54 9 11 4462-4686' }, { n: 'HUELLITAS', a: 'avenida san martin 1234, local 2', p: '4462 4686' }), 'duplicado');
  assert.equal(rel({ n: 'Mundo Animal', a: '9 de Julio 850' }, { n: 'Veterinaria Mundo Animal', a: '9 de julio nº 850' }), 'duplicado');
  assert.equal(rel({ n: 'Huellitas', e: 'a@b.com' }, { n: 'Huellitas', a: 'Mitre 10', e: 'A@B.com' }), 'duplicado');
});
test('sucursales: mismo nombre, teléfono, correo o CUIT en otro domicilio NO es duplicado', () => {
  const c = { n: 'Puppis', p: '0810-555-1234', e: 'info@puppis.com', cu: '30-71234567-1' };
  assert.equal(rel({ ...c, a: 'Tapia de Cruz 500' }, { ...c, a: 'Tapia de Cruz 900' }), 'sucursal');
  assert.equal(rel({ ...c, a: 'Mitre 100' }, { ...c, a: 'Mitre 100', m: 'Pilar', p: '', e: '', cu: '' }), 'sucursal');
  assert.equal(rel({ ...c, m: 'Tigre' }, { ...c }), 'sucursal');
});
test('casos sin evidencia suficiente quedan dudosos o distintos', () => {
  assert.equal(rel({ n: 'Huellitas' }, { n: 'Huellitas', a: 'Mitre 10' }), 'dudoso');
  assert.equal(rel({ n: 'Huellitas', a: 'Mitre 10' }, { n: 'El Bosque', a: 'Mitre 10' }), 'dudoso');
  assert.equal(rel({ n: 'Veterinaria' }, { n: 'Veterinaria', a: 'Paz 8' }), 'distinto'); assert.equal(rel({ n: 'Veterinaria' }, { n: 'Veterinaria' }), 'dudoso'); assert.equal(rel({ n: 'Veterinaria', a: 'Paz 8' }, { n: 'Veterinaria', a: 'Paz 8' }), 'duplicado');
});
test('agregar no modifica existentes; actualizar cambia solo lo que trae el archivo', () => {
  const act = [p('n10001', { n: 'Huellitas', a: 'Mitre 10', p: '1144445555', e: 'x@y.com', f: ['cadena'] })];
  const F = [['Huellitas', 'Escobar', 'Mitre 10', '11 6666-7777', ''], ['Nuevo Can', 'Escobar', 'Belgrano 55', '', '']];
  const a = plan(F, act, 'agregar'); assert.deepEqual([a.cuenta.agregar, a.cuenta.actualizar, a.cuenta.omitir, a.cuenta.existentes], [1, 0, 1, 1]); assert.equal(a.resultado[0], act[0]);
  const u = plan(F, act, 'actualizar'); assert.deepEqual([u.cuenta.agregar, u.cuenta.actualizar, u.cuenta.eliminar], [1, 1, 0]);
  assert.equal(u.resultado[0].p, '11 6666-7777'); assert.equal(u.resultado[0].e, 'x@y.com'); assert.equal(u.resultado.length, 2);
});
test('la gestión comercial del archivo no pisa a un comercio existente y sí se carga en uno nuevo', () => {
  const enc = ['Nombre', 'Partido', 'Direccion', 'Etapa', 'Notas'], act = [p('n10001', { n: 'Huellitas', a: 'Mitre 10' })];
  const r = plan([['Huellitas', 'Escobar', 'Mitre 10', 'Descartado', 'pisar'], ['Otro Can', 'Escobar', 'Paz 9', 'Interesado', 'hola']], act, 'actualizar', { enc });
  assert.equal(r.resultado[0].s0, undefined); assert.equal(r.resultado[1].s0.s, 'conversacion'); assert.equal(r.resultado[1].s0.n, 'hola');
});
test('reemplazar: elimina lo que no está, conserva protegidos y dudosos', () => {
  const act = [p('n10001', { n: 'Huellitas', a: 'Mitre 10' }), p('n10002', { n: 'Borrable' }), p('n10003', { n: 'Adherido' }), p('n10004', { n: 'Cliente', f: ['cliente CanCat'] }), p('n10005', { n: 'Ex', f: ['ex cliente CanCat'] }), p('n10006', { n: 'Acuerdo' }), p('n10007', { n: 'Vencido' }), p('n10008', { n: 'Pedidos' }), p('n10009', { n: 'Dudoso' })];
  const crm = { n10003: { s: 'ganado' }, n10006: { ag: true, agu: '2027-01-01' }, n10007: { ag: true, agu: '2026-01-01' }, n10008: { op: true } };
  const r = plan([['Huellitas', 'Escobar', 'Mitre 10', '', ''], ['Dudoso', 'Escobar', '', '', '']], act, 'reemplazar', { crm });
  assert.deepEqual(r.eliminar, ['n10002', 'n10005', 'n10007']); assert.deepEqual(r.conservar.map(x => x.i), ['n10003', 'n10004', 'n10006', 'n10008', 'n10009']); assert.equal(r.cuenta.despues, 6);
});
test('una fila con error nunca hace que se borre su comercio', () => {
  const enc = ['ID CRM', ...H], r = plan([['n10001', 'Huellitas', '', 'Mitre 10', '', ''], ['', 'Otro', 'Escobar', 'Paz 1', '', '']], [p('n10001', { n: 'Huellitas', a: 'Mitre 10' })], 'reemplazar', { enc });
  assert.equal(r.cuenta.invalidos, 1); assert.deepEqual(r.eliminar, []); assert.match(r.conservar[0].por[0], /errores/);
});
test('repetidos dentro del archivo, obligatorios y datos inválidos', () => {
  const r = plan([['Can', 'Escobar', 'Paz 1', '1155556666', 'mal'], ['CAN', 'Escobar', 'Paz 1', '', ''], ['', 'Escobar', 'Paz 2', '', ''], ['X1', '', '', '', ''], ['Can', 'Escobar', 'Paz 800', '1155556666', '']], [], 'agregar');
  assert.deepEqual([r.cuenta.agregar, r.cuenta.duplicados, r.cuenta.invalidos, r.cuenta.sucursales], [2, 1, 2, 1]);
  assert.ok(r.incidencias.some(x => x.campo === 'Correo electrónico' && x.nivel === 'aviso'));
});
test('etiquetas: se suman, nunca se quita la de cliente', () => {
  const r = plan([['Can', 'Escobar', 'Paz 1', 'vip']], [p('n10001', { n: 'Can', a: 'Paz 1', f: ['cliente CanCat'] })], 'actualizar', { enc: ['Nombre', 'Municipio', 'Domicilio', 'Etiquetas'] });
  assert.deepEqual(r.resultado[0].f, ['cliente CanCat', 'vip']);
});
test('CSV: separadores, comillas, saltos, Windows-1252 y fórmulas', () => {
  assert.deepEqual(N.leerCSV('a;b\r\n"x;1";"di ""hola""\ny"\r\n'), [['a', 'b'], ['x;1', 'di "hola"\ny']]);
  assert.equal(N.decodificar(new Uint8Array([0x4a, 0xf3])), 'Jó');
  assert.throws(() => N.leerCSV('a,b\n"x'), /comillas/);
  const t = N.escribirCSV([['=1+1', '+54 11 5555', '-x', '@a']]); assert.match(t, /'=1\+1,\+54 11 5555,'-x,'@a/); assert.deepEqual(N.leerCSV(t)[0], ['=1+1', '+54 11 5555', '-x', '@a']);
});
test('XLSX: ida y vuelta, y archivos que no lo son', () => {
  const f = [['Nombre', 'N'], ['Ñandú & <Co> "x"', 12.5], ['', 'b']], h = N.leerXLSX(N.escribirXLSX([{ nombre: 'Uno', filas: f }, { nombre: 'Dos', filas: [['z']] }]));
  assert.equal(h.length, 2); assert.deepEqual(h[0].filas, [['Nombre', 'N'], ['Ñandú & <Co> "x"', '12.5'], ['', 'b']]);
  assert.throws(() => N.leerArchivo('a.xlsx', new TextEncoder().encode('hola')), /no corresponde/); assert.throws(() => N.leerArchivo('a.pdf', new Uint8Array([1])), /CSV o XLSX/);
});
test('plantilla: se reconocen todas las columnas y la fila de ejemplo no se carga', () => {
  const f = N.filasPlantilla().map(r => r.map(String)), m = N.sugerirMapeo(f[0]); assert.ok(m.every(Boolean)); assert.equal(N.errorMapeo(m), '');
  assert.equal(plan([f[1]], [], 'agregar', { enc: f[0] }).cuenta.invalidos, 1);
});
test('exportar y volver a importar en Reemplazar no cambia nada', () => {
  const act = [p('n10001', { n: 'Can', a: 'Paz 1', la: -34.3, lo: -58.7, d: 5.9, pr: 'A' }), p('n10002', { n: '' }), p('g-0xab1', { n: 'Can', a: 'Paz 900' })], crm = { n10001: { s: 'demo', n: 'nota' } };
  const f = N.filasExportar(act, i => crm[i]).map(r => r.map(String)), r = plan(f.slice(1), act, 'reemplazar', { enc: f[0], crm });
  assert.equal(r.vacio, true); assert.deepEqual(r.resultado, act);
});
test('estado comercial: se importa, se exporta y el de la ficha manda sobre el de la lista', () => {
  const act = [p('n10001', { n: 'Can', a: 'Paz 1', ec: 'compra' }), p('n10002', { n: 'Gato', a: 'Paz 2' })], enc = ['ID CRM', 'Nombre comercial', 'Municipio', 'Estado comercial'];
  const r = plan([['n10001', 'Can', 'Escobar', 'inactivo'], ['n10002', 'Gato', 'Escobar', 'cualquiera']], act, 'actualizar', { enc });
  assert.deepEqual(r.resultado.map(x => x.ec), ['inactivo', undefined]); assert.deepEqual(r.items[0].cambios, [{ campo: 'Estado comercial', antes: 'Compra', despues: 'Inactivo' }]); assert.ok(r.incidencias.some(x => /Estado desconocido/.test(x.msg)));
  assert.equal(N.estadoCom(act[0], { ec: 'inactivo' }), 'inactivo'); const f = N.filasExportar(act, i => i === 'n10002' ? { ec: 'sincompra' } : null), c = f[0].indexOf('Estado comercial'); assert.deepEqual([f[1][c], f[2][c]], ['Compra', 'Activo sin compras']);
  assert.deepEqual(N.proteccion(act[0], null, '2026-12-23'), ['compra a CanCat']); assert.deepEqual(N.proteccion(act[0], { ec: 'inactivo' }, '2026-12-23'), []);
});
