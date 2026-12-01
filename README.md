# CanCat · Tienda B2C con red de comercios (demo)

Tienda online de CanCat en la que **un comercio asociado concreta cada venta**: CanCat capta la
demanda y administra la experiencia; el sistema asigna automáticamente un pet shop que cubre la
zona, tiene el stock y puede entregar; ese comercio acepta, factura y entrega. El comprador no
elige el comercio, pero ve su identidad legal antes de confirmar la compra.

> **Demo.** Todos los comercios, CUIT, domicilios, historiales y pagos son ficticios y están
> marcados como tales. Pagos, factura, correo, logística y autenticación de comercios quedan
> detrás de interfaces con estado **pendiente**. Ver [docs/revision-legal-y-fiscal.md](docs/revision-legal-y-fiscal.md).

## Cómo correrlo

Requiere Node 22.5 o superior (usa `node:sqlite`).

```bash
npm install
cp .env.example .env              # opcional; ver variables abajo
DEMO_MODE=true PAYMENT_PROVIDER=demo ADMIN_TOKEN=elegí-uno npm start
# http://localhost:3000            tienda
# http://localhost:3000/comercio   portal de comercios (demo, sin contraseña)
# http://localhost:3000/admin      administración (pide ADMIN_TOKEN)
npm test                           # 29 tests
npm run typecheck
```

| Variable | Valores | Efecto |
| --- | --- | --- |
| `DEMO_MODE` | `true` / otro | Carga comercios ficticios, habilita el portal de comercios sin login y el aviso de demo |
| `PAYMENT_PROVIDER` | `pendiente` (por defecto) / `demo` | `pendiente` no cobra y no confirma ventas; `demo` simula pagos sin dinero real |
| `ADMIN_TOKEN` | texto | Sin valor, `/admin` queda deshabilitado |
| `DB_PATH` | ruta | Archivo SQLite (por defecto `./data/cancat.sqlite`) |

## Arquitectura

```
src/
  config/defaults.ts       Pesos y parámetros de asignación (única fuente), datos de tienda y plazo de arrepentimiento
  db/schema.sql            Modelo de datos
  db/seed.ts               Datos de demostración (ficticios)
  domain/states.ts         Estados del pedido, pago y factura + transiciones permitidas
  domain/scoring.ts        Puntaje (función pura, auditable)
  domain/ranking.ts        Elegibilidad y orden de candidatos (función pura)
  services/scores.ts       Métricas objetivas, snapshots de puntaje y versiones de configuración
  services/assignment.ts   Ofertas a comercios, respuestas, vencimientos, reservas de stock
  services/orders.ts       Carrito, pedido, pago, confirmación, portal del comercio, privacidad
  services/customer-care.ts Botón de arrepentimiento, consultas y reclamos, incidentes atribuibles
  integrations/            Interfaces de pagos, correo y verificación de facturas
  web/                     Express + HTML server-side (tienda, comercio, admin, legales)
```

## Recorrido del comprador

1. **Catálogo y carrito** (`/`, `/carrito`).
2. **Datos de entrega** (`/checkout`): CP, domicilio o retiro, contacto, aviso de privacidad y un
   consentimiento **separado y opcional** para publicidad del comercio. No se cobra nada.
3. **Búsqueda de comercio** (estado `buscando_comercio`): la página se actualiza sola. El cliente
   no ve los intentos ni recibe correos por ellos.
4. **Revisión** (estado `aceptado_por_comercio`): vendedor asignado (razón social, CUIT,
   condición de IVA, domicilio, contacto), productos y cantidades, precio final con envío, plazo
   de entrega o retiro, medios de pago, garantía, cambios, arrepentimiento y atención. El stock
   queda reservado durante `reservationMinutes`.
5. **Confirmar y pagar**: se autoriza y captura el pago. **Solo si el procesador lo confirma**,
   el pedido pasa a `confirmado`, se descuenta el stock, se habilita la factura y se envía **un
   único correo** de confirmación (garantizado por `UNIQUE(order_id, kind)`).
