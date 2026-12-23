/* Reglas del CRM sin pantalla ni almacenamiento: leer archivos, comparar comercios, decidir qué hace
   cada importación y qué está protegido. Lo usan la página (window.CRMNucleo) y las pruebas (Node). */
(function (raiz) {
'use strict';
const fflate = typeof require === 'function' ? require('./fflate.js') : raiz.fflate;

const ETAPAS = { nuevo: 'Por contactar', intento: 'Contactado sin respuesta', conversacion: 'Interesado', demo: 'Demo agendada', propuesta: 'Demo hecha, decidiendo', alta: 'Alta en curso', ganado: 'Adherido', perdido: 'No interesado', descartado: 'Descartado', pausa: 'Recontactar más adelante' };
const TIPOS = { pet: 'Pet shop', vet: 'Veterinaria', agro: 'Forrajería', grooming: 'Peluquería canina' };
/* Estado comercial: qué relación de compra tiene hoy el local con CanCat. No es la etapa del embudo. */
const ESTADOS = { compra: 'Compra', sincompra: 'Activo sin compras', inactivo: 'Inactivo', nunca: 'Nunca compró' };
const estadoCom = (p, est) => { const k = est?.ec || p.ec || ''; return ESTADOS[k] ? k : '' };
const ETIQUETA_CLIENTE = 'cliente cancat';

/* Campos. de:'base' = datos del comercio, los puede actualizar una importación.
   de:'gestion' = trabajo comercial: solo se carga en comercios nuevos, nunca pisa uno existente. */
const CAMPOS = [
  { k: 'i', l: 'ID CRM', de: 'base', alias: ['id'] },
  { k: 'n', l: 'Nombre comercial', de: 'base', req: true, alias: ['nombre', 'comercio', 'nombre de fantasia', 'razon social', 'cliente', 'local'], ej: 'Mascotas del Sol (ejemplo)' },
  { k: 't', l: 'Tipo', de: 'base', alias: ['rubro', 'categoria', 'tipo de comercio'], ej: 'Pet shop' },
  { k: 'm', l: 'Municipio', de: 'base', req: true, alias: ['partido', 'comuna', 'ciudad'], ej: 'Escobar' },
  { k: 'z', l: 'Localidad', de: 'base', alias: ['zona', 'barrio'], ej: 'Ingeniero Maschwitz' },
  { k: 'a', l: 'Domicilio', de: 'base', alias: ['direccion', 'calle', 'calle y numero'], ej: 'Av. Ejemplo 1234' },
  { k: 'p', l: 'Teléfono', de: 'base', alias: ['tel', 'telefono 1', 'celular', 'whatsapp'], ej: '11 5555-0000' },
  { k: 'e', l: 'Correo electrónico', de: 'base', alias: ['correo', 'email', 'e mail', 'mail'], ej: 'hola@ejemplo.invalid' },
  { k: 'w', l: 'Sitio web', de: 'base', alias: ['web', 'pagina web', 'url'] },
  { k: 'ig', l: 'Instagram', de: 'base', alias: [] },
  { k: 'h', l: 'Horario', de: 'base', alias: ['horarios'], ej: 'Lun a sáb 9 a 20' },
  { k: 'cu', l: 'CUIT', de: 'base', alias: ['nro cuit'] },
  { k: 'co', l: 'Código de cliente', de: 'base', alias: ['codigo', 'codigo cliente', 'cod cliente', 'cod', 'nro cliente'] },
  { k: 'ec', l: 'Estado comercial', de: 'base', alias: ['estado', 'estado del cliente'], ej: 'Compra' },
  { k: 'la', l: 'Latitud', de: 'base', alias: ['lat'] },
  { k: 'lo', l: 'Longitud', de: 'base', alias: ['lng', 'lon', 'long'] },
  { k: 'f', l: 'Etiquetas', de: 'base', alias: ['etiqueta', 'tags'], ej: 'referido; esquina' },
  { k: 'g_s', l: 'Etapa', de: 'gestion', alias: [], ej: 'Por contactar' },
  { k: 'g_i', l: 'Intentos de contacto', de: 'gestion', alias: ['intentos'] },
  { k: 'g_w', l: 'Cómo entrega', de: 'gestion', alias: [] },
  { k: 'g_wy', l: 'Qué lo convenció', de: 'gestion', alias: [] },
  { k: 'g_l', l: 'Motivo', de: 'gestion', alias: ['motivo de rechazo'] },
  { k: 'g_c', l: 'Canal', de: 'gestion', alias: [] },
  { k: 'g_p', l: 'Persona de contacto', de: 'gestion', alias: ['contacto', 'responsable'] },
  { k: 'g_t', l: 'Teléfono de contacto', de: 'gestion', alias: [] },
  { k: 'g_d', l: 'Fecha del próximo paso', de: 'gestion', alias: ['fecha'] },
  { k: 'g_na', l: 'Próximo paso', de: 'gestion', alias: [] },
  { k: 'g_n', l: 'Notas', de: 'gestion', alias: ['observaciones', 'comentarios'] },
  { k: 'g_r', l: 'Calificación interna (1 a 5)', de: 'gestion', alias: ['calificacion', 'calificacion interna'] },
  { k: 'g_ag', l: 'Acuerdo comercial vigente', de: 'gestion', alias: ['acuerdo', 'acuerdo comercial'] },
  { k: 'g_agu', l: 'Acuerdo vigente hasta', de: 'gestion', alias: [] },
  { k: 'g_op', l: 'Pedidos u operaciones en curso', de: 'gestion', alias: ['pedidos'] },
];
const CAMPO = Object.fromEntries(CAMPOS.map(c => [c.k, c]));
const LIMITES = { bytes: 10 * 1024 * 1024, filas: 20000, columnas: 80, celda: 2000, descomprimido: 120 * 1024 * 1024 };

/* ---------- texto ---------- */
const norm = s => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/&/g, ' y ').replace(/['’`´]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const claveMuni = s => { const k = norm(s); return /^(caba|capital federal|capital|ciudad (autonoma )?de buenos aires|ciudad autonoma buenos aires)$/.test(k) ? 'caba' : k };
function huella(txt) { // cyrb53: detecta datos dañados o incompletos, no es una firma
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < txt.length; i++) { const c = txt.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677) }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909); b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}
/* JSON con claves ordenadas: el almacenamiento puede devolverlas en otro orden. */
const canon = v => Array.isArray(v) ? '[' + v.map(canon).join(',') + ']' : v && typeof v === 'object' ? '{' + Object.keys(v).filter(k => v[k] !== undefined).sort().map(k => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}' : JSON.stringify(v ?? null);

