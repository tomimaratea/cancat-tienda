import { STORE_CONFIG } from '../config/defaults.js';

/** Escapa texto para HTML. Todo dato variable pasa por acá. */
export function h(v: unknown): string {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Marca un fragmento como HTML ya escapado. */
export class Raw {
  constructor(public html: string) {}
  toString() {
    return this.html;
  }
}
export const raw = (s: string) => new Raw(s);

/** Template tag: escapa interpolaciones salvo Raw o arrays de Raw. */
export function html(strings: TemplateStringsArray, ...values: unknown[]): Raw {
  let out = strings[0];
  values.forEach((v, i) => {
    if (v instanceof Raw) out += v.html;
    else if (Array.isArray(v)) out += v.map((x) => (x instanceof Raw ? x.html : h(x))).join('');
    else if (v === false || v === null || v === undefined) out += '';
    else out += h(v);
    out += strings[i + 1];
  });
  return new Raw(out);
}

export const CSS = `
:root{--bg:#fbf8f4;--card:#fff;--ink:#2b2a28;--muted:#6b665f;--line:#e7e1d8;--brand:#d4572a;--brand-ink:#fff;--ok:#2f7d4f;--warn:#a86a00;--bad:#b3261e;--demo:#fff3c4;--demo-ink:#5c4400}
@media (prefers-color-scheme: dark){:root:not([data-theme=light]){--bg:#1b1a18;--card:#252321;--ink:#f1ede7;--muted:#b3ada4;--line:#3a3733;--brand:#ef7a4c;--brand-ink:#1b1a18;--ok:#6fcf97;--warn:#f2c14e;--bad:#ff8a80;--demo:#3d3418;--demo-ink:#f7e3a1}}
:root[data-theme=dark]{--bg:#1b1a18;--card:#252321;--ink:#f1ede7;--muted:#b3ada4;--line:#3a3733;--brand:#ef7a4c;--brand-ink:#1b1a18;--ok:#6fcf97;--warn:#f2c14e;--bad:#ff8a80;--demo:#3d3418;--demo-ink:#f7e3a1}
*{box-sizing:border-box}body{margin:0;font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:var(--bg);color:var(--ink)}
a{color:var(--brand)}main{max-width:1040px;margin:0 auto;padding:16px}
header.top{background:var(--card);border-bottom:1px solid var(--line)}
header.top .in{max-width:1040px;margin:0 auto;padding:12px 16px;display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between}
.logo{font-weight:800;font-size:22px;color:var(--ink);text-decoration:none}.logo span{color:var(--brand)}
nav{display:flex;flex-wrap:wrap;gap:12px;align-items:center}nav a{text-decoration:none;color:var(--ink)}
.btn-arrep{background:var(--brand);color:var(--brand-ink)!important;padding:6px 12px;border-radius:8px;font-weight:600}
.demo{background:var(--demo);color:var(--demo-ink);padding:8px 16px;text-align:center;font-size:14px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:16px}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px}
.price{font-size:20px;font-weight:700}.muted{color:var(--muted)}.small{font-size:14px}
button,.btn{background:var(--brand);color:var(--brand-ink);border:0;border-radius:8px;padding:10px 16px;font:inherit;font-weight:600;cursor:pointer;text-decoration:none;display:inline-block}
button.secondary,.btn.secondary{background:transparent;color:var(--ink);border:1px solid var(--line)}
input,select,textarea{font:inherit;padding:8px;border:1px solid var(--line);border-radius:8px;background:var(--card);color:var(--ink);width:100%}
label{display:block;margin:10px 0 4px;font-weight:600}label.inline{display:flex;gap:8px;align-items:flex-start;font-weight:400}label.inline input{width:auto;margin-top:4px}
table{width:100%;border-collapse:collapse;background:var(--card)}th,td{text-align:left;padding:8px;border-bottom:1px solid var(--line);vertical-align:top}
.tablewrap{overflow-x:auto}
.errors{border:1px solid var(--bad);color:var(--bad);border-radius:8px;padding:8px 12px}
.ok{color:var(--ok)}.warn{color:var(--warn)}.bad{color:var(--bad)}
.badge{display:inline-block;padding:2px 8px;border-radius:999px;border:1px solid var(--line);font-size:13px}
.two{display:grid;grid-template-columns:1fr 1fr;gap:16px}@media (max-width:720px){.two{grid-template-columns:1fr}}
footer{border-top:1px solid var(--line);margin-top:32px;padding:16px;font-size:14px;color:var(--muted)}
footer .in{max-width:1040px;margin:0 auto;display:flex;flex-wrap:wrap;gap:16px;justify-content:space-between}
.tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:12px;margin:16px 0}.tile{padding:12px}.kpi{font-size:26px;font-weight:700;font-variant-numeric:tabular-nums}
.grid-wide{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,420px),1fr));gap:16px;margin-top:16px}
.row{display:flex;flex-wrap:wrap;gap:8px;margin:8px 0}.demo-panel{border-color:var(--brand)}
.bar-row{display:grid;grid-template-columns:minmax(120px,40%) 1fr 32px;gap:8px;align-items:center;margin:6px 0;font-size:14px}.bar-track{background:var(--line);border-radius:4px;height:12px;overflow:hidden}.bar{display:block;height:100%;background:var(--brand);border-radius:0 4px 4px 0}.bar-value{text-align:right;font-variant-numeric:tabular-nums}
td,th{font-variant-numeric:tabular-nums}
.product-img{display:block;width:100%;height:150px;object-fit:contain;background:#fff;border-radius:8px;margin-bottom:8px}.product-img.large{height:220px;max-width:320px}
.notice{background:var(--demo);color:var(--demo-ink);border-radius:8px;padding:8px 12px}
pre{white-space:pre-wrap;word-break:break-word;background:var(--card);border:1px solid var(--line);border-radius:8px;padding:12px;font-size:13px}
`;

export interface LayoutOpts {
  title: string;
  demo: boolean;
  cartCount?: number;
  section?: 'tienda' | 'comercio' | 'admin';
  refreshSeconds?: number;
}

export function layout(opts: LayoutOpts, body: Raw): string {
  const nav =
    opts.section === 'admin'
      ? html`<a href="/admin">Tablero</a><a href="/admin/pedidos">Pedidos</a><a href="/admin/comercios">Comercios</a><a href="/admin/config">Asignación</a><a href="/admin/atencion">Atención</a><a href="/admin/arrepentimientos">Arrepentimientos</a><a href="/admin/correos">Correos</a><a href="/admin/prospectos">Prospectos</a><a href="/admin/integraciones">Integraciones</a>`
      : opts.section === 'comercio'
        ? html`<a href="/comercio">Portal de comercios</a>`
        : html`<a href="/">Catálogo</a><a href="/carrito">Carrito${opts.cartCount ? ` (${opts.cartCount})` : ''}</a><a href="/ayuda">Atención al cliente</a>`;
  return `<!doctype html><html lang="es-AR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${opts.refreshSeconds ? `<meta http-equiv="refresh" content="${opts.refreshSeconds}">` : ''}
<title>${h(opts.title)} · ${h(STORE_CONFIG.brand)}</title><style>${CSS}</style></head><body>
${opts.demo ? '<div class="demo"><strong>DEMO:</strong> comercios, pagos y datos ficticios. No se procesan compras ni dinero reales.</div>' : ''}
<header class="top"><div class="in"><a class="logo" href="/">Can<span>Cat</span></a><nav>${nav}
<a class="btn-arrep" href="/arrepentimiento">Botón de arrepentimiento</a></nav></div></header>
<main>${body}</main>
<footer><div class="in"><div>
<strong>${h(STORE_CONFIG.brand)}</strong> opera esta tienda. Las ventas las realiza el comercio asociado que se informa antes de confirmar cada compra.<br>
Operador: ${h(STORE_CONFIG.operator.legalName)} · CUIT ${h(STORE_CONFIG.operator.cuit)} · ${h(STORE_CONFIG.operator.address)}
</div><div>
<a href="/ayuda">Consultas y reclamos</a> · <a href="/arrepentimiento">Botón de arrepentimiento</a> · <a href="/legales/terminos">Términos y condiciones</a> · <a href="/legales/privacidad">Privacidad</a> · <a href="/legales/cambios-y-devoluciones">Envíos, cambios y devoluciones</a> · <a href="/legales/como-funciona">Cómo funciona la venta</a> · <a href="${h(STORE_CONFIG.consumerAgencyUrl)}" rel="noopener" target="_blank">Defensa de las y los consumidores</a>
</div></div></footer></body></html>`;
}

export function errorsBox(errors?: string[]): Raw {
  if (!errors?.length) return raw('');
  return html`<div class="errors" role="alert"><ul>${errors.map((e) => html`<li>${e}</li>`)}</ul></div>`;
}

export function fmtDate(iso?: string | null): string {
  if (!iso) return '-';
  return new Date(iso).toLocaleString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', dateStyle: 'short', timeStyle: 'short' });
}
