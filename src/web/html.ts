import { STORE_CONFIG } from '../config/defaults.js';
import { CANCAT_LOGO_SVG } from './brand-logo.js';
import { OFFER_ALERT_CSS } from './offer-alert.js';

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
:root{--bg:#f5f5f5;--card:#fff;--ink:#1b1c1c;--muted:#5c5f62;--line:#dee2e6;--soft:#ebebeb;--brand:#5eb132;--brand-hover:#6ab436;--brand-ink:#1b1c1c;--brand-text:#1b1c1c;--nav:#171717;--footer:#1d1d1b;--ok:#2a6f46;--ok-bg:#e8f4ec;--warn:#8a5600;--warn-bg:#fff4dc;--bad:#b3261e;--bad-bg:#fdecea;--demo:#fff3c4;--demo-ink:#5c4400;--focus:#1f5fbf;--radius:12px;--shadow:0 1px 2px rgba(43,42,40,.06),0 4px 16px rgba(43,42,40,.05)}
@media (prefers-color-scheme: dark){:root:not([data-theme=light]){--bg:#171717;--card:#1d1d1b;--ink:#f5f5f5;--muted:#b9bcbf;--line:#3a3a38;--soft:#262624;--brand:#6ab436;--brand-hover:#5eb132;--brand-ink:#1b1c1c;--brand-text:#8fd162;--nav:#0f0f0f;--footer:#0f0f0f;--ok:#7fd6a2;--ok-bg:#1f3328;--warn:#f2c14e;--warn-bg:#3a3018;--bad:#ff8a80;--bad-bg:#3b1f1c;--demo:#3d3418;--demo-ink:#f7e3a1;--focus:#8ab4ff;--shadow:none}}
:root[data-theme=dark]{--bg:#171717;--card:#1d1d1b;--ink:#f5f5f5;--muted:#b9bcbf;--line:#3a3a38;--soft:#262624;--brand:#6ab436;--brand-hover:#5eb132;--brand-ink:#1b1c1c;--brand-text:#8fd162;--nav:#0f0f0f;--footer:#0f0f0f;--ok:#7fd6a2;--ok-bg:#1f3328;--warn:#f2c14e;--warn-bg:#3a3018;--bad:#ff8a80;--bad-bg:#3b1f1c;--demo:#3d3418;--demo-ink:#f7e3a1;--focus:#8ab4ff;--shadow:none}
*{box-sizing:border-box}body{margin:0;font:16px/1.55 Poppins,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:var(--bg);color:var(--ink);-webkit-text-size-adjust:100%}
h1{font-size:clamp(24px,4vw,32px);line-height:1.2;margin:8px 0 12px;letter-spacing:-.01em}h2{font-size:20px;line-height:1.3;margin:24px 0 10px}h3{font-size:17px;line-height:1.35;margin:4px 0 6px}
a{color:var(--brand-text);text-decoration-color:var(--brand);text-underline-offset:3px}a:hover{text-decoration-thickness:2px}
:focus-visible{outline:3px solid var(--focus);outline-offset:2px;border-radius:4px}
.skip{position:absolute;left:-9999px;top:0}.skip:focus{left:16px;top:8px;z-index:20;background:var(--card);padding:8px 12px;border-radius:8px}
.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
main{max-width:1120px;margin:0 auto;padding:16px 16px 32px}
header.top{background:var(--card);border-bottom:1px solid var(--line)}
header.top .in{max-width:1120px;margin:0 auto;padding:10px 16px;display:flex;flex-wrap:wrap;gap:10px 20px;align-items:center}
.logo{display:inline-flex;align-items:center;gap:10px;color:var(--ink);text-decoration:none}.logo img{height:40px;width:auto;display:block}.logo small{font-size:13px;font-weight:500;color:var(--muted);border-left:1px solid var(--line);padding-left:10px}
@media (prefers-color-scheme: dark){:root:not([data-theme=light]) .logo img{background:#fff;border-radius:6px;padding:3px 6px}}:root[data-theme=dark] .logo img{background:#fff;border-radius:6px;padding:3px 6px}
.catbar{background:var(--nav);color:#fff}.catbar .in{max-width:1120px;margin:0 auto;padding:0 16px;display:flex;gap:2px 22px;flex-wrap:wrap;font-size:15px}.catbar a{color:#fff;text-decoration:none;padding:10px 0;border-bottom:3px solid transparent;font-weight:500}.catbar a:hover,.catbar a[aria-current=page]{border-bottom-color:var(--brand)}
@media (max-width:640px){.catbar .in{flex-wrap:nowrap;overflow-x:auto}.catbar a{white-space:nowrap}}
nav{display:flex;flex-wrap:wrap;gap:4px 14px;align-items:center}nav a{text-decoration:none;color:var(--ink);padding:6px 2px;border-bottom:2px solid transparent}nav a:hover{border-bottom-color:var(--brand)}nav a[aria-current=page]{border-bottom-color:var(--brand);font-weight:600}
.nav-main{margin-left:auto;order:3}@media (max-width:640px){header.top .nav-main{order:1;margin-left:auto}header.top .header-search{order:2;flex-basis:100%;max-width:none}}
.cart-link{display:inline-flex;gap:6px;align-items:center;border:1px solid var(--line);border-radius:999px;padding:6px 12px!important;font-weight:600}
.cart-count{background:var(--brand);color:var(--brand-ink);font-weight:700;border-radius:999px;min-width:22px;padding:0 6px;text-align:center;font-size:13px}
.header-search{flex:1 1 240px;order:2;display:flex;gap:6px;max-width:420px}.header-search input{flex:1}
.subnav{background:var(--nav);color:#fff}.subnav a{color:#fff;text-decoration:none;border-bottom:3px solid transparent}.subnav a:hover,.subnav a[aria-current=page]{border-bottom-color:var(--brand);font-weight:600}.subnav .in{max-width:1120px;margin:0 auto;padding:0 16px;display:flex;gap:4px 18px;flex-wrap:wrap;font-size:15px}
.subnav a{padding:10px 0;white-space:nowrap}@media (max-width:640px){.subnav .in{flex-wrap:nowrap;overflow-x:auto}}
.link-quiet{color:var(--muted);font-size:14px;text-decoration:underline;text-underline-offset:3px}
.demo{background:var(--demo);color:var(--demo-ink);padding:8px 16px;font-size:14px}.demo .in{max-width:1120px;margin:0 auto;display:flex;flex-wrap:wrap;gap:6px 16px;align-items:center;justify-content:space-between}
.demo a{color:inherit;font-weight:600}.modes{display:flex;gap:4px;flex-wrap:wrap;align-items:center}.modes a{padding:2px 10px;border-radius:999px;border:1px solid currentColor;text-decoration:none}.modes a[aria-current=page]{background:var(--demo-ink);color:var(--demo)}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,230px),1fr));gap:16px}
.card{background:var(--card);border:1px solid var(--line);border-radius:var(--radius);padding:16px;box-shadow:var(--shadow)}
.card > :first-child{margin-top:0}.card > :last-child{margin-bottom:0}
.stack > * + *{margin-top:16px}
.price{font-size:20px;font-weight:700;font-variant-numeric:tabular-nums}.muted{color:var(--muted)}.small{font-size:14px}
button,.btn{background:var(--brand);color:var(--brand-ink);border:1px solid var(--brand);border-radius:10px;padding:10px 18px;font:inherit;font-weight:600;cursor:pointer;text-decoration:none;display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:44px;line-height:1.2;text-align:center}
button:hover,.btn:hover{background:var(--ink);border-color:var(--ink);color:var(--card)}
button.secondary,.btn.secondary{background:transparent;color:var(--ink);border:1px solid var(--line)}button.secondary:hover,.btn.secondary:hover{border-color:var(--ink);background:var(--soft);color:var(--ink)}
button.link{background:none;border:0;color:var(--brand-text);padding:0;min-height:0;font-weight:400;text-decoration:underline}
button[disabled]{opacity:.55;cursor:not-allowed}
.btn.block,button.block{width:100%}
input,select,textarea{font:inherit;padding:10px 12px;border:1px solid #8f887e;border-radius:10px;background:var(--card);color:var(--ink);width:100%;min-height:44px}
label{display:block;margin:14px 0 4px;font-weight:600}label.inline{display:flex;gap:10px;align-items:flex-start;font-weight:400;margin:12px 0}label.inline input{width:20px;height:20px;min-height:0;margin-top:2px;flex:none;accent-color:var(--brand)}
.hint{font-size:14px;color:var(--muted);margin:4px 0 0}
fieldset{border:0;padding:0;margin:0}legend{font-weight:600;margin:14px 0 6px;padding:0}
.choices{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px}
.choice{display:flex;gap:10px;align-items:flex-start;border:1px solid var(--line);border-radius:10px;padding:12px;margin:0;font-weight:400;cursor:pointer;background:var(--card)}
.choice input{width:20px;height:20px;min-height:0;margin-top:2px;accent-color:var(--brand);flex:none}.choice strong{display:block}
.choice:has(input:checked){border-color:var(--brand);box-shadow:0 0 0 1px var(--brand)}
table{width:100%;border-collapse:collapse;background:var(--card)}th,td{text-align:left;padding:8px 10px;border-bottom:1px solid var(--line);vertical-align:top}th{font-size:14px;color:var(--muted);font-weight:600}
.tablewrap{overflow-x:auto;border:1px solid var(--line);border-radius:var(--radius)}.tablewrap table{border:0}
.errors{border:1px solid var(--bad);background:var(--bad-bg);color:var(--bad);border-radius:10px;padding:8px 12px;margin:12px 0}.errors ul{margin:4px 0;padding-left:20px}
.ok{color:var(--ok)}.warn{color:var(--warn)}.bad{color:var(--bad)}
.badge{display:inline-block;padding:1px 9px;border-radius:999px;border:1px solid var(--line);font-size:13px;line-height:1.6;background:var(--card);color:var(--ink);font-weight:500;white-space:nowrap}
.badge.sim{background:var(--demo);color:var(--demo-ink);border-color:transparent}.badge.okb{background:var(--ok-bg);color:var(--ok);border-color:transparent}.badge.warnb{background:var(--warn-bg);color:var(--warn);border-color:transparent}.badge.badb{background:var(--bad-bg);color:var(--bad);border-color:transparent}
.pending{display:inline-block;background:var(--warn-bg);color:var(--warn);border-radius:6px;padding:0 6px;font-size:.92em}
.two{display:grid;grid-template-columns:1fr 1fr;gap:16px}@media (max-width:720px){.two{grid-template-columns:1fr}}
.checkout{display:grid;grid-template-columns:minmax(0,1fr) 340px;gap:24px;align-items:start}.checkout aside{position:sticky;top:12px}
@media (max-width:860px){.checkout{grid-template-columns:1fr}.checkout aside{position:static}}
.summary h2{margin-top:0;font-size:18px}.summary ul{list-style:none;margin:0;padding:0}.summary li{display:flex;justify-content:space-between;gap:12px;padding:6px 0;border-bottom:1px solid var(--line);font-size:15px}
.summary .total{display:flex;justify-content:space-between;font-weight:700;font-size:18px;padding-top:10px}
.lines{list-style:none;margin:0;padding:0}.lines li{display:flex;justify-content:space-between;gap:12px;padding:8px 0;border-bottom:1px solid var(--line)}.lines li.total{font-weight:700;font-size:18px;border-bottom:0}
.steps{list-style:none;display:flex;gap:6px;padding:0;margin:4px 0 16px;flex-wrap:wrap;counter-reset:s}
.steps li{counter-increment:s;display:flex;align-items:center;gap:6px;font-size:14px;color:var(--muted);padding:4px 10px 4px 4px;border-radius:999px;background:var(--soft)}
.steps li::before{content:counter(s);display:inline-grid;place-items:center;width:24px;height:24px;border-radius:999px;border:1px solid var(--line);background:var(--card);font-weight:700}
.steps li.done{color:var(--ink)}.steps li.done::before{content:"✓";background:var(--brand);color:var(--brand-ink);border-color:transparent}
.steps li[aria-current=step]{color:var(--ink);font-weight:700;background:var(--card);box-shadow:0 0 0 1px var(--brand)}.steps li[aria-current=step]::before{background:var(--brand);color:var(--brand-ink);border-color:var(--brand)}
footer{margin-top:40px;padding:28px 16px;font-size:14px;color:#e6e6e6;background:var(--footer)}footer a{color:#fff;text-decoration-color:var(--brand)}footer h2{color:#fff!important}footer .pending{background:#3a3014;color:#f2d27a}
footer .in{max-width:1120px;margin:0 auto;display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,260px),1fr));gap:16px}footer h2{font-size:15px;margin:0 0 6px;color:var(--ink)}footer ul{list-style:none;margin:0;padding:0}footer li{margin:4px 0}
.tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,200px),1fr));gap:12px;margin:12px 0}.tile{padding:14px}.kpi{font-size:28px;font-weight:700;font-variant-numeric:tabular-nums;line-height:1.2;margin:2px 0}
.grid-wide{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,420px),1fr));gap:16px;margin-top:16px}
.row{display:flex;flex-wrap:wrap;gap:8px;margin:8px 0;align-items:center}.demo-panel{border-color:var(--brand)}
.bar-row{display:grid;grid-template-columns:minmax(120px,40%) 1fr 32px;gap:8px;align-items:center;margin:6px 0;font-size:14px}.bar-track{background:var(--line);border-radius:4px;height:12px;overflow:hidden}.bar{display:block;height:100%;background:var(--brand);border-radius:0 4px 4px 0}
.price{color:var(--ink)}.bar-value{text-align:right;font-variant-numeric:tabular-nums}
td,th{font-variant-numeric:tabular-nums}
.product{display:flex;flex-direction:column;gap:6px;padding:12px}.product h3{font-size:16px}.product h3 a{color:var(--ink);text-decoration:none}.product h3 a:hover{text-decoration:underline}
.product .meta{font-size:13px;color:var(--muted);display:flex;flex-wrap:wrap;gap:4px}
.product .buy{margin-top:auto;display:flex;gap:8px;align-items:end}.product .buy input{width:72px;flex:none}.product .buy button{flex:1}
.product-img{display:block;width:100%;aspect-ratio:4/3;height:auto;object-fit:contain;background:#fff;border-radius:8px}.product-img.large{max-width:420px;aspect-ratio:1/1}
.avail{font-size:13px;display:flex;align-items:center;gap:6px}.avail::before{content:"";width:8px;height:8px;border-radius:99px;background:currentColor;flex:none}
.filters{display:grid;grid-template-columns:repeat(2,minmax(0,1fr)) auto;max-width:720px;gap:10px;align-items:end;margin:12px 0 4px}
.filters label{margin:0 0 4px;font-size:14px}
@media (max-width:560px){.filters{grid-template-columns:1fr 1fr}.filters > div:last-child{grid-column:1/-1}}
.chips{display:flex;gap:6px;flex-wrap:wrap;margin:10px 0}.chips a{border:1px solid var(--line);border-radius:999px;padding:6px 14px;text-decoration:none;color:var(--ink);background:var(--card);font-size:15px}.chips a[aria-current=true]{background:var(--brand);color:var(--brand-ink);border-color:var(--brand);font-weight:600}
.filters-catalog{grid-template-columns:minmax(0,1fr) minmax(0,1.3fr) minmax(0,1fr) auto;max-width:920px}
.range{border:0;padding:0;margin:0;display:grid;grid-template-columns:1fr auto 1fr;gap:6px;align-items:center;min-width:0}.range legend{font-size:14px;font-weight:500;margin:0 0 4px;padding:0}
@media (max-width:760px){.filters-catalog{grid-template-columns:1fr 1fr}.filters-catalog .range{grid-column:1/-1}}
.active-filters{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:8px 0}
.fchip{display:inline-flex;gap:6px;align-items:center;border:1px solid var(--brand);background:var(--card);color:var(--ink);border-radius:999px;padding:3px 12px;font-size:14px;text-decoration:none}.fchip:hover{background:var(--bg)}.fchip span{font-weight:700}
.price-kind{margin-top:6px}
.added-toast{position:sticky;top:8px;z-index:20;display:flex;flex-wrap:wrap;gap:10px 16px;align-items:center;justify-content:space-between;background:var(--card);border:1px solid var(--brand);border-left:6px solid var(--brand);border-radius:12px;padding:12px 16px;margin:12px 0;box-shadow:0 6px 20px rgba(0,0,0,.12)}
.added-toast p{margin:0;min-width:0}.added-toast .actions{display:flex;gap:8px;flex-wrap:wrap}
@media (max-width:560px){.added-toast .actions{width:100%}.added-toast .actions .btn{flex:1}}
.back-link{margin:4px 0 8px;font-weight:600}.back-link a{text-decoration:none;display:inline-flex;align-items:center;min-height:44px}.back-link a:hover{text-decoration:underline}
.buy-box{display:flex;flex-wrap:wrap;gap:8px;align-items:end}
.pay-box{border:2px solid var(--brand);border-radius:12px;padding:12px 14px;margin:16px 0 8px;background:var(--card)}.pay-box .kv{margin:0 0 10px;grid-template-columns:max-content 1fr!important;gap:2px 12px}.pay-box .seller-line{margin:0 0 10px}
.seller-line{margin:0 0 8px;font-size:16px;line-height:1.4}.seller-line strong{color:var(--ink)}
@media (max-width:560px){.pay-box{margin-left:-6px;margin-right:-6px}.seller-line{font-size:15px}}
[id^="p-"]{scroll-margin-top:120px}
.filters-admin{display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:10px;align-items:end;margin:12px 0 4px}.filters-admin label{margin:0 0 4px;font-size:14px}
.spark{display:inline-flex;align-items:flex-end;gap:2px;height:28px}.spark i{display:block;width:6px;background:var(--brand);border-radius:2px 2px 0 0}
.notice{background:var(--demo);color:var(--demo-ink);border-radius:10px;padding:10px 14px}
.success{background:var(--ok-bg);color:var(--ok);border-radius:10px;padding:10px 14px;margin:12px 0}
.status{display:flex;gap:14px;align-items:flex-start}.spinner{width:28px;height:28px;border-radius:999px;border:3px solid var(--line);border-top-color:var(--brand);animation:spin 1s linear infinite;flex:none;margin-top:4px}
@keyframes spin{to{transform:rotate(360deg)}}@media (prefers-reduced-motion:reduce){.spinner{animation:none}}
.empty{text-align:center;padding:32px 16px}
.page-head{display:flex;flex-wrap:wrap;gap:8px 16px;align-items:baseline;justify-content:space-between}
dl.kv{display:grid;grid-template-columns:max-content 1fr;gap:4px 14px;margin:0}dl.kv dt{color:var(--muted)}dl.kv dd{margin:0}
@media (max-width:520px){dl.kv{grid-template-columns:1fr}dl.kv dd{margin-bottom:6px}}
details>summary{cursor:pointer;font-weight:600}
pre{white-space:pre-wrap;word-break:break-word;background:var(--card);border:1px solid var(--line);border-radius:8px;padding:12px;font-size:13px}
${OFFER_ALERT_CSS}`;

export interface LayoutOpts {
  title: string;
  demo: boolean;
  cartCount?: number;
  section?: 'tienda' | 'comercio' | 'admin';
  refreshSeconds?: number;
  /** Buscador del catálogo prellenado (solo tienda). */
  query?: string;
  /** Sección activa del menú interno (por defecto, el título). */
  nav?: string;
}

/** Valor de configuración: los "PENDIENTE..." se muestran como dato a completar, nunca como dato real. */
export function cfg(value: string): Raw {
  if (/^PENDIENTE/i.test(value)) {
    const what = value.replace(/^PENDIENTE:?\s*/i, '');
    return html`<span class="pending">A completar antes de operar${what ? html`: ${what}` : ''}</span>`;
  }
  return html`${value}`;
}

/** Identidad de CanCat: logo oficial (src/web/assets/cancat-logo.svg) y Poppins, la tipografía de cancat.com.ar. */
const LOGO_IMG = `<img src="data:image/svg+xml;base64,${(typeof Buffer !== 'undefined' ? Buffer.from(CANCAT_LOGO_SVG, 'utf8').toString('base64') : btoa(unescape(encodeURIComponent(CANCAT_LOGO_SVG))))}" alt="CanCat" width="139" height="40">`;
export const FONT_LINKS = '<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Poppins:wght@400;500;700&display=swap">';

const ADMIN_NAV: [string, string][] = [
  ['/admin', 'Tablero'], ['/admin/pedidos', 'Pedidos'], ['/admin/incidencias', 'Incidencias'], ['/admin/comercios', 'Comercios'], ['/admin/origenes', 'Origen'], ['/admin/referentes', 'Referentes'], ['/admin/atencion', 'Atención'],
  ['/admin/arrepentimientos', 'Arrepentimientos'], ['/admin/correos', 'Correos'], ['/admin/config', 'Asignación'], ['/admin/motivos', 'Motivos'],
  ['/admin/prospectos', 'Prospectos'], ['/admin/integraciones', 'Integraciones'],
];

function demoBar(section: LayoutOpts['section']): string {
  const mode = section ?? 'tienda';
  const link = (href: string, key: string, label: string) => `<a href="${href}"${mode === key ? ' aria-current="page"' : ''}>${label}</a>`;
  return `<div class="demo" role="note"><div class="in"><span><strong>DEMO:</strong> comercios, pagos y datos ficticios. No se procesan compras ni dinero reales.</span>
<nav class="modes" aria-label="Vista de la demo"><span>Ver como:</span>${link('/', 'tienda', 'Comprador')}${link('/comercio', 'comercio', 'Comercio')}${link('/admin', 'admin', 'CanCat')}</nav></div></div>`;
}

export function layout(opts: LayoutOpts, body: Raw): string {
  const section = opts.section ?? 'tienda';
  let header: string;
  if (section === 'admin') {
    const sub = ADMIN_NAV.map(([href, label]) => `<a href="${href}"${(opts.nav ?? opts.title) === label ? ' aria-current="page"' : ''}>${label}</a>`).join('');
    header = `<header class="top"><div class="in"><a class="logo" href="/admin">${LOGO_IMG}<small>Panel interno</small></a></div></header>
<nav class="subnav" aria-label="Secciones del panel"><div class="in">${sub}</div></nav>`;
  } else if (section === 'comercio') {
    header = `<header class="top"><div class="in"><a class="logo" href="/comercio">${LOGO_IMG}<small>Portal de comercios</small></a>
<nav class="nav-main" aria-label="Portal"><a href="/comercio/panel">Mi panel</a><a href="/comercio/inventario">Inventario</a><a href="/comercio">Cambiar de comercio</a></nav></div></header>`;
  } else {
    const count = opts.cartCount ?? 0;
    header = `<header class="top"><div class="in"><a class="logo" href="/" aria-label="CanCat, ir al catálogo">${LOGO_IMG}</a>
<form class="header-search" role="search" method="get" action="/"><label class="sr-only" for="hq">Buscar productos</label><input id="hq" type="search" name="q" placeholder="Buscar productos" value="${h(opts.query ?? '')}"><button class="secondary" aria-label="Buscar">Buscar</button></form>
<nav class="nav-main" aria-label="Tienda"><a href="/">Catálogo</a><a href="/ayuda">Ayuda</a>
<a class="cart-link" href="/carrito">Carrito <span class="cart-count" aria-label="${count} unidades">${count}</span></a></nav>
</div></header>
<nav class="catbar" aria-label="Categorías"><div class="in"><a href="/">Todos los productos</a><a href="/?especie=perro">Perros</a><a href="/?especie=gato">Gatos</a><a href="/legales/como-funciona">Cómo comprar</a><a href="/ayuda">Atención al cliente</a></div></nav>`;
  }
  const buyerFooter = section === 'tienda';
  return `<!doctype html><html lang="es-AR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${opts.refreshSeconds ? `<meta http-equiv="refresh" content="${opts.refreshSeconds}">` : ''}
<title>${h(opts.title)} · ${h(STORE_CONFIG.brand)}</title>${FONT_LINKS}<style>${CSS}</style></head><body>
<a class="skip" href="#contenido">Saltar al contenido</a>
${opts.demo ? demoBar(section) : ''}
${header}
<main id="contenido">${body}</main>
${buyerFooter ? `<footer><div class="in">
<div><h2>Atención al cliente CanCat</h2><ul><li><a href="/ayuda">Consultas y reclamos</a></li><li>Correo: ${cfg(STORE_CONFIG.support.email)}</li><li>Horario: ${cfg(STORE_CONFIG.support.hours)}</li><li><a href="/arrepentimiento">Botón de arrepentimiento</a></li></ul></div>
<div><h2>Comprar en ${h(STORE_CONFIG.brand)}</h2><p style="margin:0">Envío a domicilio o retiro en local. <a href="/legales/como-funciona">Cómo comprar</a></p></div>
<div><h2>Legales</h2><ul><li><a href="/legales/terminos">Términos y condiciones</a></li><li><a href="/legales/privacidad">Privacidad</a></li><li><a href="/legales/cambios-y-devoluciones">Envíos, cambios y devoluciones</a></li><li><a href="${h(STORE_CONFIG.consumerAgencyUrl)}" rel="noopener" target="_blank">Defensa de las y los consumidores</a></li></ul>
<p class="small" style="margin:8px 0 0">Operador: ${cfg(STORE_CONFIG.operator.legalName)} · CUIT ${cfg(STORE_CONFIG.operator.cuit)} · ${cfg(STORE_CONFIG.operator.address)}</p></div>
</div></footer>` : ''}
</body></html>`;
}

/** Pasos del checkout. current: 1 Productos, 2 Entrega, 3 Revisión y datos, 4 Cierre. */
export function steps(current: 1 | 2 | 3 | 4): Raw {
  const names = ['Productos', 'Entrega', 'Revisión y datos', 'Cierre'];
  return html`<ol class="steps" aria-label="Pasos de la compra">${names.map((n, i) => {
    const k = i + 1;
    return k < current ? html`<li class="done"><span class="sr-only">Completado: </span>${n}</li>`
      : k === current ? html`<li aria-current="step">${n}</li>` : html`<li>${n}</li>`;
  })}</ol>`;
}

export function errorsBox(errors?: string[]): Raw {
  if (!errors?.length) return raw('');
  return html`<div class="errors" role="alert"><ul>${errors.map((e) => html`<li>${e}</li>`)}</ul></div>`;
}

export function fmtDate(iso?: string | null): string {
  if (!iso) return '-';
  return new Date(iso).toLocaleString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', dateStyle: 'short', timeStyle: 'short' });
}
