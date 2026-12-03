/**
 * Demo navegable: la misma aplicación (rutas, servicios y base SQLite) corriendo dentro del
 * navegador. Una vista a la vez, elegida con el selector "Ver como": Comprador (la tienda,
 * vista inicial), Comercio (portal) o CanCat (panel interno). Cada vista recuerda su página.
 * Todo es ficticio; el estado se guarda solo en este navegador.
 */
import initSqlJs from 'sql.js/dist/sql-wasm.js';
import { setSqlJs, DatabaseSync } from './shims/sqlite.js';
import { dispatch, RouterImpl } from './shims/express.js';
import { migrate } from '../db/index.js';
import { makeCtx, DemoClock, Ctx } from '../context.js';
import { seedDemo } from '../db/seed.js';
import { DemoPaymentGateway } from '../integrations/payments.js';
import { SimulatedLogisticsProvider } from '../integrations/logistics.js';
import { simulateScenario } from '../services/simulation.js';
import { processTimeouts } from '../services/assignment.js';
import { createApp } from '../web/app.js';
import { CSS } from '../web/html.js';
import { CANCAT_LOGO_SVG } from '../web/brand-logo.js';

const STORE_KEY = 'cancat-demo-v6'; // v6: CanCat como respaldo de última instancia
let ctx: Ctx & { clock: DemoClock };
let app: RouterImpl;

function b64ToBytes(b64: string) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function bytesToB64(b: Uint8Array) {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

function save() {
  try {
    const db = ctx.db as unknown as DatabaseSync;
    localStorage.setItem(STORE_KEY, JSON.stringify({ db: bytesToB64(db.export()), offset: ctx.clock.offsetMs }));
  } catch { /* sin almacenamiento: la demo funciona igual, sin recordar el estado */ }
}
function load(): { db: Uint8Array; offset: number } | null {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return null;
    const j = JSON.parse(raw);
    return { db: b64ToBytes(j.db), offset: j.offset };
  } catch {
    return null;
  }
}

async function boot(fresh: boolean) {
  const saved = fresh ? null : load();
  const db = migrate(new DatabaseSync(':memory:', saved?.db) as any);
  const clock = new DemoClock();
  ctx = makeCtx(db, { clock, payments: new DemoPaymentGateway(), logistics: new SimulatedLogisticsProvider(), demoMode: true }) as any;
  if (saved) clock.offsetMs = saved.offset;
  if (seedDemo(ctx)) {
    status('Generando historial simulado de 14 días…');
    await simulateScenario(ctx, 30, 14, 2026);
  }
  app = createApp(ctx, { openAdmin: true }) as any;
  save();
}

// ---------- Vistas ----------

type Mode = 'tienda' | 'comercio' | 'admin';
const HOME: Record<Mode, string> = { tienda: '/', comercio: '/comercio', admin: '/admin' };
const modeOf = (path: string): Mode => (/^\/admin(\/|$|\?)/.test(path) ? 'admin' : /^\/comercio(\/|$|\?)/.test(path) ? 'comercio' : 'tienda');