/* ---------- distancia y prioridad (mismo criterio que "Agregar comercio") ---------- */
function km(la1, lo1, la2, lo2) { const r = Math.PI / 180, h = Math.sin((la1 - la2) * r / 2) ** 2 + Math.cos(la1 * r) * Math.cos(la2 * r) * Math.sin((lo1 - lo2) * r / 2) ** 2; return 2 * 6371 * Math.asin(Math.sqrt(h)) }
function ubicar(p) { if (p.la == null || p.lo == null) { p.d = null; p.pr = 'C'; return p } p.d = Math.round(10 * km(p.la, p.lo, -34.3395, -58.743)) / 10; p.pr = p.d <= 15 ? 'A' : p.d <= 35 ? 'B' : 'C'; return p }

/* ---------- comparación de comercios ----------
   Compartir nombre, teléfono, correo o CUIT no alcanza para decir que son el mismo local: las sucursales
   de una cadena también los comparten. Decide el domicilio (o la ubicación). Sin domicilio para comparar,
   queda como dudoso salvo que coincidan el nombre y además otro dato. */
const GENERICAS = new Set('pet pets shop petshop veterinaria veterinario veterinarias vet clinica consultorio hospital centro forrajeria forrajes forraje alimentos balanceados peluqueria canina felina mascota mascotas tienda casa local sucursal acuario de del la el los las y e para sa srl sas'.split(' '));
const VIALES = new Set('av avda avenida calle bv blvd boulevard bulevar pje pasaje diag diagonal ruta gral general dr doctor pte presidente tte teniente cnel coronel int intendente alte almirante de del la el los las y'.split(' '));
function claveTel(...vs) { const o = new Set(); for (const v of vs) for (const x of String(v ?? '').split(/[/;,|]| y | o /)) { const d = x.replace(/\D/g, ''); if (d.length >= 8) o.add(d.slice(-8)) } return [...o] }
const claveIg = s => String(s ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^(www\.)?instagram\.com\//, '').replace(/^@/, '').split(/[/?#]/)[0];
function rasgos(p, est) {
  const nt = norm(p.n).split(' ').filter(t => t && !GENERICAS.has(t));
  const pal = norm(String(p.a ?? '').split(/,|\bentre\b|\besq/i)[0]).replace(/\b(nro|no|n) (?=\d)/g, '').split(' ').filter(Boolean);
  // La altura es el último número que no abre el texto: "9 de Julio 850" -> 850, "Ruta 25 1300" -> 1300.
  let at = -1; for (let i = 1; i < pal.length; i++) if (/^\d+$/.test(pal[i]) && !/^(ruta|rp|rn|km|local|piso|depto|dto)$/.test(pal[i - 1]) && pal[i + 1] !== 'de') { at = i; break }
  const calle = (at > 0 ? pal.slice(0, at) : pal).filter(w => (!VIALES.has(w) && w.length > 1) || /^\d$/.test(w));
  return { nt, nf: norm(p.n), nc: nt.join(' '), calle, num: at > 0 ? pal[at] : '', mu: claveMuni(p.m), tel: claveTel(p.p, est?.t), e: String(p.e ?? '').trim().toLowerCase(), cu: String(p.cu ?? '').replace(/\D/g, ''), co: norm(p.co), ig: claveIg(p.ig), la: p.la ?? null, lo: p.lo ?? null };
}
function parecido(a, b) {
  if (Math.abs(a.length - b.length) > 3) return 0;
  let pr = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) { const c = [i]; for (let j = 1; j <= b.length; j++) c[j] = Math.min(pr[j] + 1, c[j - 1] + 1, pr[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); pr = c }
  return 1 - pr[b.length] / Math.max(a.length, b.length, 1);
}
function relNombre(a, b) {
  if (!a.nc || !b.nc) return a.nf && a.nf === b.nf ? 'generico' : 'desconocido'; // "Veterinaria" a secas no identifica a nadie
  if (a.nc === b.nc) return 'igual';
  const [s, l] = a.nt.length <= b.nt.length ? [a.nt, b.nt] : [b.nt, a.nt], c = s.filter(t => l.includes(t)).length;
  if (c === s.length && s.join('').length >= 4) return 'parecido';
  return c / new Set([...s, ...l]).size >= .6 || parecido(a.nc, b.nc) >= .85 ? 'parecido' : 'distinto';
}
function relLugar(a, b, senal) {
  const dist = a.la != null && b.la != null ? km(a.la, a.lo, b.la, b.lo) : null, cerca = dist !== null && dist <= .06, otroMuni = !!a.mu && !!b.mu && a.mu !== b.mu;
  if (a.calle.length && b.calle.length) {
    const [s, l] = a.calle.length <= b.calle.length ? [a.calle, b.calle] : [b.calle, a.calle], misma = s.every(t => l.includes(t));
    if (a.num && b.num) return misma && a.num === b.num ? (otroMuni ? (senal || cerca ? 'desconocido' : 'otro') : 'mismo') : 'otro';
    if (!misma) return cerca ? 'cerca' : 'otro';
  }
  if (cerca) return 'cerca';
  return otroMuni || (dist !== null && dist > .3) ? 'otro' : 'desconocido';
}
function comparar(a, b) {
  const s = [];
  if (a.tel.some(t => b.tel.includes(t))) s.push('teléfono');
  if (a.e && a.e === b.e) s.push('correo');
  if (a.cu && a.cu === b.cu) s.push('CUIT');
  if (a.co && a.co === b.co) s.push('código de cliente');
  if (a.ig && a.ig === b.ig) s.push('Instagram');
  const no = relNombre(a, b), lu = relLugar(a, b, s.length > 0), hit = no === 'igual' || no === 'parecido';
  const que = [no === 'igual' ? 'nombre' : no === 'parecido' ? 'nombre parecido' : '', ...s].filter(Boolean).join(', ');
  const pts = (lu === 'mismo' ? 8 : lu === 'cerca' ? 4 : 0) + (no === 'igual' ? 3 : no === 'parecido' ? 2 : 0) + s.length, r = (rel, por) => ({ rel, por, pts });
  if (no === 'generico' && (lu === 'mismo' || lu === 'cerca')) return r('duplicado', 'mismo nombre y domicilio');
  if (lu === 'mismo') return hit || s.length ? r('duplicado', 'mismo domicilio y ' + que) : r('dudoso', 'mismo domicilio con otro nombre');
  if (lu === 'otro') return hit || s.length ? r('sucursal', `comparte ${que}, en otro domicilio`) : r('distinto', '');
  if (lu === 'cerca' && no === 'igual') return r('duplicado', 'misma ubicación y ' + que);
  if (hit && s.length) return r('duplicado', 'coinciden ' + que);
  if (s.length) return r('dudoso', `comparte ${que}, sin domicilio para confirmar`);
  if (no === 'igual' && a.mu && a.mu === b.mu) return r('dudoso', 'mismo nombre y municipio, sin domicilio para confirmar');
  if (no === 'generico' && lu === 'desconocido' && a.mu === b.mu && a.calle.join() === b.calle.join()) return r('dudoso', 'mismo nombre genérico en la misma zona, sin domicilio completo');
  if (lu === 'cerca' && hit) return r('dudoso', 'nombre parecido en la misma ubicación');
  return r('distinto', '');
}
class Indice {
  constructor() { this.m = new Map(); this.x = [] }
  static claves(f) {
    const k = f.tel.map(t => 't:' + t);
    if (f.e) k.push('e:' + f.e); if (f.cu) k.push('c:' + f.cu); if (f.co) k.push('k:' + f.co); if (f.ig) k.push('i:' + f.ig); if (f.nc) k.push('n:' + f.nc); else if (f.nf) k.push(`N:${f.nf} ${f.mu}`);
    if (f.num) for (const s of f.calle) k.push(`d:${s} ${f.num}`);
    if (f.la != null) for (const t of f.nt) k.push(`g:${t} ${f.la.toFixed(2)} ${f.lo.toFixed(2)}`);
    return k;
  }
  add(v, f) { const n = this.x.push({ v, f }) - 1; for (const k of Indice.claves(f)) { let s = this.m.get(k); if (!s) this.m.set(k, s = new Set()); s.add(n) } }
  buscar(f) {
    const ids = new Set(); for (const k of Indice.claves(f)) for (const n of this.m.get(k) || []) ids.add(n);
    const o = { duplicado: 0, dudoso: 1, sucursal: 2 };
    return [...ids].map(n => ({ v: this.x[n].v, ...comparar(f, this.x[n].f) })).filter(c => c.rel !== 'distinto').sort((a, b) => o[a.rel] - o[b.rel] || b.pts - a.pts);
  }
}

/* ---------- protección ---------- */
function proteccion(p, est, hoy) {
  const s = est || {}, r = [];
  if (s.s === 'ganado') r.push('adherido a la red');
  if (s.s === 'alta') r.push('alta en curso');
  if ((p.f || []).some(t => norm(t) === ETIQUETA_CLIENTE)) r.push('cliente activo de CanCat');
  else if (estadoCom(p, s) === 'compra') r.push('compra a CanCat');
  if (s.ag && (!s.agu || s.agu >= hoy)) r.push('acuerdo comercial vigente');
  if (s.op) r.push('pedidos u operaciones en curso');
  return r;
}

/* ---------- CSV ---------- */
function decodificar(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { return new TextDecoder('windows-1252').decode(bytes) } // Excel en español suele guardar así
}
function leerCSV(txt) {
  txt = txt.replace(/^\uFEFF/, ''); let sep = null; const m = txt.match(/^sep=(.)\r?\n/i); if (m) { sep = m[1]; txt = txt.slice(m[0].length) }
  if (!sep) { let q = false; const c = { ',': 0, ';': 0, '\t': 0 }; for (const ch of txt) { if (ch === '"') q = !q; else if (!q && ch === '\n') { if (c[','] + c[';'] + c['\t']) break } else if (!q && ch in c) c[ch]++ } sep = Object.keys(c).sort((a, b) => c[b] - c[a])[0] }
  const filas = []; let f = [], v = '', q = false;
  for (let i = 0; i < txt.length; i++) { const ch = txt[i];
    if (q) { if (ch === '"') { if (txt[i + 1] === '"') { v += '"'; i++ } else q = false } else v += ch }
    else if (ch === '"' && v === '') q = true;
    else if (ch === sep) { f.push(v); v = '' }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && txt[i + 1] === '\n') i++; f.push(v); filas.push(f); f = []; v = ''; if (filas.length > LIMITES.filas + 50) throw new Error(`El archivo supera las ${LIMITES.filas.toLocaleString('es-AR')} filas.`) }
    else v += ch }
  if (q) throw new Error('El CSV tiene comillas sin cerrar: puede estar cortado.');
  if (v !== '' || f.length) { f.push(v); filas.push(f) }
  return filas.map(r => r.map(x => /^'[=+\-@]/.test(x) ? x.slice(1) : x));
}
/* Un texto que empieza con = + - @ se ejecuta como fórmula al abrir el CSV en Excel: se antepone un apóstrofo. */
const celdaCSV = v => { let s = String(v ?? ''); if (/^[=@\t\r]/.test(s) || (/^[+-]/.test(s) && !/^[+-][\d\s().-]*$/.test(s))) s = "'" + s; return /[",;\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s };
const escribirCSV = filas => '\uFEFF' + filas.map(f => f.map(celdaCSV).join(',')).join('\r\n') + '\r\n';

/* ---------- XLSX ---------- */
const xmlTxt = s => s.replace(/<[^>]*>/g, '').replace(/&(?:#x([0-9a-f]+)|#(\d+)|(lt|gt|amp|quot|apos));/gi, (_, h, d, n) => n ? { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }[n.toLowerCase()] : String.fromCodePoint(Math.min(0x10ffff, h ? parseInt(h, 16) : +d))).replace(/_x([0-9A-F]{4})_/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
const attr = (t, k) => { const m = t.match(new RegExp(`(?:^|[\\s:])${k}="([^"]*)"`)); return m ? xmlTxt(m[1]) : null };
const textos = x => [...x.replace(/<(?:\w+:)?rPh\b[\s\S]*?<\/(?:\w+:)?rPh>/g, '').matchAll(/<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/g)].map(m => xmlTxt(m[1])).join('');
function leerXLSX(bytes) {
  let total = 0, zip;
  try { zip = fflate.unzipSync(bytes, { filter: f => { if (!/^(\[Content_Types\]|_rels|xl)/i.test(f.name) || !/\.(xml|rels)$/i.test(f.name) || /\/(drawings|charts|theme)\//.test(f.name)) return false; total += f.originalSize; if (total > LIMITES.descomprimido) throw new Error('GRANDE'); return true } }) }
  catch (e) { throw new Error(e.message === 'GRANDE' ? 'El XLSX es demasiado grande al descomprimirlo.' : 'No se pudo abrir el XLSX: puede estar dañado o protegido con contraseña.') }
  const txt = n => zip[n] ? new TextDecoder().decode(zip[n]) : '';
  const wb = txt('xl/workbook.xml'); if (!wb) throw new Error('El archivo no es un XLSX válido.');
  const rels = Object.fromEntries([...txt('xl/_rels/workbook.xml.rels').matchAll(/<(?:\w+:)?Relationship\b[^>]*>/g)].map(m => [attr(m[0], 'Id'), attr(m[0], 'Target')]));
  const ss = [...txt('xl/sharedStrings.xml').matchAll(/<(?:\w+:)?si(?:\s[^>]*)?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?si>)/g)].map(m => textos(m[1] || ''));
  const st = txt('xl/styles.xml'), fm = {}; for (const m of st.matchAll(/<(?:\w+:)?numFmt\b[^>]*>/g)) fm[attr(m[0], 'numFmtId')] = attr(m[0], 'formatCode') || '';
  const xfs = [...(st.match(/<(?:\w+:)?cellXfs[\s\S]*?<\/(?:\w+:)?cellXfs>/)?.[0] || '').matchAll(/<(?:\w+:)?xf\b[^>]*>/g)].map(m => attr(m[0], 'numFmtId'));
  const esFecha = s => { const n = xfs[+s]; return (n >= 14 && n <= 22) || (n >= 45 && n <= 47) || /[dy]/i.test((fm[n] || '').replace(/"[^"]*"|\[[^\]]*\]|\\./g, '')) };
  const base1904 = /date1904="(1|true)"/.test(wb);
  return [...wb.matchAll(/<(?:\w+:)?sheet\s[^>]*>/g)].map(m => {
    let t = rels[attr(m[0], 'id')] || ''; t = t.startsWith('/') ? t.slice(1) : 'xl/' + t; const filas = []; let llenas = 0, exceso = false;
    for (const r of txt(t).matchAll(/<(?:\w+:)?row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?row>)/g)) {
      const n = +(attr(r[1], 'r') || filas.length + 1); const f = [];
      for (const c of (r[2] || '').matchAll(/<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g)) {
        const ref = (attr(c[1], 'r') || '').match(/^[A-Z]+/)?.[0]; const col = ref ? [...ref].reduce((a, x) => a * 26 + x.charCodeAt(0) - 64, 0) - 1 : f.length;
        if (col >= 300 || c[2] === undefined) continue;
        const ty = attr(c[1], 't'), raw = c[2].match(/<(?:\w+:)?v(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?v>/)?.[1]; let v = '';
        if (ty === 's') v = ss[+raw] ?? ''; else if (ty === 'inlineStr') v = textos(c[2]); else if (ty === 'b') v = raw === '1' ? 'Sí' : 'No'; else if (ty === 'e') v = '';
        else if (raw !== undefined) { v = xmlTxt(raw); if (!ty || ty === 'n') { const x = Number(v); if (esFecha(attr(c[1], 's')) && x > 0) v = new Date(Math.round((x - 25569 + (base1904 ? 1462 : 0)) * 864e5)).toISOString().slice(0, 10); else if (/e/i.test(v) && Number.isFinite(x)) v = x.toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: 10 }) } }
        while (f.length < col) f.push(''); f[col] = v;
      }
      if (!f.some(Boolean)) continue; // filas vacías con formato
      if (++llenas > LIMITES.filas + 50 || n > 1048576) { exceso = true; break } // las demás hojas del libro sirven igual
      while (filas.length < n - 1) filas.push([]); filas[n - 1] = f;
    }
    return { nombre: attr(m[0], 'name') || 'Hoja', filas, exceso };
  });
}
function escribirXLSX(hojas) {
  const x = s => String(s).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const col = n => { let s = ''; for (n++; n; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + (n - 1) % 26) + s; return s }, H = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n', N = 'http://schemas.openxmlformats.org/', f = {};
  const put = (n, s) => { f[n] = fflate.strToU8(H + s) };
  put('[Content_Types].xml', `<Types xmlns="${N}package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${hojas.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`);
  put('_rels/.rels', `<Relationships xmlns="${N}package/2006/relationships"><Relationship Id="rId1" Type="${N}officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  put('xl/workbook.xml', `<workbook xmlns="${N}spreadsheetml/2006/main" xmlns:r="${N}officeDocument/2006/relationships"><sheets>${hojas.map((h, i) => `<sheet name="${x(h.nombre)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`);
  put('xl/_rels/workbook.xml.rels', `<Relationships xmlns="${N}package/2006/relationships">${hojas.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${N}officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${hojas.length + 1}" Type="${N}officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`);
  put('xl/styles.xml', `<styleSheet xmlns="${N}spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="2"><xf fontId="0"/><xf fontId="1" applyFont="1"/></cellXfs></styleSheet>`);
  hojas.forEach((h, i) => { const an = h.filas[0].map((_, c) => Math.min(48, Math.max(10, ...h.filas.slice(0, 200).map(r => String(r[c] ?? '').length + 2))));
    put(`xl/worksheets/sheet${i + 1}.xml`, `<worksheet xmlns="${N}spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${an.map((w, c) => `<col min="${c + 1}" max="${c + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${h.filas.map((r, y) => `<row r="${y + 1}">${r.map((v, c) => v === '' || v == null ? '' : typeof v === 'number' ? `<c r="${col(c)}${y + 1}"><v>${v}</v></c>` : `<c r="${col(c)}${y + 1}" t="inlineStr"${y ? '' : ' s="1"'}><is><t xml:space="preserve">${x(v)}</t></is></c>`).join('')}</row>`).join('')}</sheetData></worksheet>`) });
  return fflate.zipSync(f);
}
/* Devuelve [{nombre, filas}] con todo como texto. */
function leerArchivo(nombre, bytes) {
  if (!bytes.length) throw new Error('El archivo está vacío.');
  if (bytes.length > LIMITES.bytes) throw new Error('El archivo supera los 10 MB.');
  const zip = bytes[0] === 0x50 && bytes[1] === 0x4b, ext = nombre.toLowerCase().split('.').pop();
  if (!['csv', 'xlsx'].includes(ext)) throw new Error(ext === 'xls' ? 'El formato XLS viejo no se admite. Guardalo como XLSX o CSV.' : 'Solo se admiten archivos CSV o XLSX.');
  if ((ext === 'xlsx') !== zip) throw new Error(`El contenido no corresponde a un archivo ${ext.toUpperCase()}.`);
  const hojas = (zip ? leerXLSX(bytes) : [{ nombre: 'CSV', filas: leerCSV(decodificar(bytes)) }]).filter(h => h.filas.some(f => f.some(v => String(v ?? '').trim())));
  if (!hojas.length) throw new Error('El archivo no tiene datos.');
  if (hojas.every(h => h.exceso)) throw new Error(`El archivo supera las ${LIMITES.filas.toLocaleString('es-AR')} filas.`);
  hojas.sort((a, b) => !!a.exceso - !!b.exceso);
  for (const h of hojas) h.filas = h.filas.map(f => Array.from(f.slice(0, LIMITES.columnas), v => String(v ?? '').trim()));
  return hojas;
}

/* ---------- mapeo ---------- */
function sugerirMapeo(enc) { // enc: encabezados. Devuelve [clave de campo o '' por columna]
  const usados = new Set(), out = enc.map(() => '');
  for (const paso of [c => [norm(c.l)], c => c.alias]) enc.forEach((h, i) => { if (out[i]) return; const n = norm(h), c = n && CAMPOS.find(c => !usados.has(c.k) && paso(c).includes(n)); if (c) { out[i] = c.k; usados.add(c.k) } });
  return out;
}
const filaEncabezado = filas => { const i = filas.slice(0, 15).map(f => sugerirMapeo(f).filter(Boolean).length); const m = Math.max(...i); return m > 1 ? i.indexOf(m) : Math.max(0, filas.findIndex(f => f.some(Boolean))) };
function errorMapeo(mapa) {
  const u = mapa.filter(Boolean), rep = u.find((k, i) => u.indexOf(k) !== i);
  if (rep) return `«${CAMPO[rep].l}» está asignado a más de una columna.`;
  const f = CAMPOS.filter(c => c.req && !u.includes(c.k)).map(c => c.l);
  return f.length ? `Falta indicar qué columna corresponde a: ${f.join(', ')}.` : '';
}

/* ---------- filas a comercios ---------- */
const cuitOk = d => { if (d.length !== 11) return false; const s = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2].reduce((a, w, i) => a + w * +d[i], 0), v = 11 - s % 11; return (v === 11 ? 0 : v) === +d[10] && v !== 10 };
function fechaISO(v) {
  let m = v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/), y, mo, d; if (m) [, y, mo, d] = m; else if ((m = v.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/))) { [, d, mo, y] = m; if (y.length === 2) y = '20' + y } else return null;
  const s = `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`, x = new Date(s + 'T00:00:00Z'); return !isNaN(x) && x.toISOString().slice(0, 10) === s ? s : null;
}
const buscarClave = (tabla, v) => { const n = norm(v); return Object.keys(tabla).find(k => k === n || norm(tabla[k]) === n) };
function tipoDe(v) { const n = norm(v); return buscarClave(TIPOS, v) || (/peluqu|groom|estetica/.test(n) ? 'grooming' : /forraj|agro|balancead/.test(n) ? 'agro' : /vet/.test(n) ? 'vet' : /pet ?shop|mascota|acuario/.test(n) ? 'pet' : null) }
const siNo = v => { const n = norm(v); return /^(si|s|x|1|true|vigente|verdadero)$/.test(n) ? true : /^(no|n|0|false|falso|finalizado|vencido|)$/.test(n) ? false : null };

function leerFila(celdas, mapa, nro, munis) {
  const base = {}, ges = {}, inc = [], av = (k, v, msg) => inc.push({ fila: nro, nivel: 'aviso', campo: CAMPO[k].l, valor: String(v).slice(0, 80), msg }), er = (k, v, msg) => inc.push({ fila: nro, nivel: 'error', campo: CAMPO[k].l, valor: String(v).slice(0, 80), msg });
  mapa.forEach((k, i) => {
    const v = (celdas[i] || '').trim(); if (!k || !v) return;
    if (v.length > LIMITES.celda && k !== 'g_n') { er(k, v, `Texto demasiado largo (más de ${LIMITES.celda} caracteres).`); return }
    const no = msg => av(k, v, msg + ' Se carga sin ese dato.');
    switch (k) {
      case 'i': base.i = v; break;
      case 't': { const t = tipoDe(v); if (t) base.t = t; else no('Tipo desconocido.'); break }
      case 'ec': { const s = buscarClave(ESTADOS, v); if (s) base.ec = s; else no(`Estado desconocido (puede ser: ${Object.values(ESTADOS).join(', ')}).`); break }
      case 'm': { const r = munis.get(claveMuni(v)); base.m = r ? r.m : v; if (r) base.c = r.c; else av(k, v, 'El municipio no figura en el CRM: revisá si está bien escrito. Se carga igual.'); break }
      case 'p': case 'g_t': { const d = v.replace(/\D/g, ''); if (/\d[.,]\d+e\+?\d+/i.test(v)) no('Excel redondeó el teléfono.'); else if (d.length < 6 || !/^[\d\s+().\-/;,|a-zA-Z:°º*]+$/.test(v)) no('Teléfono inválido.'); else if (k === 'p') base.p = v; else ges.t = v; break }
      case 'e': if (/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]{2,}$/.test(v)) base.e = v.toLowerCase(); else no('Correo inválido.'); break;
      case 'w': if (/^[a-z][a-z0-9+.-]*:/i.test(v) && !/^https?:\/\//i.test(v)) no('Dirección web inválida.'); else base.w = /^https?:/i.test(v) ? v : 'https://' + v; break;
      case 'ig': { const g = claveIg(v); if (/^[a-z0-9._]{1,40}$/.test(g)) base.ig = 'https://www.instagram.com/' + g; else no('Cuenta de Instagram inválida.'); break }
      case 'cu': { const d = v.replace(/\D/g, ''); if (cuitOk(d)) base.cu = d; else no('CUIT inválido.'); break }
      case 'la': case 'lo': { const x = Number(v.replace(',', '.')); if (Number.isFinite(x) && x && Math.abs(x) <= (k === 'la' ? 90 : 180)) base[k] = x; else no('Coordenada inválida.'); break }
      case 'f': base.f = v.split(/[;,|]/).map(t => t.trim()).filter(Boolean).slice(0, 30); break;
      case 'g_s': { const s = buscarClave(ETAPAS, v); if (s) ges.s = s; else av(k, v, 'Etapa desconocida. Si es nuevo, entra como «Por contactar».'); break }
      case 'g_i': case 'g_r': { const x = Number(v), ok = Number.isInteger(x) && (k === 'g_i' ? x >= 0 && x < 1000 : x >= 1 && x <= 5); if (ok) ges[k.slice(2)] = x; else no('Número fuera de rango.'); break }
      case 'g_d': case 'g_agu': { const d = fechaISO(v); if (d) ges[k.slice(2)] = d; else no('Fecha inválida (usá día/mes/año).'); break }
      case 'g_ag': case 'g_op': { const b = siNo(v); if (b === null) no('Se espera Sí o No.'); else if (b) ges[k.slice(2)] = true; break }
      default: if (k.startsWith('g_')) ges[k.slice(2)] = v.slice(0, 20000); else base[k] = v;
    }
  });
  if ((base.la == null) !== (base.lo == null)) { delete base.la; delete base.lo }
  if (/\(ejemplo\)$/i.test(base.n || '')) er('n', base.n, 'Es la fila de ejemplo de la plantilla.');
  if (!base.m) er('m', '', 'Falta el municipio.');
  if (!base.a && !base.p && !base.e && base.la == null) av('a', '', 'Registro incompleto: sin domicilio, teléfono, correo ni ubicación.');
  return { fila: nro, base, ges, inc };
}

/* ---------- plan de importación ----------
   No modifica nada: dice qué haría cada fila y qué pasaría con cada comercio actual.
   e: { filas, encabezado, mapa, modo:'agregar'|'actualizar'|'reemplazar', dudosos:'omitir'|'agregar', actuales, estado(id), hoy, nuevoId(), munis:[{m,c}] } */
function planImportar(e) {
  const err = errorMapeo(e.mapa); if (err) throw new Error(err);
  const munis = new Map((e.munis || []).map(x => [claveMuni(x.m), x])); for (const p of e.actuales) if (!munis.has(claveMuni(p.m))) munis.set(claveMuni(p.m), { m: p.m, c: p.c });
  const porId = new Map(e.actuales.map(p => [p.i, p])), idx = new Indice(), enArchivo = new Indice(); for (const p of e.actuales) idx.add(p, rasgos(p, e.estado(p.i)));
  const items = [], inc = [], tomados = new Map(), enDuda = new Map(), nuevos = [], cambiados = new Map();
  const ya = new Set(e.actuales.map(p => p.i));
  for (let n = e.encabezado + 1; n < e.filas.length; n++) {
    if (!e.filas[n].some(Boolean)) continue;
    const r = leerFila(e.filas[n], e.mapa, n + 1, munis), it = { fila: n + 1, n: r.base.n || '', m: r.base.m || '', a: r.base.a || '' }; items.push(it);
    const omitir = (cat, por, con) => { it.accion = 'omitir'; it.cat = cat; it.por = por; if (con) { it.con = con.i; it.conN = con.n } if (cat !== 'invalido') r.inc.push({ fila: n + 1, nivel: 'omitida', campo: '', valor: it.n, msg: por }) };
    const f = rasgos(r.base, r.ges); let obj = r.base.i ? porId.get(r.base.i) : null, por = 'mismo ID CRM', duda = null, sucursal = null;
    if (r.base.i && !obj) { if (!/^([nwr]\d{4,}|[a-z]{1,3}-[\w-]{4,})$/.test(r.base.i)) { delete r.base.i } }
    if (obj && r.base.n && obj.n) { const g = rasgos(obj, e.estado(obj.i)); if (relNombre(f, g) === 'distinto' && comparar(f, g).rel === 'distinto' && relLugar(f, g, false) === 'otro') { duda = { v: obj, por: 'el ID coincide pero los datos parecen de otro comercio' }; obj = null } }
    const invalido = r.inc.some(x => x.nivel === 'error');
    if (!obj && !duda) {
      const h = idx.buscar(f), dup = h.filter(x => x.rel === 'duplicado');
      if (dup.length > 1 && dup[0].pts === dup[1].pts) duda = { v: dup[0].v, por: 'coincide por igual con más de un comercio del CRM', todos: dup.filter(x => x.pts === dup[0].pts).map(x => x.v) };
      else if (dup.length) { obj = dup[0].v; por = dup[0].por } else if (h[0]?.rel === 'dudoso') duda = { v: h[0].v, por: h[0].por, todos: h.filter(x => x.rel === 'dudoso').map(x => x.v) }; else if (h[0]) sucursal = h[0];
    }
    const cuidar = () => { for (const v of duda ? duda.todos || [duda.v] : obj ? [obj] : []) if (!enDuda.has(v.i)) enDuda.set(v.i, invalido ? 'su fila en el archivo tiene errores' : 'coincidencia dudosa con el archivo') };
    if (!r.base.n && !obj) r.inc.push({ fila: n + 1, nivel: 'error', campo: CAMPO.n.l, valor: '', msg: 'Falta el nombre comercial.' });
    if (r.inc.some(x => x.nivel === 'error')) { cuidar(); omitir('invalido', r.inc.filter(x => x.nivel === 'error').map(x => x.msg).join(' ')); inc.push(...r.inc); continue }
    if (obj) {
      it.con = obj.i; it.conN = obj.n;
      if (tomados.has(obj.i)) omitir('duplicado', `Repetido en el archivo: es el mismo comercio que la fila ${tomados.get(obj.i)}.`, obj);
      else { tomados.set(obj.i, n + 1);
        if (e.modo === 'agregar') omitir('existente', `Ya está en el CRM (${por}).`, obj);
        else { const { p, cambios } = fusionar(obj, r.base); it.por = por; if (cambios.length) { it.accion = 'actualizar'; it.cambios = cambios; cambiados.set(obj.i, p) } else it.accion = 'igual';
          if (Object.keys(r.ges).length) it.gesIgnorada = true } }
      inc.push(...r.inc); continue }
    // Dos filas nuevas del mismo archivo también se comparan entre sí.
    const m2 = enArchivo.buscar(f)[0];
    if (m2?.rel === 'duplicado') { cuidar(); omitir('duplicado', `Repetido en el archivo (fila ${m2.v}): ${m2.por}.`); inc.push(...r.inc); continue }
    if (!duda && m2?.rel === 'dudoso') duda = { v: null, todos: [], por: `posible repetido de la fila ${m2.v}: ${m2.por}` };
    if (duda) { cuidar(); if (e.dudosos !== 'agregar') { omitir('dudoso', `Posible duplicado${duda.v ? ` de «${duda.v.n || 'sin nombre'}»` : ''}: ${duda.por}.`, duda.v); it.dudoso = true; inc.push(...r.inc); continue } it.dudoso = true; it.por = duda.por }
    else if (sucursal || m2) { const s = sucursal || m2; r.inc.push({ fila: n + 1, nivel: 'aviso', campo: 'Sucursal', valor: it.n, msg: `Se toma como otra sucursal: ${s.por}${sucursal ? ` («${sucursal.v.n || 'sin nombre'}», ${sucursal.v.a || 'sin domicilio'})` : ` (fila ${s.v})`}.` }); it.sucursal = true }
    const id = r.base.i && !ya.has(r.base.i) ? r.base.i : e.nuevoId(); ya.add(id);
    const p = ubicar({ i: id, t: '', n: '', m: '', z: '', c: '', a: '', p: '', w: '', ig: '', e: '', h: '', la: null, lo: null, f: [], ...r.base, i: id });
    if (Object.keys(r.ges).length) { p.s0 = { s: 'nuevo', i: 0, ...r.ges, h: [] } }
    it.accion = 'agregar'; it.id = id; nuevos.push(p); enArchivo.add(n + 1, f); inc.push(...r.inc);
  }
  const eliminar = [], conservar = [], resultado = [];
  for (const p of e.actuales) {
    if (cambiados.has(p.i)) { resultado.push(cambiados.get(p.i)); continue }
    if (e.modo === 'reemplazar' && !tomados.has(p.i)) { const r = proteccion(p, e.estado(p.i), e.hoy); if (enDuda.has(p.i)) r.push(enDuda.get(p.i)); if (!r.length) { eliminar.push(p.i); continue } conservar.push({ i: p.i, n: p.n, m: p.m, a: p.a, por: r }) }
    resultado.push(p);
  }
  resultado.push(...nuevos);
  const cu = a => items.filter(x => x.accion === a).length, om = c => items.filter(x => x.cat === c).length;
  const cuenta = { filas: items.length, agregar: nuevos.length, actualizar: cambiados.size, iguales: cu('igual'), eliminar: eliminar.length, preservar: e.modo === 'reemplazar' ? conservar.length : e.actuales.length - cambiados.size - cu('igual'), omitir: cu('omitir'), invalidos: om('invalido'), duplicados: om('duplicado'), existentes: om('existente'), dudosos: items.filter(x => x.dudoso).length, sucursales: items.filter(x => x.sucursal).length, avisos: inc.filter(x => x.nivel === 'aviso').length, antes: e.actuales.length, despues: resultado.length };
  return { modo: e.modo, items, incidencias: inc, eliminar, conservar, resultado, cuenta, vacio: !cuenta.agregar && !cuenta.actualizar && !cuenta.eliminar, sinValidas: !items.some(x => x.accion && x.accion !== 'omitir') };
}
/* Una celda vacía nunca borra un dato existente. Las etiquetas se suman. */
function fusionar(act, nue) {
  const p = { ...act }, cambios = [];
  for (const c of CAMPOS) { const k = c.k; if (c.de !== 'base' || k === 'i' || nue[k] === undefined) continue; let v = nue[k];
    if (k === 'f') { const t = act.f || [], x = v.filter(y => !t.some(z => norm(z) === norm(y))); if (!x.length) continue; v = [...t, ...x] }
    else if (k === 'p' && act.p && canon(claveTel(act.p).sort()) === canon(claveTel(v).sort()) && claveTel(v).length) continue;
    else if (k === 'm' && claveMuni(act.m) === claveMuni(v)) continue;
    else if (k === 'ig' && claveIg(act.ig) === claveIg(v)) continue;
    else if (String(act[k] ?? '').toLowerCase() === String(v).toLowerCase() && (k === 'e' || k === 'w') || String(act[k] ?? '') === String(v)) continue;
    const ver = x => Array.isArray(x) ? x.join('; ') : k === 'ec' ? ESTADOS[x] || '' : x ?? '';
    cambios.push({ campo: c.l, antes: ver(act[k]), despues: ver(v) }); p[k] = v; if (k === 'm') p.c = nue.c || '' }
  if (p.la !== act.la || p.lo !== act.lo) ubicar(p);
  return { p, cambios };
}
function planEliminar(ids, actuales, estado, hoy) {
  const q = new Set(ids), eliminar = [], conservar = [], resultado = [];
  for (const p of actuales) { if (!q.has(p.i)) { resultado.push(p); continue } const r = proteccion(p, estado(p.i), hoy); if (r.length) { conservar.push({ i: p.i, n: p.n, m: p.m, a: p.a, por: r }); resultado.push(p) } else eliminar.push(p.i) }
  return { modo: 'eliminar', eliminar, conservar, resultado, cuenta: { pedidos: eliminar.length + conservar.length, eliminar: eliminar.length, preservar: conservar.length, antes: actuales.length, despues: resultado.length } };
}
/* Vuelve a la lista de la copia. Los protegidos de hoy que no estaban en la copia se conservan. El seguimiento
   de hoy no se toca; el de la copia solo se usa si hoy ese comercio no tiene ninguno. */
function planRestaurar(copia, actuales, estado, hoy) {
  const en = new Set(copia.base.map(p => p.i)), hoyId = new Map(actuales.map(p => [p.i, p])), conservar = [], eliminar = [];
  const resultado = copia.base.map(p => { const e = copia.estado[p.i]; return !estado(p.i, true) && e ? { ...p, s0: e } : p });
  for (const p of actuales) if (!en.has(p.i)) { const r = proteccion(p, estado(p.i), hoy); if (r.length) { conservar.push({ i: p.i, n: p.n, m: p.m, a: p.a, por: r }); resultado.push(p) } else eliminar.push(p.i) }
  const sin = p => { const { s0, ...r } = p; return canon(r) };
  const agregar = copia.base.filter(p => !hoyId.has(p.i)).length, actualizar = copia.base.filter(p => hoyId.has(p.i) && sin(hoyId.get(p.i)) !== sin(p)).length;
  return { modo: 'restaurar', eliminar, conservar, resultado, cuenta: { agregar, actualizar, eliminar: eliminar.length, preservar: conservar.length, antes: actuales.length, despues: resultado.length } };
}
/* Identifica un plan: si al confirmar da otro resultado, la base cambió desde la vista previa. */
const firmaPlan = p => huella(canon([p.modo, p.cuenta, p.eliminar, p.conservar.map(c => c.i), (p.items || []).map(i => [i.fila, i.accion, i.con || ''])]));

/* ---------- salidas ---------- */
function filasExportar(lista, estado) {
  const val = (p, k) => { const s = estado(p.i) || {}; if (!k.startsWith('g_')) return k === 't' ? TIPOS[p.t] || '' : k === 'f' ? (p.f || []).join('; ') : k === 'ec' ? ESTADOS[estadoCom(p, s)] || '' : p[k] ?? ''; const v = s[k.slice(2)]; return k === 'g_s' ? ETAPAS[v || 'nuevo'] : k === 'g_ag' || k === 'g_op' ? (v ? 'Sí' : '') : v ?? '' };
  return [CAMPOS.map(c => c.l), ...lista.map(p => CAMPOS.map(c => val(p, c.k)))];
}
const filasHistorial = (lista, estado) => [['ID CRM', 'Nombre comercial', 'Fecha', 'Desde', 'Hacia'], ...lista.flatMap(p => ((estado(p.i) || {}).h || []).map(h => [p.i, p.n || '', h.at || '', ETAPAS[h.from] || h.from || '', ETAPAS[h.to] || h.to || '']))];
const filasPlantilla = () => [CAMPOS.filter(c => c.k !== 'i').map(c => c.l + (c.req ? ' *' : '')), CAMPOS.filter(c => c.k !== 'i').map(c => c.ej || '')];
const filasInforme = inc => [['Fila', 'Resultado', 'Campo', 'Valor', 'Detalle'], ...inc.map(x => [x.fila, { error: 'Error: no se carga', aviso: 'Aviso', omitida: 'Omitida' }[x.nivel], x.campo, x.valor, x.msg])];

const api = { ETAPAS, TIPOS, ESTADOS, estadoCom, CAMPOS, CAMPO, LIMITES, norm, huella, canon, rasgos, comparar, proteccion, leerCSV, escribirCSV, leerXLSX, escribirXLSX, leerArchivo, decodificar, sugerirMapeo, filaEncabezado, errorMapeo, planImportar, planEliminar, planRestaurar, firmaPlan, filasExportar, filasHistorial, filasPlantilla, filasInforme };
if (typeof module === 'object' && module.exports) module.exports = api; else raiz.CRMNucleo = api;
})(typeof window === 'undefined' ? globalThis : window);
