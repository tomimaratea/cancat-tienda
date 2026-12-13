import { describe, it, expect, onTestFinished } from 'vitest';
import { STORE_CONFIG } from '../src/config/defaults.js';
import request from 'supertest';
import { setup, get } from './helpers.js';
import { DemoPaymentGateway } from '../src/integrations/payments.js';
import { createApp } from '../src/web/app.js';

function cookieFrom(res: request.Response, name: string) {
  const c = ([] as string[]).concat(res.headers['set-cookie'] ?? []).find((x) => x.startsWith(`${name}=`));
  return c?.split(';')[0];
}

describe('web', () => {
  it('recorrido completo por HTTP: catálogo, carrito, checkout, comercio acepta, revisión con vendedor, pago', async () => {
    const ctx = setup();
    const app = createApp(ctx, { adminToken: 'token-de-prueba' });
    const home = await request(app).get('/');
    expect(home.text).toMatch(/Botón de arrepentimiento/);
    expect(home.text).toMatch(/DEMO/);

    const add = await request(app).post('/carrito/agregar').type('form').send({ productId: 'p-silica-lavanda-38', quantity: 1 });
    const cart = cookieFrom(add, 'cart')!;
    const form = await request(app).get('/checkout').set('Cookie', cart);
    // Paso de entrega: solo modalidad y CP, sin datos personales.
    expect(form.text).toMatch(/name="postalCode"/);
    expect(form.text).not.toMatch(/name="(fullName|email|phone|streetAddress|documentNumber)"/);
    const co = await request(app).post('/checkout').set('Cookie', cart).type('form').send({ deliveryMethod: 'envio', postalCode: 'B1623XYZ' });
    expect(co.status).toBe(303);
    const orderUrl = co.headers.location as string;
    const waiting = await request(app).get(orderUrl);
    expect(waiting.text).toMatch(/Estamos confirmando tu pedido con un comercio de tu zona que puede cumplirlo/);
    expect(waiting.text).not.toMatch(/preparando tu pedido|más cercano/i);
    expect(waiting.text).toMatch(/menos de 5 minutos/);
    expect(get<any>(ctx.db, 'SELECT COUNT(*) n FROM order_buyers').n).toBe(0);
    expect(waiting.text).not.toMatch(/Pet Shop Demo|Mascotería|Veterinaria/); // el cliente no ve candidatos

    const att = get<any>(ctx.db, "SELECT * FROM assignment_attempts WHERE outcome = 'pendiente'");
    const login = await request(app).post('/comercio/entrar').type('form').send({ id: att.merchant_id });
    const mc = cookieFrom(login, 'merchant')!;
    const panel = await request(app).get('/comercio/panel').set('Cookie', mc);
    expect(panel.text).toMatch(/CP 1623/);
    expect(panel.text).not.toMatch(/Ana Prueba|ana@ejemplo|Calle Falsa/);
    await request(app).post(`/comercio/ofertas/${att.id}`).set('Cookie', mc).type('form').send({ decision: 'aceptar' });

    const review = await request(app).get(orderUrl);
    expect(review.text).toMatch(/Tu pedido está listo para confirmar/);
    expect(review.text).toMatch(/Vende y factura: .*CUIT/);
    expect(review.text).toMatch(/name="fullName"/);
    expect(review.text).toMatch(/name="streetAddress"/);
    expect(review.text).toMatch(/FICTICIO - DEMO/);
    expect(review.text).toMatch(/Precio final/);
    expect(review.text).toMatch(/Envío a domicilio/);
    expect(review.text).toMatch(/arrepentimiento/);
    // Junto al botón de pago: quién vende y factura, quién atiende, precio final, envío, modalidad y plazo.
    const box = review.text.slice(review.text.indexOf('class="pay-box"'), review.text.indexOf('</button>', review.text.indexOf('class="pay-box"')));
    expect(box).toMatch(/Vende y factura: [^<]+<\/strong> · Atención del pedido: CanCat/);
    expect(box).toMatch(/Precio final/);
    expect(box).toMatch(/Envío<\/dt>/);
    expect(box).toMatch(/Modalidad<\/dt><dd>Envío a domicilio/);
    expect(box).toMatch(/Plazo<\/dt>/);
    expect(box).toMatch(/<button/);

    const [path, qs] = orderUrl.split('?');
    const t = new URLSearchParams(qs).get('t')!;
    const missing = await request(app).post(`${path}/pagar`).type('form').send({ t, termsAccepted: '1' });
    expect(missing.text).toMatch(/Ingresá tu nombre/);
    const pay = await request(app).post(`${path}/pagar`).type('form').send({
      t, termsAccepted: '1', fullName: 'Ana Prueba', email: 'ana@ejemplo.invalid', phone: '1155550000', streetAddress: 'Calle Falsa 123', privacyAcknowledged: '1',
    });
    expect(pay.status).toBe(303);
    const done = await request(app).get(orderUrl);
    expect(done.text).toMatch(/Compra confirmada/);
    expect(done.text).toMatch(/Vende y factura: [^<]+<\/strong> · Atención del pedido: CanCat/);

    const orderId = get<any>(ctx.db, 'SELECT id FROM orders').id;
    const detail = await request(app).get(`/comercio/pedidos/${orderId}`).set('Cookie', mc);
    expect(detail.text).toMatch(/Ana Prueba/);
    expect(detail.text).not.toMatch(/ana@ejemplo/);
    expect((await request(app).get('/comercio/panel').set('Cookie', mc)).text).not.toMatch(/ana@ejemplo/);
    expect(detail.text).not.toMatch(/promociones|correo del comprador/i);
  });

  it('en modo demo la pantalla final dice "demo completada" y nunca "compra confirmada"', async () => {
    const ctx = setup({ payments: new DemoPaymentGateway() });
    const app = createApp(ctx, { adminToken: 'token-de-prueba' });
    const add = await request(app).post('/carrito/agregar').type('form').send({ productId: 'p-silica-lavanda-38', quantity: 1 });
    const co = await request(app).post('/checkout').set('Cookie', cookieFrom(add, 'cart')!).type('form').send({ deliveryMethod: 'envio', postalCode: 'B1623XYZ' });
    const orderUrl = co.headers.location as string;
    const att = get<any>(ctx.db, "SELECT * FROM assignment_attempts WHERE outcome = 'pendiente'");
    const mc = cookieFrom(await request(app).post('/comercio/entrar').type('form').send({ id: att.merchant_id }), 'merchant')!;
    await request(app).post(`/comercio/ofertas/${att.id}`).set('Cookie', mc).type('form').send({ decision: 'aceptar' });
    const [path, qs] = orderUrl.split('?');
    const review = await request(app).get(orderUrl);
    expect(review.text).toMatch(/Completar demo \(no es una compra\)/);
    expect(review.text).not.toMatch(/Pagar|Pago procesado/);
    await request(app).post(`${path}/pagar`).type('form').send({
      t: new URLSearchParams(qs).get('t')!, termsAccepted: '1', fullName: 'Ana Prueba', email: 'ana@ejemplo.invalid', phone: '1155550000', streetAddress: 'Calle Falsa 123', privacyAcknowledged: '1',
    });
    const done = await request(app).get(orderUrl);
    expect(done.text).toMatch(/Demo completada: esto no es una compra/);
    expect(done.text).toMatch(/no se descontó stock/);
    expect(done.text).not.toMatch(/Compra confirmada/i);
    const orderId = get<any>(ctx.db, 'SELECT id FROM orders').id;
    const detail = await request(app).get(`/comercio/pedidos/${orderId}`).set('Cookie', mc);
    expect(detail.text).toMatch(/Recorrido de demostración \(simulado\)/);
    expect(detail.text).not.toMatch(/Informar factura/);
  });

  it('catálogo: busca, filtra por mascota y categoría y ordena por precio sin inventar datos', async () => {
    const ctx = setup();
    const app = createApp(ctx);
    const gatos = await request(app).get('/?especie=gato');
    expect(gatos.text).toContain('Piedra Silica Lavanda 3,8 lts');
    expect(gatos.text).not.toContain('Paños Premium x 7');
    const busq = await request(app).get('/?q=' + encodeURIComponent('bentonita'));
    expect(busq.text).toContain('Piedra Bentonita Lavanda');
    expect(busq.text).toMatch(/1 producto\b/);
    const vacio = await request(app).get('/?q=zzzz');
    expect(vacio.text).toMatch(/No hay productos que coincidan/);
    const cat = await request(app).get('/?categoria=' + encodeURIComponent('Piedras sílicas') + '&orden=precio_asc');
    const i1 = cat.text.indexOf('Piedra Silica Clásica'), i2 = cat.text.indexOf('Piedra Silica Lavanda');
    expect(i1).toBeGreaterThan(0);
    expect(i1).toBeLessThan(i2); // 11.500 antes que 12.500
    expect(cat.text).not.toContain('Paños Premium');
  });

  it('sin comercio: lo dice en pantalla, no confirma y no ofrece aviso por correo sin proveedor verificado', async () => {
    const ctx = setup();
    const app = createApp(ctx);
    const add = await request(app).post('/carrito/agregar').type('form').send({ productId: 'p-silica-lavanda-38', quantity: 1 });
    const co = await request(app).post('/checkout').set('Cookie', cookieFrom(add, 'cart')!).type('form').send({ deliveryMethod: 'envio', postalCode: '9410' });
    const page = await request(app).get(co.headers.location as string);
    expect(page.text).toMatch(/El pedido no se concretó/);
    expect(page.text).toMatch(/No se realizó ningún cargo y la compra no se confirmó/);
    expect(page.text).toMatch(/no está disponible/);
    expect(page.text).not.toMatch(/name="email"/);
    const [path, qs] = (co.headers.location as string).split('?');
    await request(app).post(`${path}/avisarme`).type('form').send({ t: new URLSearchParams(qs).get('t')!, email: 'ana@ejemplo.invalid' });
    expect(get<any>(ctx.db, 'SELECT COUNT(*) n FROM alternative_notice_requests').n).toBe(0);
    expect(get<any>(ctx.db, 'SELECT COUNT(*) n FROM emails').n).toBe(0);
  });

  it('token inválido no muestra el pedido', async () => {
    const ctx = setup();
    const app = createApp(ctx);
    const r = await request(app).get('/pedido/CC-XXXX?t=nope');
    expect(r.status).toBe(404);
  });

  it('botón de arrepentimiento sin registro', async () => {
    const ctx = setup();
    const app = createApp(ctx);
    const r = await request(app).post('/arrepentimiento').type('form').send({ fullName: 'Ana', email: 'ana@ejemplo.invalid' });
    expect(r.text).toMatch(/ARR-[A-Z0-9]{8}/);
  });

  it('admin exige token', async () => {
    const ctx = setup();
    expect((await request(createApp(ctx)).get('/admin')).status).toBe(503);
    const app = createApp(ctx, { adminToken: 'token-de-prueba' });
    expect((await request(app).get('/admin')).headers.location).toBe('/admin/entrar');
    const bad = await request(app).post('/admin/entrar').type('form').send({ token: 'otro' });
    expect(cookieFrom(bad, 'admin')).toBeUndefined();
    const ok = await request(app).post('/admin/entrar').type('form').send({ token: 'token-de-prueba' });
    const c = cookieFrom(ok, 'admin')!;
    expect((await request(app).get('/admin/integraciones').set('Cookie', c)).text).toMatch(/PENDIENTE|Simulación/);
  });

  it('escapa HTML ingresado por usuarios', async () => {
    const ctx = setup();
    const app = createApp(ctx);
    const r = await request(app).post('/ayuda').type('form').send({ kind: 'consulta', fullName: '<script>x</script>', email: 'mal', message: '' });
    expect(r.text).not.toMatch(/<script>x<\/script>/);
  });

  it('el catálogo muestra productos de CanCat con foto y aclara que los precios son de referencia', async () => {
    const ctx = setup();
    const app = createApp(ctx);
    const home = await request(app).get('/');
    expect(home.text).toContain('Piedra Silica Lavanda 3,8 lts');
    expect(home.text).toMatch(/<img class="product-img" src="data:image\/webp;base64,/);
    expect(home.text).toMatch(/precios son de referencia/);
    const rows = ctx.db.prepare("SELECT sku, image_url, source_url FROM products").all() as any[];
    expect(rows.length).toBe(18);
    for (const r of rows) {
      expect(r.sku).toMatch(/^CANCAT-/);
      expect(r.image_url).toMatch(/^data:image\/webp;base64,/);
      expect(r.source_url).toMatch(/^https:\/\/www\.cancat\.com\.ar\/producto\//);
    }
  });

  it('agregar al carrito te deja en la misma página y "Comprar ahora" compra solo ese producto', async () => {
    const ctx = setup();
    const app = createApp(ctx, { adminToken: 'token-de-prueba' });
    const home = await request(app).get('/?especie=gato&precio_max=20000');
    expect(home.text).toContain('name="volver" value="/?especie=gato&amp;precio_max=20000"');
    const add = await request(app).post('/carrito/agregar').type('form')
      .send({ productId: 'p-silica-lavanda-38', quantity: 2, volver: '/?especie=gato&precio_max=20000' });
    expect(add.status).toBe(303);
    expect(add.headers.location).toBe('/?especie=gato&precio_max=20000&agregado=p-silica-lavanda-38#p-p-silica-lavanda-38');
    const cart = cookieFrom(add, 'cart')!;
    const back = await request(app).get(add.headers.location.split('#')[0]).set('Cookie', cart);
    expect(back.text).toContain('Agregaste Piedra Silica Lavanda');
    expect(back.text).toContain('2 en el carrito');
    expect(back.text).toContain('href="/checkout">Continuar compra');
    // Sin cookie de carrito, no se muestra el aviso.
    expect((await request(app).get(add.headers.location.split('#')[0])).text).not.toContain('Agregaste');

    const prod = await request(app).get('/producto/p-silica-lavanda-38');
    expect(prod.text).toContain('Comprar ahora');
    const buy = await request(app).post('/carrito/agregar').set('Cookie', cart).type('form')
      .send({ productId: 'p-silica-lavanda-38', quantity: 1, comprar: '1', volver: '/producto/p-silica-lavanda-38' });
    expect(buy.headers.location).toBe('/checkout?directo=1');
    const direct = cookieFrom(buy, 'directo')!;
    expect(cookieFrom(buy, 'cart')).toBeUndefined(); // el carrito no se toca
    const both = `${cart}; ${direct}`;
    const co = await request(app).get('/checkout?directo=1').set('Cookie', both);
    expect(co.text).toContain('Comprás solo este producto');
    expect(co.text).toContain('1 × Piedra Silica Lavanda');
    expect(co.text).toContain('name="directo" value="1"');
    const made = await request(app).post('/checkout').set('Cookie', both).type('form').send({ directo: '1', deliveryMethod: 'envio', postalCode: 'B1623XYZ' });
    expect(made.status).toBe(303);
    const items = get<any>(ctx.db, 'SELECT SUM(quantity) q FROM order_items');
    expect(items.q).toBe(1); // solo el producto de "Comprar ahora", no las 2 unidades del carrito
    const still = await request(app).get('/carrito').set('Cookie', cart);
    expect(still.text).toMatch(/value="2"/); // el carrito sigue con lo que tenía

    for (const evil of ['//evil.example', 'https://evil.example', 'javascript:alert(1)', '/carrito']) {
      const r = await request(app).post('/carrito/agregar').set('Cookie', cart).type('form').send({ productId: 'p-silica-lavanda-38', quantity: 1, volver: evil });
      expect(r.headers.location.startsWith('/?agregado=')).toBe(true);
    }
  });

  it('el carrito tiene "Seguir comprando" que vuelve al catálogo con los filtros', async () => {
    const ctx = setup();
    const app = createApp(ctx, { adminToken: 'token-de-prueba' });
    const home = await request(app).get('/?especie=gato&orden=precio_asc');
    const seguir = cookieFrom(home, 'seguir')!;
    const add = await request(app).post('/carrito/agregar').type('form').send({ productId: 'p-silica-lavanda-38', quantity: 1 });
    const cart = await request(app).get('/carrito').set('Cookie', `${cookieFrom(add, 'cart')}; ${seguir}`);
    expect(cart.text).toContain('href="/?especie=gato&amp;orden=precio_asc">← Seguir comprando');
    const evil = await request(app).get('/carrito').set('Cookie', 'seguir=%2F%2Fevil.example');
    expect(evil.text).toContain('href="/">← Seguir comprando');
  });

  it('demo: por defecto el pedido espera la respuesta del comercio', async () => {
    const ctx = setup({ payments: new DemoPaymentGateway() });
    const app = createApp(ctx, { adminToken: 'token-de-prueba' });
    const add = await request(app).post('/carrito/agregar').type('form').send({ productId: 'p-silica-lavanda-38', quantity: 1 });
    const co = await request(app).post('/checkout').set('Cookie', cookieFrom(add, 'cart')!).type('form').send({ deliveryMethod: 'envio', postalCode: 'B1623XYZ' });
    ctx.clock.advanceMinutes(1);
    const page = await request(app).get(co.headers.location as string);
    expect(page.text).toMatch(/Estamos confirmando tu pedido/);
    expect(page.text).toMatch(/el pedido espera que un comercio lo acepte/);
  });

  it('demo: con la aceptación automática activada, el comercio ficticio acepta solo', async () => {
    const prev = STORE_CONFIG.demoAutoAcceptSeconds;
    (STORE_CONFIG as any).demoAutoAcceptSeconds = 3;
    onTestFinished(() => { (STORE_CONFIG as any).demoAutoAcceptSeconds = prev; });
    const ctx = setup({ payments: new DemoPaymentGateway() });
    const app = createApp(ctx, { adminToken: 'token-de-prueba' });
    const add = await request(app).post('/carrito/agregar').type('form').send({ productId: 'p-silica-lavanda-38', quantity: 1 });
    const co = await request(app).post('/checkout').set('Cookie', cookieFrom(add, 'cart')!).type('form').send({ deliveryMethod: 'envio', postalCode: 'B1623XYZ' });
    const orderUrl = co.headers.location as string;
    const first = await request(app).get(orderUrl);
    expect(first.text).toMatch(/Estamos confirmando tu pedido/);
    ctx.clock.advanceMinutes(0.2);
    const next = await request(app).get(orderUrl);
    expect(next.text).toMatch(/Tu pedido está listo para confirmar/);
    const ev = get<any>(ctx.db, "SELECT * FROM order_events WHERE type = 'aceptacion_automatica_demo'");
    expect(JSON.parse(ev.data_json).simulado).toBe(true);
  });
});