class Pane {
  path: string;
  cookies = new Map<string, string>();
  history: string[] = [];
  timer: any;
  loaded = false;
  constructor(public mode: Mode, public el: HTMLElement) {
    this.path = HOME[mode];
    el.addEventListener('click', (e) => this.onClick(e));
    el.addEventListener('submit', (e) => this.onSubmit(e));
  }
  get visible() {
    return !this.el.hidden;
  }
  cookieHeader() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }
  async request(method: string, url: string, body: Record<string, string> = {}, push = true) {
    clearTimeout(this.timer);
    // El ancla (#p-...) no viaja al servidor: se usa para ubicar el producto después de pintar.
    let hash = '';
    const cut = (u: string) => { const i = u.indexOf('#'); if (i >= 0) { hash = u.slice(i + 1); return u.slice(0, i); } return u; };
    url = cut(url);
    let res = await dispatch(app, method, url, body, this.cookieHeader());
    let hops = 0;
    while (true) {
      for (const c of res.cookies) {
        const [kv] = c.split(';');
        const i = kv.indexOf('=');
        this.cookies.set(kv.slice(0, i), kv.slice(i + 1));
      }
      if (!res.location || hops++ > 5) break;
      url = cut(res.location);
      res = await dispatch(app, 'GET', url, {}, this.cookieHeader());
    }
    const moved = url !== this.path;
    if (push && moved) this.history.push(this.path);
    this.path = url;
    this.loaded = true;
    this.render(res.html, push && moved && !hash, hash);
    if (method === 'POST') save();
  }
  refresh() {
    return this.request('GET', this.path, {}, false);
  }
  back() {
    const prev = this.history.pop();
    if (prev) this.request('GET', prev, {}, false);
  }
  render(html: string, toTop: boolean, hash = '') {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const refresh = doc.querySelector('meta[http-equiv="refresh"]');
    doc.querySelectorAll('.demo, .skip').forEach((n) => n.remove()); // el aviso y el selector de demo ya están en la barra superior
    const body = this.el.querySelector('.pane-body')!;
    body.innerHTML = doc.body.innerHTML;
    // Scripts propios de la página (aviso de pedido nuevo del comercio): innerHTML no los
    // ejecuta. Consultan al servidor simulado con las cookies de esta vista.
    const scripts = body.querySelectorAll<HTMLScriptElement>('script[data-run]');
    if (scripts.length) {
      (window as any).cancatGet = (u: string) => dispatch(app, 'GET', u, {}, this.cookieHeader()).then((r) => r.html);
      scripts.forEach((old) => {
        const s = document.createElement('script');
        s.textContent = old.textContent;
        old.replaceWith(s);
      });
    }
    if (this.visible) {
      document.title = doc.title || 'Demo tienda CanCat';
      if (toTop) {
        window.scrollTo(0, 0);
        (body.querySelector('h1') as HTMLElement | null)?.setAttribute('tabindex', '-1');
        (body.querySelector('h1') as HTMLElement | null)?.focus({ preventScroll: true });
      }
    }
    if (hash && this.visible) {
      // Producto recién agregado: se queda a la vista y se avisa sin mover la página al carrito.
      const target = body.querySelector(`[id="${globalThis.CSS.escape(hash)}"]`) as HTMLElement | null;
      target?.scrollIntoView({ block: 'center' });
      (body.querySelector('.added-toast') as HTMLElement | null)?.focus?.({ preventScroll: true });
    }
    if (refresh) {
      const secs = Number(refresh.getAttribute('content')) || 5;
      this.timer = setTimeout(() => (this.visible ? this.refresh() : undefined), secs * 1000);
    }
  }
  onClick(e: Event) {
    const a = (e.target as HTMLElement).closest('a');
    if (!a) return;
    const href = a.getAttribute('href') ?? '';
    if (/^https?:/.test(href)) {
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener');
      return;
    }
    if (href.startsWith('#')) return;
    if (href.startsWith('/')) {
      e.preventDefault();
      go(href);
    }
  }
  onSubmit(e: Event) {
    const form = e.target as HTMLFormElement;
    const action = form.getAttribute('action') ?? this.path;
    if (!action.startsWith('/')) return;
    e.preventDefault();
    const sub = (e as SubmitEvent).submitter as HTMLButtonElement | null;
    const fd = new FormData(form, sub ?? undefined);
    const body: Record<string, string> = {};
    fd.forEach((v, k) => (body[k] = String(v)));
    const method = (form.getAttribute('method') ?? 'get').toUpperCase();
    if (method === 'GET') this.request('GET', `${action.split('?')[0]}?${new URLSearchParams(body)}`);
    else this.request('POST', action, body);
  }
}

const panes = {} as Record<Mode, Pane>;
let active: Mode = 'tienda';

