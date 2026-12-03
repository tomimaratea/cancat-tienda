/**
 * Aviso de pedido nuevo para el comercio (estilo apps de delivery).
 *
 * Es JavaScript plano que se inserta en las páginas del portal de comercios. Cada pocos segundos
 * consulta /comercio/ofertas/estado y, si entró una oferta que el comercio todavía no vio, la
 * muestra según lo que eligió el comercio:
 *  - "cartel": cartel grande en el medio de la pantalla que interrumpe lo que esté haciendo;
 *  - "popup": aviso en una esquina que no bloquea la pantalla.
 * Con el sonido activado suena hasta que lo atiende. Los navegadores no dejan sonar sin un
 * toque previo en la página: por eso hay un botón "Activar sonido" cuando hace falta.
 *
 * En la demo navegable no hay red: la shell define window.cancatGet para consultar el servidor
 * simulado. Fuera de la demo se usa fetch.
 */
export const OFFER_ALERT_JS = String.raw`(function () {
  var root = document.getElementById('offer-alert-root');
  if (!root) return;
  var W = window;
  if (W.__cancatOfferTimer) clearInterval(W.__cancatOfferTimer);
  if (W.__cancatRing) { clearInterval(W.__cancatRing); W.__cancatRing = null; }
  var style = root.getAttribute('data-style') || 'cartel';
  var sound = root.getAttribute('data-sound') === '1';
  var interval = Number(root.getAttribute('data-interval')) || 5000;
  var seenKey = 'cancat-ofertas-vistas-' + (root.getAttribute('data-merchant') || '');
  var seen = {};
  try { seen = JSON.parse(localStorage.getItem(seenKey) || '{}') || {}; } catch (e) { seen = {}; }
  var saveSeen = function () { try { localStorage.setItem(seenKey, JSON.stringify(seen)); } catch (e) { /* opcional */ } };
  var get = W.cancatGet || function (u) { return fetch(u, { credentials: 'same-origin', headers: { Accept: 'application/json' } }).then(function (r) { return r.text(); }); };
  var baseTitle = document.title;

  // ---- Sonido (Web Audio, sin archivos) ----
  var ctx = W.__cancatAudio || null;
  function audio() {
    if (!ctx) { var A = W.AudioContext || W.webkitAudioContext; if (!A) return null; ctx = W.__cancatAudio = new A(); }
    return ctx;
  }
  function beep() {
    var a = audio(); if (!a || a.state !== 'running') return false;
    [0, 0.25, 0.5].forEach(function (t, i) {
      var o = a.createOscillator(), g = a.createGain();
      o.type = 'square'; o.frequency.value = i === 2 ? 1320 : 880;
      g.gain.setValueAtTime(0.0001, a.currentTime + t);
      g.gain.exponentialRampToValueAtTime(0.25, a.currentTime + t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, a.currentTime + t + 0.2);
      o.connect(g); g.connect(a.destination); o.start(a.currentTime + t); o.stop(a.currentTime + t + 0.22);
    });
    return true;
  }
  function unlock() { var a = audio(); if (a && a.state !== 'running') a.resume(); }
  function soundBlocked() { var a = audio(); return sound && (!a || a.state !== 'running'); }
  function ring() {
    if (!sound) return;
    if (W.__cancatRing) return;
    beep();
    W.__cancatRing = setInterval(beep, 3000);
    var ua = navigator.userActivation; if (navigator.vibrate && ua && ua.hasBeenActive) { try { navigator.vibrate([300, 150, 300]); } catch (e) { /* opcional */ } }
  }
  function stopRing() { if (W.__cancatRing) { clearInterval(W.__cancatRing); W.__cancatRing = null; } document.title = baseTitle; }

  // ---- Avisos ----
  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function mins(deadline) { var ms = Date.parse(deadline) - Date.now(); if (!(ms > 0)) return 'Ya venció'; var s = Math.round(ms / 1000); return 'Tenés ' + Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0') + ' para responder'; }
  function close(ids) { ids.forEach(function (id) { seen[id] = 1; }); saveSeen(); stopRing(); var n = root.querySelector('.offer-alert'); if (n) n.remove(); }
  function show(offers, test) {
    var old = root.querySelector('.offer-alert'); if (old) old.remove();
    var o = offers[0];
    var box = el('div', 'offer-alert ' + (style === 'popup' ? 'is-popup' : 'is-cartel'));
    box.setAttribute('role', style === 'popup' ? 'status' : 'alertdialog');
    box.setAttribute('aria-live', 'assertive');
    var card = el('div', 'offer-alert-card');
    card.appendChild(el('p', 'offer-alert-kicker', test ? 'Prueba del aviso' : (offers.length > 1 ? offers.length + ' pedidos nuevos' : '¡Nuevo pedido!')));
    card.appendChild(el('p', 'offer-alert-zone', (o.modo === 'envio' ? 'Envío a domicilio' : 'Retiro en el local') + ' · CP ' + o.cp + (o.localidad ? ' ' + o.localidad : '')));
    var ul = el('ul', 'offer-alert-items');
    o.items.forEach(function (i) { ul.appendChild(el('li', null, i.cantidad + ' × ' + i.nombre)); });
    card.appendChild(ul);
    var cd = el('p', 'offer-alert-timer', mins(o.vence));
    card.appendChild(cd);
    var t = setInterval(function () { if (!document.contains(cd)) return clearInterval(t); cd.textContent = mins(o.vence); }, 1000);
    var actions = el('div', 'offer-alert-actions');
    var ids = offers.map(function (x) { return x.id; });
    if (!test) {
      var f = document.createElement('form'); f.method = 'post'; f.action = '/comercio/ofertas/' + o.id;
      var hid = document.createElement('input'); hid.type = 'hidden'; hid.name = 'decision'; hid.value = 'aceptar'; f.appendChild(hid);
      var b = el('button', null, 'Aceptar pedido');
      f.appendChild(b); f.addEventListener('submit', function () { ids.forEach(function (id) { seen[id] = 1; }); saveSeen(); stopRing(); b.disabled = true; b.textContent = 'Aceptando…'; });
      actions.appendChild(f);
      var v = el('a', 'btn secondary', 'Ver detalle'); v.href = '/comercio/panel#oferta-' + o.id;
      v.addEventListener('click', function () { close(ids); });
      actions.appendChild(v);
    }
    var x = el('button', 'secondary', test ? 'Cerrar' : 'Después'); x.type = 'button';
    x.addEventListener('click', function () { close(ids); });
    actions.appendChild(x);
    card.appendChild(actions);
    if (soundBlocked()) {
      var s = el('button', 'link offer-alert-sound', 'Activar sonido');
      s.type = 'button';
      s.addEventListener('click', function () { unlock(); setTimeout(function () { beep(); s.remove(); }, 50); });
      card.appendChild(s);
    }
    box.appendChild(card);
    root.appendChild(box);
    document.title = '(' + offers.length + ') Nuevo pedido · ' + baseTitle;
    if (style !== 'popup') { var first = box.querySelector('button'); if (first) first.focus(); }
    ring();
  }

  function poll() {
    if (!document.contains(root)) { clearInterval(W.__cancatOfferTimer); stopRing(); return; }
    // Vista oculta (otra vista de la demo): no avisa ahora; avisa al volver a la vista Comercio.
    if (root.closest('[hidden]')) { stopRing(); return; }
    get('/comercio/ofertas/estado').then(function (txt) {
      var data; try { data = JSON.parse(txt); } catch (e) { return; }
      var pend = data.ofertas || [];
      var ids = {}; pend.forEach(function (p) { ids[p.id] = 1; });
      // Si la oferta ya no está (respondida o vencida), se cierra el aviso.
      var cur = root.querySelector('.offer-alert:not(.is-test)');
      if (cur && !pend.some(function (p) { return !seen[p.id]; })) { cur.remove(); stopRing(); }
      var fresh = pend.filter(function (p) { return !seen[p.id]; });
      if (fresh.length && !root.querySelector('.offer-alert')) show(fresh, false);
    }).catch(function () { /* sin conexión: se reintenta en el próximo ciclo */ });
  }

  document.addEventListener('click', unlock, { once: true, capture: true });
  var test = document.querySelector('[data-offer-alert-test]');
  if (test) test.addEventListener('click', function () {
    unlock();
    setTimeout(function () {
      var form = test.closest('form');
      var st = form && form.querySelector('input[name="style"]:checked');
      if (st) style = st.value;
      var snd = form && form.querySelector('input[name="sound"]');
      if (snd) sound = snd.checked;
      show([{ id: 'prueba', modo: 'envio', cp: '1625', localidad: 'Belén de Escobar', vence: new Date(Date.now() + 120000).toISOString(), items: [{ cantidad: 2, nombre: 'Piedra sílica (ejemplo)' }] }], true);
      var n = root.querySelector('.offer-alert'); if (n) n.classList.add('is-test');
    }, 60);
  });
  poll();
  W.__cancatOfferTimer = setInterval(poll, interval);
})();`;

