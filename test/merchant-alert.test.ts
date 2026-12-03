import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { setup, placeOrder, pendingAttempt, get } from './helpers.js';
import { createApp } from '../src/web/app.js';

async function loginMerchant(app: any, id: string) {
  const login = await request(app).post('/comercio/entrar').type('form').send({ id });
  return ([] as string[]).concat(login.headers['set-cookie']).find((c) => c.startsWith('merchant='))!.split(';')[0];
}

describe('aviso de pedido nuevo al comercio', () => {
  it('el estado de ofertas trae solo zona, modalidad y productos, y el panel trae el aviso', async () => {
    const ctx = setup();
    const app = createApp(ctx, { adminToken: 'x' });
    const { id } = await placeOrder(ctx);
    const a = pendingAttempt(ctx, id);
    const mc = await loginMerchant(app, a.merchant_id);
    const st = await request(app).get('/comercio/ofertas/estado').set('Cookie', mc);
    expect(st.headers['content-type']).toMatch(/json/);
    const body = JSON.parse(st.text);
    expect(body.ofertas).toHaveLength(1);
    expect(body.ofertas[0]).toMatchObject({ id: String(a.id), cp: '1623', modo: 'envio' });
    expect(body.ofertas[0].items[0].cantidad).toBe(2);
    expect(st.text).not.toMatch(/@|Calle|Compradora/); // nada del comprador
    expect(body.estilo).toBe('cartel');
    expect(body.sonido).toBe(true);

    const panel = await request(app).get('/comercio/panel').set('Cookie', mc);
    expect(panel.text).toMatch(/id="offer-alert-root"[^>]*data-style="cartel"[^>]*data-sound="1"/);
    expect(panel.text).toMatch(/<script data-run>/);
    expect(panel.text).toMatch(new RegExp(`id="oferta-${a.id}"`));
    expect(panel.text).toMatch(/Probar aviso/);
    // También avisa desde el inventario.
    expect((await request(app).get('/comercio/inventario').set('Cookie', mc)).text).toMatch(/offer-alert-root/);
    // Sin sesión de comercio no hay estado.
    expect((await request(app).get('/comercio/ofertas/estado')).status).toBe(303);
    // Otro comercio no ve esta oferta.
    const other = get<any>(ctx.db, "SELECT id FROM merchants WHERE id != ? AND is_operator = 0 LIMIT 1", a.merchant_id).id;
    const mc2 = await loginMerchant(app, other);
    expect(JSON.parse((await request(app).get('/comercio/ofertas/estado').set('Cookie', mc2)).text).ofertas).toHaveLength(0);
  });

  it('el comercio elige cartel o aviso en una esquina, con o sin sonido', async () => {
    const ctx = setup();
    const app = createApp(ctx, { adminToken: 'x' });
    const mc = await loginMerchant(app, 'm-demo-escobar');
    await request(app).post('/comercio/avisos').set('Cookie', mc).type('form').send({ style: 'popup' });
    let m = get<any>(ctx.db, "SELECT alert_style, alert_sound FROM merchants WHERE id = 'm-demo-escobar'");
    expect(m).toEqual({ alert_style: 'popup', alert_sound: 0 });
    const panel = await request(app).get('/comercio/panel').set('Cookie', mc);
    expect(panel.text).toMatch(/data-style="popup" data-sound="0"/);
    await request(app).post('/comercio/avisos').set('Cookie', mc).type('form').send({ style: 'cualquiera', sound: '1' });
    m = get<any>(ctx.db, "SELECT alert_style, alert_sound FROM merchants WHERE id = 'm-demo-escobar'");
    expect(m).toEqual({ alert_style: 'cartel', alert_sound: 1 });
  });
});
