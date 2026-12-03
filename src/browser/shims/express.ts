/**
 * Mini-reemplazo de Express para correr las mismas rutas dentro del navegador.
 * Soporta lo que usa la app: Router, get/post/use, parámetros :x, query, body urlencoded,
 * cookies vía encabezado, res.send/redirect/status/setHeader/append/locals y manejo de errores.
 */
type Handler = (req: any, res: any, next: (err?: any) => void) => any;
interface Layer { method: string | null; path: string; prefix: boolean; handlers: Handler[]; }

function match(layer: Layer, path: string): { params: Record<string, string>; rest: string } | null {
  const lp = layer.path.replace(/\/$/, '');
  const pp = path.split('?')[0];
  const lparts = lp.split('/').filter(Boolean);
  const pparts = pp.split('/').filter(Boolean);
  if (layer.prefix ? pparts.length < lparts.length : pparts.length !== lparts.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < lparts.length; i++) {
    if (lparts[i].startsWith(':')) params[lparts[i].slice(1)] = decodeURIComponent(pparts[i]);
    else if (lparts[i] !== pparts[i]) return null;
  }
  return { params, rest: '/' + pparts.slice(lparts.length).join('/') };
}

export class RouterImpl {
  stack: Layer[] = [];
  private add(method: string | null, prefix: boolean, args: any[]) {
    const path = typeof args[0] === 'string' ? args.shift() : '/';
    const handlers = args.map((h: any) => (h instanceof RouterImpl ? h.handle.bind(h) : h));
    this.stack.push({ method, path, prefix, handlers });
    return this;
  }
  use(...a: any[]) { return this.add(null, true, a); }
  get(...a: any[]) { return this.add('GET', false, a); }
  post(...a: any[]) { return this.add('POST', false, a); }
  disable() {}

  /** Ejecuta la pila con la semántica de Express (incluye middleware de error de 4 argumentos). */
  handle(req: any, res: any, done: (err?: any) => void) {
    const baseUrl = req.url;
    let i = 0;
    const next = (err?: any): any => {
      if (res.finished) return;
      const layer = this.stack[i++];
      if (!layer) { req.url = baseUrl; return done(err); }
      if (layer.method && layer.method !== req.method) return next(err);
      const m = match(layer, req.url);
      if (!m) return next(err);
      let j = 0;
      const runHandlers = (e?: any): any => {
        const h = layer.handlers[j++];
        if (!h) return next(e);
        const isErr = h.length === 4;
        if (e && !isErr) return runHandlers(e);
        if (!e && isErr) return runHandlers();
        req.params = { ...req.params, ...m.params };
        const prevUrl = req.url;
        if (layer.prefix) req.url = m.rest;
        try {
          const out = isErr ? (h as any)(e, req, res, runHandlers) : h(req, res, (x?: any) => { req.url = prevUrl; runHandlers(x); });
          if (out && typeof out.catch === 'function') out.catch((x: any) => { req.url = prevUrl; runHandlers(x); });
        } catch (x) {
          req.url = prevUrl;
          runHandlers(x);
        }
      };
      runHandlers(err);
    };
    next();
  }
}

export function Router() {
  return new RouterImpl();
}

function express() {
  return new RouterImpl();
}
express.urlencoded = () => (_req: any, _res: any, next: any) => next();
express.Router = Router;
export default express;
export type Request = any;
export type Response = any;
export type NextFunction = any;

export interface SimResponse { status: number; html: string; location?: string; cookies: string[] }

/** Atiende un pedido simulado y resuelve cuando la ruta responde. */
export function dispatch(app: RouterImpl, method: string, url: string, body: Record<string, string>, cookie: string): Promise<SimResponse> {
  return new Promise((resolve) => {
    const [path, qs] = url.split('?');
    const query = Object.fromEntries(new URLSearchParams(qs ?? ''));
    const out: SimResponse = { status: 200, html: '', cookies: [] };
    const res: any = {
      locals: {},
      finished: false,
      status(n: number) { out.status = n; return res; },
      setHeader() { return res; },
      append(name: string, v: string) { if (name.toLowerCase() === 'set-cookie') out.cookies.push(v); return res; },
      send(html: string) { if (res.finished) return; res.finished = true; out.html = html; resolve(out); },
      redirect(a: any, b?: string) { if (res.finished) return; res.finished = true; out.status = typeof a === 'number' ? a : 302; out.location = typeof a === 'number' ? b : a; resolve(out); },
    };
    const req: any = { method, url: path, originalUrl: url, query, body, params: {}, headers: { cookie } };
    app.handle(req, res, (err?: any) => {
      if (!res.finished) { console.error(err); res.status(err ? 500 : 404).send(`<p>${err ? 'Error' : 'No encontrado'}</p>`); }
    });
  });
}
