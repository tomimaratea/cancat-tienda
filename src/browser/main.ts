/**
 * Demo navegable: la misma aplicación (rutas, servicios y base SQLite) corriendo dentro del
 * navegador. Dos paneles: lo que ve el comprador y lo que ven CanCat (tablero) o el comercio.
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

const STORE_KEY = 'cancat-demo-v3'; // v3: cierre de demo como "demo completada"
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

// ---------- Paneles ----------

class Pane {
  path: string;
  cookies = new Map<string, string>();
  history: string[] = [];
  timer: any;
  constructor(public el: HTMLElement, public home: string) {
    this.path = home;
    el.addEventListener('click', (e) => this.onClick(e));
    el.addEventListener('submit', (e) => this.onSubmit(e));
  }
  cookieHeader() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }
  async request(method: string, url: string, body: Record<string, string> = {}, push = true) {
    clearTimeout(this.timer);
    let res = await dispatch(app, method, url, body, this.cookieHeader());
    let hops = 0;
    while (true) {
      for (const c of res.cookies) {
        const [kv] = c.split(';');
        const i = kv.indexOf('=');
        this.cookies.set(kv.slice(0, i), kv.slice(i + 1));
      }
      if (!res.location || hops++ > 5) break;
      url = res.location;
      res = await dispatch(app, 'GET', url, {}, this.cookieHeader());
    }
    if (push && url !== this.path) this.history.push(this.path);
    this.path = url;
    this.render(res.html);
    if (method === 'POST') {
      save();
      for (const p of panes) if (p !== this) p.refresh();
    }
  }
  refresh() {
    return this.request('GET', this.path, {}, false);
  }
  back() {
    const prev = this.history.pop();
    if (prev) this.request('GET', prev, {}, false);
  }
  render(html: string) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const refresh = doc.querySelector('meta[http-equiv="refresh"]');
    doc.querySelectorAll('.demo').forEach((n) => n.remove()); // el aviso de demo ya está en la barra superior
    this.el.querySelector('.pane-body')!.innerHTML = doc.body.innerHTML;
    this.el.querySelector('.pane-url')!.textContent = this.path.replace(/\?t=[^&]+/, '?t=…');
    this.el.querySelector('.pane-body')!.scrollTop = 0;
    if (refresh) {
      const secs = Number(refresh.getAttribute('content')) || 5;
      this.timer = setTimeout(() => this.refresh(), secs * 1000);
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
    if (href.startsWith('/')) {
      e.preventDefault();
      this.request('GET', href);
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
    if (method === 'GET') this.request('GET', `${action}?${new URLSearchParams(body)}`);
    else this.request('POST', action, body);
  }
}

const panes: Pane[] = [];
function status(t: string) {
  const s = document.getElementById('boot-status');
  if (s) s.textContent = t;
}

async function start(fresh = false) {
  status('Cargando base de datos de la demo…');
  await boot(fresh);
  document.getElementById('boot')!.hidden = true;
  if (!panes.length) {
    panes.push(new Pane(document.getElementById('pane-left')!, '/'));
    panes.push(new Pane(document.getElementById('pane-right')!, '/admin'));
    document.querySelectorAll<HTMLButtonElement>('[data-go]').forEach((b) =>
      b.addEventListener('click', () => {
        const pane = panes[Number(b.dataset.pane)];
        pane.request('GET', b.dataset.go!);
        document.body.dataset.view = b.dataset.pane;
      }),
    );
    document.querySelectorAll<HTMLButtonElement>('[data-back]').forEach((b) =>
      b.addEventListener('click', () => panes[Number(b.dataset.back)].back()),
    );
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
        panes.forEach((p) => p.refresh());
      }
    }, 20_000);
  } else {
    panes.forEach((p) => { p.cookies.clear(); p.history = []; p.path = p.home; });
  }
  panes.forEach((p) => p.refresh());
}

const style = document.createElement('style');
style.textContent = CSS.replace(/(^|\})\s*body\{/g, '$1.pane-body{').replace(/main\{/g, '.pane-body main{');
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
