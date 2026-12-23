/* Pestaña «Compras»: compras por año de cada cliente, comparadas entre sí y con el total.
   Los importes viven solo en ventas/actual, que únicamente leen los administradores. Nunca van en los
   archivos de la página, en la lista de comercios ni en sus copias o exportaciones.

   ventas/actual: { at, fuente, corte, anios:[2021…], parcial:2026,
     cuentas: [{ k, n, c:[códigos], l:[ids de locales], y:[importe por año o null], f:1 si no está en HISTORIAL }],
     conc: { hoja:[…], repetido:[…] } }   importes de la planilla y cuánto de eso está contado más de una vez
   La planilla informa el importe por cliente. Si un cliente tiene varios locales, se muestra una sola vez y sin repartir. */
{
const N = window.CRMNucleo, PER = 50;
let app = null, V = null, estado = 'cargando', orden = 'total', sel = '', pag = 0;
const pesos = v => (v < 0 ? '−' : '') + '$ ' + Math.abs(Math.round(v)).toLocaleString('es-AR');
const corto = v => { const a = Math.abs(v), s = v < 0 ? '−' : ''; return a >= 1e6 ? `${s}$ ${(a / 1e6).toLocaleString('es-AR', { maximumFractionDigits: a >= 1e8 ? 0 : 1 })} M` : a >= 1000 ? `${s}$ ${Math.round(a / 1000)} mil` : pesos(v) };
const pct = v => v !== 0 && Math.abs(v) < .001 ? 'menos de 0,1 %' : (100 * v).toLocaleString('es-AR', { maximumFractionDigits: 1 }) + ' %';
const suma = l => l.reduce((a, b) => a + (b || 0), 0), porAnio = l => V.anios.map((_, i) => suma(l.map(c => c.y[i])));
const rot = a => a + (a === V.parcial ? ' (parcial)' : '');

/* Une cada cuenta con sus locales de hoy: por ID y, si la lista se volvió a cargar, por código de cliente. */
function unir() {
  const porId = new Map(), porCod = new Map();
  for (const p of app.all()) { porId.set(p.i, p); if (p.co) (porCod.get(String(p.co)) || porCod.set(String(p.co), []).get(String(p.co))).push(p) }
  for (const c of V.cuentas) {
    c.loc = [...new Set([...c.l.map(i => porId.get(i)), ...c.c.flatMap(k => porCod.get(k) || [])].filter(Boolean))];
    c.tot = suma(c.y); c.est = [...new Set(c.loc.map(app.ec))]; c.nom = c.loc[0]?.n || c.n;
    c.hay = N.norm([c.n, ...c.c, ...c.loc.flatMap(p => [p.n, p.a, p.z, p.m])].join(' '));
  }
}
function filtradas() {
  const { $ } = app, q = N.norm($('coq').value), m = $('com').value, e = $('coe').value, h = $('coh').value;
  return V.cuentas.filter(c => (!q || c.hay.includes(q)) && (!m || c.loc.some(p => p.m === m)) && (!e || (c.est.length ? c.est : ['']).some(x => (x || '-') === e)) && (!h || !!c.f === (h === '1')));
}
function variacion(c) { const i = V.anios.length - (V.parcial ? 2 : 1), a = c.y[i - 1], b = c.y[i]; return a > 0 && b != null ? b / a - 1 : null }
const clave = c => orden === 'total' ? c.tot : orden === 'var' ? variacion(c) ?? -Infinity : orden === 'n' ? 0 : c.y[V.anios.indexOf(+orden)] ?? -Infinity;
const ordenar = l => l.sort((a, b) => (orden === 'n' ? 0 : clave(b) - clave(a) || 0) || a.nom.localeCompare(b.nom, 'es'));

function columnas(titulo, sub, y, tg) {
  const { esc } = app, mx = Math.max(1, ...y.map(v => v || 0));
  return `<figcaption>${esc(titulo)}<span>${esc(sub)}</span></figcaption><div class="cols">${V.anios.map((a, i) => { const v = y[i] || 0, par = tg && tg[i] > 0 ? pct(v / tg[i]) + ' del total' : '';
    return `<div class="${a === V.parcial ? 'par' : ''}" title="${esc(`${rot(a)}: ${pesos(v)}${par ? ' · ' + par : ''}`)}"><div class="z"><b>${v ? esc(corto(v)) : '—'}</b><i style="height:${v > 0 ? Math.max(1, 82 * v / mx) : 0}%"></i></div><span>${a}${a === V.parcial ? '<br>parcial' : tg ? '' : '<br>&nbsp;'}${tg && a !== V.parcial ? '<br>&nbsp;' : ''}</span></div>` }).join('')}</div>`;
}
const lugar = c => { const p = c.loc; if (!p.length) return 'Sin local cargado en el CRM'; if (p.length === 1) return [p[0].a, p[0].m].filter(Boolean).join(', '); const m = [...new Set(p.map(x => x.m))]; return `${p.length} locales: ${m.slice(0, 3).join(', ')}${m.length > 3 ? ` y ${m.length - 3} municipios más` : ''}` };

function pintar() {
  if (!app) return; const { $, esc } = app;
  if (!V || !app.listo) { $('cocont').hidden = true; $('cosub').textContent = estado === 'vacio' ? 'Todavía no hay compras cargadas.' : estado === 'error' ? 'No se pudieron leer las compras. Recargá la página.' : 'Cargando las compras…'; return }
  unir(); $('cocont').hidden = false;
  const G = V.cuentas, L = ordenar(filtradas()), tg = porAnio(G), TG = suma(tg), tf = porAnio(L), TF = suma(tf), todo = L.length === G.length;
  $('cosub').textContent = `Importes con IVA de ${V.fuente}, en pesos de cada año, sin ajustar por inflación. ${V.parcial ? `${V.parcial} no está cerrado: llega como mucho hasta el ${V.corte.split('-').reverse().join('/')}. ` : ''}Solo los ven los administradores del CRM.`;
  const ms = $('com').value, es = $('coe').value;
  $('com').innerHTML = '<option value="">Todos los municipios</option>' + [...new Set(G.flatMap(c => c.loc.map(p => p.m)))].sort((a, b) => a.localeCompare(b, 'es')).map(m => `<option>${esc(m)}</option>`).join(''); $('com').value = ms;
  $('coe').innerHTML = '<option value="">Todos los estados</option>' + Object.entries(N.ESTADOS).map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('') + '<option value="-">Sin dato</option>'; $('coe').value = es;
  $('cog1').innerHTML = columnas(todo ? 'Total de todos los clientes' : 'Total de los clientes filtrados', todo ? `${pesos(TG)} entre ${V.anios[0]} y ${V.anios.at(-1)}, ${G.length} clientes` : `${pesos(TF)}, ${pct(TG ? TF / TG : 0)} del total general`, tf, todo ? null : tg);
  const c = L.find(x => x.k === sel) || L[0]; sel = c?.k || '';
  $('cog2').innerHTML = c ? columnas(c.nom, `${pesos(c.tot)}, ${pct(TG ? c.tot / TG : 0)} del total general${c.loc.length > 1 ? `. Suma sus ${c.loc.length} locales` : ''}. Elegí otro en la tabla para comparar`, c.y, tg) : '<figcaption>Ningún cliente coincide<span>Probá quitar algún filtro.</span></figcaption>';
  const pags = Math.max(1, Math.ceil(L.length / PER)); pag = Math.min(pag, pags - 1);
  const mult = L.filter(x => x.loc.length > 1).length;
  $('cocount').textContent = `${L.length} ${L.length === 1 ? 'cliente' : 'clientes'} con compras${mult ? `. ${mult} ${mult === 1 ? 'tiene' : 'tienen'} varios locales: la planilla da un solo importe para todos, así que va en una sola fila` : ''}.`;
  const uc = V.anios[V.anios.length - (V.parcial ? 2 : 1)], th = (k, t, num = true) => `<th${num ? ' class="num"' : ''}${orden === k ? ` aria-sort="${k === 'n' ? 'ascending' : 'descending'}"` : ''}><button data-o="${k}">${t}</button></th>`;
  document.querySelector('#cotbl thead').innerHTML = `<tr>${th('n', 'Cliente', false)}<th>Estado</th>${V.anios.map(a => th(a, a + (a === V.parcial ? '<br>parcial' : ''))).join('')}${th('total', 'Total')}<th class="num">% del total</th>${th('var', `${uc} contra ${uc - 1}`)}</tr>`;
  const nums = (y, t) => y.map(v => `<td class="num">${v == null ? '—' : pesos(v)}</td>`).join('') + `<td class="num"><b>${pesos(t)}</b></td><td class="num">${pct(TG ? t / TG : 0)}</td>`;
  const v = x => { const r = variacion(x); return `<td class="num">${r === null ? '—' : (r > 0 ? '+' : r < 0 ? '−' : '') + Math.abs(Math.round(100 * r)).toLocaleString('es-AR') + ' %'}</td>` };
  const tot = (n, y, t) => `<tr class="tot"><td>${n}</td><td></td>${nums(y, t)}${v({ y })}</tr>`;
  document.querySelector('#cotbl tbody').innerHTML = tot('Total general', tg, TG) + (todo ? '' : tot('Total de lo filtrado', tf, TF)) + L.slice(pag * PER, pag * PER + PER).map(x => `<tr data-k="${esc(x.k)}" tabindex="0" aria-selected="${x.k === sel}"><td><span class="nm">${esc(x.nom)}</span><br><span class="muted">${esc(lugar(x))}</span></td><td>${(x.est.length ? x.est : ['']).map(app.ecHTML).join('<br>')}</td>${nums(x.y, x.tot)}${v(x)}</tr>`).join('');
  $('copg').textContent = `Página ${pag + 1} de ${pags}`; $('coprev').disabled = !pag; $('conext').disabled = pag >= pags - 1;
  const fuera = porAnio(G.filter(x => x.f)), f = (t, y, s = 1) => `<tr class="tot"><td>${t}</td>${[...y, suma(y)].map(n => `<td class="num">${pesos(s * n)}</td>`).join('')}</tr>`;
  $('coconc').innerHTML = `<p style="font-size:14px;margin:0 0 8px">El «Total general» de la hoja HISTORIAL cuenta más de una vez a los clientes con varias direcciones o códigos. Acá cada compra se cuenta una sola vez. Además, esa hoja no incluye ${G.filter(x => x.f).length} cuentas que sí están en la hoja Export; acá se suman.</p><div class="scroll"><table id="cotbl2" style="font-size:14px"><thead><tr><th></th>${V.anios.map(a => `<th class="num">${rot(a)}</th>`).join('')}<th class="num">Total</th></tr></thead><tbody>${f('Total general de HISTORIAL', V.conc.hoja)}${f('Importes repetidos', V.conc.repetido, -1)}${f('Cuentas que solo están en Export', fuera)}${f('Total de esta pantalla', tg)}</tbody></table></div>`;
}

function ficha(p) {
  if (!V || !app?.listo) return ''; unir(); const c = V.cuentas.find(x => x.loc.includes(p)); if (!c) return 'Sin compras registradas en la planilla.';
  return `Compras${c.loc.length > 1 ? ` del cliente, sumando sus ${c.loc.length} locales` : ''}: ${V.anios.map((a, i) => c.y[i] == null ? '' : `${rot(a)} ${pesos(c.y[i])}`).filter(Boolean).join(' · ')}.`;
}

function mostrar(t) { const { $ } = app, co = t === 'compras'; $('v-comercios').hidden = co; $('v-compras').hidden = !co; $('tab-comercios').setAttribute('aria-selected', !co); $('tab-compras').setAttribute('aria-selected', co); $(co ? 'tab-comercios' : 'tab-compras').tabIndex = -1; $(co ? 'tab-compras' : 'tab-comercios').tabIndex = 0; if (co) pintar(); scrollTo(0, 0) }
const visible = () => app && !app.$('v-compras').hidden;
addEventListener('crm-base', () => { if (visible()) pintar() });
function iniciar() {
  if (app || !window.CRMApp?.admin) return; app = window.CRMApp; const { $ } = app; $('tabs').hidden = false; $('tab-compras').tabIndex = -1;
  for (const t of ['comercios', 'compras']) $('tab-' + t).addEventListener('click', () => mostrar(t));
  $('tabs').addEventListener('keydown', e => { if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return; const t = visible() ? 'comercios' : 'compras'; mostrar(t); $('tab-' + t).focus() });
  for (const k of ['coq', 'com', 'coe', 'coh']) $(k).addEventListener('input', () => { pag = 0; pintar() });
  $('colim').addEventListener('click', () => { for (const k of ['coq', 'com', 'coe', 'coh']) $(k).value = ''; pag = 0; pintar() });
  $('coprev').addEventListener('click', () => { pag--; pintar() }); $('conext').addEventListener('click', () => { pag++; pintar() });
  $('cotbl').addEventListener('click', e => { const o = e.target.closest('[data-o]')?.dataset.o; if (o) { orden = o; pag = 0; pintar(); $('cotbl').querySelector(`[data-o="${o}"]`).focus(); return } elegir(e.target.closest('tr[data-k]')) });
  $('cotbl').addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('tr[data-k]')) { e.preventDefault(); elegir(e.target) } });
  const elegir = tr => { if (!tr) return; sel = tr.dataset.k; pintar(); $('cotbl').querySelector(`tr[data-k="${CSS.escape(sel)}"]`)?.focus({ preventScroll: true }) };
  app.db.doc('ventas/actual').onSnapshot(s => { if (s.metadata.fromCache && !s.exists) return; V = s.exists ? s.data() : null; estado = V ? 'listo' : 'vacio'; if (visible()) pintar() }, () => { V = null; estado = 'error'; if (visible()) pintar() });
}
addEventListener('crm-app', iniciar); iniciar();
window.CRMCompras = { ficha };
}