6. **Seguimiento**: `enviado` o `listo_para_retiro`, y luego `entregado`. La factura la informa el comercio.

Si ningún comercio puede tomar el pedido, se cancela con `sin_comercio_disponible`, sin cobro y
con un único aviso. Como el pago ocurre **después** de que un comercio aceptó y reservó stock, no
hay cargos por pedidos que nadie puede cumplir. Si el pedido deja de estar disponible entre la
autorización y la captura, se anula la autorización. Las devoluciones de dinero nunca se
simulan: quedan en `devolucion_pendiente`.

## Asignación en el back end

Por cada intento, `offerNext` evalúa todos los comercios y guarda la corrida completa en
`assignment_runs`:

- **Elegibilidad** (cada chequeo queda registrado con su detalle): comercio activo, CP en
  cobertura, dentro del radio, modalidad de entrega, productos y cantidades (stock menos
  reservas), inventario actualizado dentro de `maxInventoryAgeHours`, capacidad diaria, que no
  haya sido intentado antes y puntaje mínimo.
- **Puntaje** (0 a 100, `merchant_score_snapshots` con factores, insumos, fecha y versión de
  configuración):
  - inventario (30 %): confiabilidad del stock declarado y frescura de las actualizaciones;
  - aceptación y plazos (25 %): aceptación dentro del plazo y entregas a tiempo;
  - incumplimientos atribuibles (20 %): cancelaciones, faltantes y reclamos **verificados**;
  - atención y posventa (15 %): derivaciones resueltas dentro del plazo;
  - capacitación y marca (10 %): capacitaciones completadas y auditoría objetiva.

  Los comercios sin historial arrancan en un valor neutro (suavizado bayesiano). **El volumen
  mayorista y el precio de reventa no son insumos**: no existen en `MerchantMetrics` y hay tests
  que lo verifican.
- **Orden**: banda de puntaje (`equivalenceBandPoints`), luego **rotación** (menos pedidos
  aceptados en `rotationWindowDays` y asignación más antigua primero), luego cercanía.
- **Oferta**: se crea un intento con plazo `offerTimeoutMinutes`. El comercio solo ve productos,
  cantidades, CP y modalidad. Puede aceptar (y se verifica y reserva el stock), rechazar o
  marcar sin stock. Si no responde, `processTimeouts` (cada 30 s) lo marca `sin_respuesta` y pasa
  al siguiente, hasta `maxAttempts`.
- **Datos del comprador**: se revelan al comercio asignado recién con la compra confirmada, y
  cada revelación queda en `buyer_data_disclosures`.

Los parámetros se editan en `/admin/config`. Cada cambio crea una versión nueva y los pedidos
conservan la versión con la que se crearon.

## Estados

| Pedido (`orders.status`) | Pago (`payment_status`) | Factura (`invoice_status`) |
| --- | --- | --- |
| recibido · buscando_comercio · aceptado_por_comercio · confirmado · enviado · listo_para_retiro · entregado · cancelado · arrepentimiento_solicitado | no_iniciado · integracion_pendiente · rechazado · autorizado · capturado · anulado · devolucion_pendiente · devuelto | no_corresponde · pendiente_emision_por_comercio · informada_por_comercio |

Las transiciones válidas están en `src/domain/states.ts`, y toda transición deja un evento en `order_events`.

## Atención y arrepentimiento

- `/ayuda`: canal de CanCat para consultas y reclamos. Si hay pedido, se deriva internamente al
  comercio vendedor. Solo los reclamos que una persona marca como procedentes y atribuibles
  afectan el puntaje.
- `/arrepentimiento`: botón visible en todas las páginas, sin registro. Genera un código
  `ARR-XXXXXXXX` y registra una estimación del plazo legal (10 días corridos, configurable)
  **sin rechazar nunca automáticamente**.
