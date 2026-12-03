import express, { NextFunction, Request, Response } from 'express';
import { Ctx } from '../context.js';
import { adminRoutes } from './routes/admin.js';
import { careRoutes } from './routes/care.js';
import { merchantRoutes } from './routes/merchant.js';
import { storeRoutes } from './routes/store.js';
import { html, layout } from './html.js';

export function createApp(ctx: Ctx, opts: { adminToken?: string; openAdmin?: boolean } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.urlencoded({ extended: false, limit: '64kb' }));
  app.use((_req, res, next) => {
    // Los enlaces de seguimiento llevan un token: no filtrarlo por Referer.
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    next();
  });
  app.use('/', careRoutes(ctx));
  app.use('/comercio', merchantRoutes(ctx));
  app.use('/admin', adminRoutes(ctx, opts.adminToken, opts.openAdmin));
  app.use('/', storeRoutes(ctx));
  app.use((_req, res) => {
    res.status(404).send(layout({ title: 'No encontrado', demo: ctx.demoMode }, html`<h1>Página no encontrada</h1><p><a href="/">Volver a la tienda</a></p>`));
  });
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error(err);
    res.status(500).send(layout({ title: 'Error', demo: ctx.demoMode }, html`<h1>Ocurrió un error</h1><p>No se confirmó ninguna operación. Probá de nuevo o escribinos desde <a href="/ayuda">Atención al cliente</a>.</p>`));
  });
  return app;
}
