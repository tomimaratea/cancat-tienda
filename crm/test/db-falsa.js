/* Almacenamiento en memoria con las mismas reglas que usa la página: rutas, 256 KB por documento, reservas, permisos y
   fallos a pedido. Sirve en Node y en el navegador de pruebas. */
(function (raiz) {
function crearDb(ini = {}) {
  const m = new Map(Object.entries(ini).map(([k, v]) => [k, JSON.stringify(v)])), oyentes = new Set(), reservas = new Map(), registro = [];
  const ctl = { m, registro, fallar: null, admin: true, datos: k => m.has(k) ? JSON.parse(m.get(k)) : undefined, claves: p => [...m.keys()].filter(k => k.startsWith(p)) };
  const err = code => Object.assign(new Error(code), { code }), ADMIN = /^(base|versiones|copias|operaciones|bloqueo|ventas)\//;
  // Devuelve las claves en orden inverso, para no depender del orden en que se guardaron.
  const inv = v => Array.isArray(v) ? v.map(inv) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, inv(x)])) : v;
  const seg = (p, par) => { const s = p.split('/'); if (s.length % 2 !== par || s.some(x => !/^[\w\-.~:@+]+$/.test(x))) throw new TypeError('ruta inválida: ' + p); return s };
  const foto = k => ({ id: k.split('/').pop(), exists: m.has(k), data: () => m.has(k) ? inv(JSON.parse(m.get(k))) : undefined, metadata: { fromCache: false, hasPendingWrites: false } });
  const avisar = () => { for (const f of oyentes) setTimeout(f, 0) };
  const op = async (tipo, k, fn) => { await null; registro.push([tipo, k]); if (tipo !== 'get' && ADMIN.test(k) && !ctl.admin) throw err('invalid_argument'); const e = ctl.fallar?.(tipo, k); if (e === 'despues') { fn(); throw err('unavailable') } if (e) throw err(e === true ? 'resource_exhausted' : e); return fn() };
  const poner = (k, v) => { const s = JSON.stringify(v); if (new TextEncoder().encode(s).length > 256 * 1024) throw err('invalid_argument'); m.set(k, s); avisar() };
  const doc = k => { seg(k, 0); return { id: k.split('/').pop(), path: k, get: () => op('get', k, () => foto(k)), set: v => op('set', k, () => poner(k, v)), update: v => op('update', k, () => { if (!m.has(k)) throw err('invalid_argument'); poner(k, { ...JSON.parse(m.get(k)), ...v }) }), delete: () => op('delete', k, () => { m.delete(k); avisar() }),
    acquire: ({ holder, ttlMs }) => op('acquire', k, () => { const r = reservas.get(k); if (r && r.h !== holder && r.t > Date.now()) return { acquired: false, expiresAt: new Date(r.t).toISOString() }; reservas.set(k, { h: holder, t: Date.now() + (ttlMs <= 1000 ? 0 : ttlMs) }); return { acquired: true } }),
    onSnapshot: fn => { let u; const f = () => { const s = foto(k), j = m.get(k) ?? ''; if (j !== u) { u = j; fn(s) } }; oyentes.add(f); setTimeout(f, 5); return () => oyentes.delete(f) } } };
  const consulta = (c, w = []) => { seg(c, 1); const docs = () => [...m.keys()].filter(k => k.startsWith(c + '/') && k.split('/').length === c.split('/').length + 1).sort().map(foto).filter(d => w.every(([f, o, v]) => o === 'in' ? v.includes(d.data()[f]) : d.data()[f] === v)), q = () => { const d = docs(); return { docs: d, size: d.length, empty: !d.length, metadata: { fromCache: false } } };
    return { where: (f, o, v) => consulta(c, [...w, [f, o, v]]), get: () => op('get', c, q), onSnapshot: fn => { let u = null; const f = () => { const s = q(), j = s.docs.map(d => d.id + m.get(c + '/' + d.id)).join(); if (j !== u) { u = j; fn(s) } }; oyentes.add(f); setTimeout(f, 5); return () => oyentes.delete(f) } } };
  return { db: { doc, collection: consulta }, ctl };
}
if (typeof module === 'object' && module.exports) module.exports = { crearDb }; else raiz.crearDb = crearDb;
})(typeof window === 'undefined' ? globalThis : window);