/** Cambia de vista. Al volver a una vista se refresca, para que muestre lo que pasó en las otras. */
function setMode(mode: Mode) {
  active = mode;
  for (const m of Object.keys(panes) as Mode[]) panes[m].el.hidden = m !== mode;
  document.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === mode)));
  try { sessionStorage.setItem('cancat-demo-mode', mode); } catch { /* opcional */ }
  window.scrollTo(0, 0);
}

/** Navega a una ruta en la vista que le corresponde (tienda, comercio o CanCat). */
function go(path: string) {
  const mode = modeOf(path);
  if (mode !== active) setMode(mode);
  return panes[mode].request('GET', path);
}

function status(t: string) {
  const s = document.getElementById('boot-status');
  if (s) s.textContent = t;
}

/** El aviso de "agregaste al carrito" queda debajo de la barra de la demo, que es fija en pantallas anchas. */
function trackShellbar() {
  const bar = document.getElementById('shellbar');
  if (!bar) return;
  const set = () => document.documentElement.style.setProperty('--shellbar-h', `${bar.offsetHeight}px`);
  set();
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(set).observe(bar);
}

async function start(fresh = false) {
  trackShellbar();
  status('Cargando base de datos de la demo…');
  await boot(fresh);
  document.getElementById('boot')!.hidden = true;
  if (!panes.tienda) {
    for (const m of ['tienda', 'comercio', 'admin'] as Mode[]) panes[m] = new Pane(m, document.getElementById(`pane-${m}`)!);
    document.querySelectorAll<HTMLButtonElement>('.modes [data-mode]').forEach((b) =>
      b.addEventListener('click', () => {
        const m = b.dataset.mode as Mode;
        setMode(m);
        panes[m].refresh();
      }),
    );
    document.getElementById('back')!.addEventListener('click', () => panes[active].back());
    const reset = document.getElementById('reset') as HTMLButtonElement;
    let armed = false;
    reset.addEventListener('click', async () => {
      if (!armed) {
        armed = true;
        reset.textContent = '¿Seguro? Se borra todo. Clic para confirmar';
        setTimeout(() => { armed = false; reset.textContent = 'Reiniciar demo'; }, 5000);
        return;
      }
      armed = false;
      reset.textContent = 'Reiniciar demo';
      document.getElementById('boot')!.hidden = false;
      await start(true);
    });
    // Reloj de demo: vencimientos automáticos mientras la página está abierta.
    setInterval(async () => {
      const r = await processTimeouts(ctx);
      if (r.expiredOffers || r.expiredReservations || r.shipmentsAdvanced) {
        save();
        panes[active].refresh();
      }
    }, 20_000);
    let initial: Mode = 'tienda';
    try { const m = sessionStorage.getItem('cancat-demo-mode') as Mode | null; if (m && m in HOME) initial = m; } catch { /* opcional */ }
    setMode(initial);
  } else {
    for (const p of Object.values(panes)) { p.cookies.clear(); p.history = []; p.path = HOME[p.mode]; }
  }
  await panes[active].refresh();
}
// Logo oficial en blanco para la barra oscura (mismo trazado, solo cambia el color).
{
  const white = CANCAT_LOGO_SVG.replace(/#1b1c1c/g, '#ffffff').replace(/#6ab436/g, '#ffffff');
  const slot = document.getElementById('shell-logo');
  if (slot) slot.innerHTML = `<img alt="" src="data:image/svg+xml;base64,${btoa(white)}">`;
}

const style = document.createElement('style');
style.textContent = CSS.replace(/(^|\})\s*body\{/g, '$1.pane-body{').replace(/(^|\})\s*main\{/g, '$1.pane-body main{');
document.head.appendChild(style);

initSqlJs({ wasmBinary: b64ToBytes(__WASM_BASE64__) })
  .then((SQL) => {
    setSqlJs(SQL);
    return start();
  })
  .catch((e) => {
    console.error(e);
    status(`No se pudo iniciar la demo: ${e?.message ?? e}`);
  });
