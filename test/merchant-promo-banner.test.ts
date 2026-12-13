import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { setup, get } from './helpers.js';
import { all } from '../src/db/index.js';
import { merchantOrderView } from '../src/services/orders.js';
import { createApp } from '../src/web/app.js';

function cookieFrom(res: request.Response, name: string) {
  const c = ([] as string[]).concat(res.headers['set-cookie'] ?? []).find((x) => x.startsWith(`${name}=`));
  return c?.split(';')[0];
}

/** Pedido completo por HTTP: checkout, alerta al comercio, aceptación y pago con o sin consentimiento. */
async function orderWithConsent(ctx: any, app: any, consent: boolean, email: string) {
  const add = await request(app).post('/carrito/agregar').type('form').send({ productId: 'p-silica-lavanda-38', quantity: 1 });
  const co = await request(app).post('/checkout').set('Cookie', cookieFrom(add, 'cart')!).type('form').send({ deliveryMethod: 'envio', postalCode: 'B1623XYZ' });
  const orderUrl = co.headers.location as string;
  const orderId = get<any>(ctx.db, 'SELECT id FROM orders ORDER BY created_at DESC, rowid DESC LIMIT 1').id;
  const att = get<any>(ctx.db, "SELECT * FROM assignment_attempts WHERE order_id = ? AND outcome = 'pendiente'", orderId);
  const mc = cookieFrom(await request(app).post('/comercio/entrar').type('form').send({ id: att.merchant_id }), 'merchant')!;

  // La alerta de nueva oferta sigue llegando, con sonido, y el panel trae aceptar/rechazar.
  const st = JSON.parse((await request(app).get('/comercio/ofertas/estado').set('Cookie', mc)).text);
  expect(st.ofertas.map((o: any) => o.id)).toContain(String(att.id));
  expect(st.sonido).toBe(true);
  const panel = await request(app).get('/comercio/panel').set('Cookie', mc);
  expect(panel.text).toMatch(/id="offer-alert-root"[^>]*data-sound="1"/);
  expect(panel.text).toMatch(new RegExp(`id="oferta-${att.id}"`));
  expect(panel.text).toMatch(/value="aceptar"/);
  expect(panel.text).toMatch(/>Rechazar<\/button>/);

  await request(app).post(`/comercio/ofertas/${att.id}`).set('Cookie', mc).type('form').send({ decision: 'aceptar' });
  const [path, qs] = orderUrl.split('?');
  const pay = await request(app).post(`${path}/pagar`).type('form').send({
    t: new URLSearchParams(qs).get('t')!, termsAccepted: '1', fullName: 'Ana Prueba', email, phone: '1155550000',
    streetAddress: 'Calle Falsa 123', privacyAcknowledged: '1', ...(consent ? { marketingConsent: '1' } : {}),
  });
  expect(pay.status).toBe(303);
  return { orderId, merchantId: att.merchant_id as string, mc };
}

describe('panel Comercio sin cartel de promociones', () => {
  for (const consent of [true, false]) {
    it(`pedido ${consent ? 'con' : 'sin'} consentimiento: el comercio opera igual y no ve ni recibe email ni consentimiento`, async () => {
      const ctx = setup();
      const app = createApp(ctx, { adminToken: 'x' });
      const email = consent ? 'con-consent@ejemplo.invalid' : 'sin-consent@ejemplo.invalid';
      const { orderId, merchantId, mc } = await orderWithConsent(ctx, app, consent, email);

      // Lo que recibe el navegador del comercio.
      const detail = await request(app).get(`/comercio/pedidos/${orderId}`).set('Cookie', mc);
      expect(detail.status).toBe(200);
      for (const body of [detail.text, (await request(app).get('/comercio/panel').set('Cookie', mc)).text,
        (await request(app).get('/comercio/ofertas/estado').set('Cookie', mc)).text]) {
        expect(body).not.toContain(email);
        expect(body).not.toMatch(/promociones|consentimiento|marketing|correo del comprador/i);
      }
      // Los datos de la vista del comercio no traen email ni consentimiento.
      const v = merchantOrderView(ctx, merchantId, orderId)!;
      expect(Object.keys(v.buyer).sort()).toEqual(['address_notes', 'document_number', 'full_name', 'phone', 'street_address']);
      expect(JSON.stringify(v)).not.toMatch(/marketing|consent|@ejemplo/);
      const disclosed = get<any>(ctx.db, 'SELECT fields FROM buyer_data_disclosures WHERE order_id = ?', orderId).fields;
      expect(disclosed).not.toMatch(/email|marketing/);

      // Sigue pudiendo operar: contacto operativo, domicilio, entrega y factura.
      expect(detail.text).toMatch(/Ana Prueba/);
      expect(detail.text).toMatch(/Teléfono: 1155550000/);
      expect(detail.text).toMatch(/Domicilio: Calle Falsa 123/);
      expect(detail.text).toMatch(/Marcar enviado/);
      expect(detail.text).toMatch(/Informar factura/);
      const sent = await request(app).post(`/comercio/pedidos/${orderId}/estado`).set('Cookie', mc).type('form').send({ action: 'enviado' });
      expect(sent.status).toBe(303);
      expect(get<any>(ctx.db, 'SELECT status FROM orders WHERE id = ?', orderId).status).toBe('enviado');

      // CanCat conserva el registro: email, consentimiento con fecha y evento.
      const b = get<any>(ctx.db, 'SELECT email, marketing_consent, marketing_consent_at FROM order_buyers WHERE order_id = ?', orderId);
      expect(b.email).toBe(email);
      expect(b.marketing_consent).toBe(consent ? 1 : 0);
      expect(!!b.marketing_consent_at).toBe(consent);
      const ev = all<any>(ctx.db, "SELECT data_json AS data FROM order_events WHERE order_id = ? AND type = 'datos_comprador_cargados'", orderId);
      expect(ev).toHaveLength(1);
      expect(JSON.parse(ev[0].data).consentimiento_marketing).toBe(consent);
    });
  }
});