export const OFFER_ALERT_CSS = `
.offer-alert.is-cartel{position:fixed;inset:0;z-index:1000;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;padding:16px}
.offer-alert.is-cartel .offer-alert-card{max-width:520px;width:100%;border:4px solid var(--brand);animation:offerpulse 1.2s ease-in-out infinite}
.offer-alert.is-popup{position:fixed;right:16px;bottom:16px;z-index:1000;max-width:360px;width:calc(100% - 32px)}
.offer-alert.is-popup .offer-alert-card{border:2px solid var(--brand);box-shadow:0 10px 30px rgba(0,0,0,.25)}
.offer-alert-card{background:var(--card);color:var(--ink);border-radius:16px;padding:18px 20px}
.offer-alert-kicker{font-size:28px;font-weight:800;margin:0 0 6px;color:var(--brand-text)}
.offer-alert.is-popup .offer-alert-kicker{font-size:20px}
.offer-alert-zone{font-weight:600;margin:0 0 6px}.offer-alert-items{margin:0 0 8px;padding-left:20px}
.offer-alert-timer{font-weight:700;margin:0 0 12px}
.offer-alert-actions{display:flex;flex-wrap:wrap;gap:8px}.offer-alert-actions form{margin:0}
.offer-alert-sound{margin-top:10px}
@keyframes offerpulse{0%,100%{box-shadow:0 0 0 0 rgba(94,177,50,.6)}50%{box-shadow:0 0 0 14px rgba(94,177,50,0)}}
@media (prefers-reduced-motion:reduce){.offer-alert.is-cartel .offer-alert-card{animation:none}}
`;
