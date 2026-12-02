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
npm test                           # 48 tests
npm run build:demo                 # demo navegable en dist/demo/index.html
npm run typecheck
```

| Variable | Valores | Efecto |
| --- | --- | --- |
| `DEMO_MODE` | `true` / otro | Carga comercios ficticios, habilita el portal de comercios sin login y el aviso de demo |
| `PAYMENT_PROVIDER` | `pendiente` (por defecto) / `demo` | `pendiente` no cobra y no confirma ventas. `demo` (solo con `DEMO_MODE=true`) no autoriza ni captura nada: registra el paso como `simulacion_demo` y cierra el recorrido como `demo_completada` (no es una compra: sin stock consumido ni factura) |
| `ADMIN_TOKEN` | texto | Sin valor, `/admin` queda deshabilitado |
| `DB_PATH` | ruta | Archivo SQLite (por defecto `./data/cancat.sqlite`) |
| `LOGISTICS_PROVIDER` | `pendiente` (por defecto) / `simulada` | Operador logístico para comercios con envío tercerizado |
| `DEMO_SIMULATE` | `true` / otro | Genera 30 pedidos simulados al cargar la demo |

### Demo navegable (sin servidor)

`npm run build:demo` genera `dist/demo/index.html`: la misma app (rutas, servicios y SQLite vía
sql.js/WebAssembly) corriendo en el navegador. Muestra **una vista a la vez**: la tienda es la
vista inicial y el selector "Ver como" de la barra superior cambia a **Comercio** (portal) o
**CanCat** (panel interno); cada vista recuerda su página. Trae 30 pedidos simulados de 14 días y
el simulador en el tablero. El estado queda solo en ese navegador. En el servidor, las mismas
vistas están en `/`, `/comercio` y `/admin`, y en modo demo una franja superior permite saltar
entre ellas.

## Catálogo

Los 18 productos de la demo son de **CanCat**, relevados de su sitio oficial
([cancat.com.ar](https://www.cancat.com.ar)): nombre, código, categoría y foto (miniatura embebida),
en `src/db/catalog-cancat.ts`. Se venden por unidad al público (en el canal mayorista CanCat vende
por caja). **Los precios son de referencia para la demo**: el sitio no publica precios sin ingresar
como cliente mayorista. Hace falta la lista de precios sugeridos al público de CanCat para
reemplazarlos. Si ya tenías una base local, borrá `data/cancat.sqlite` para recargar el catálogo.

Filtros (`src/services/catalog.ts`): búsqueda, mascota, categoría, **rango de precio** y orden se
combinan. Cada filtro activo se puede quitar por separado o limpiar todos, y hay un estado claro sin
resultados. Mientras `STORE_CONFIG.pricesAreReference` sea `true`, los precios se rotulan
"Precio de referencia". La disponibilidad que ve el comprador suma solo inventario de comercios
activos actualizado dentro de `maxInventoryAgeHours`, y nunca se muestra por comercio.

## Zona piloto, cupones y logística

- **Zona:** 15 km alrededor de El Cantón (Escobar). Los comercios adheridos de la demo son
  ficticios. `/admin/prospectos` lista 14 pet shops y veterinarias **reales** relevados de
  OpenStreetMap como *prospectos no adheridos*: no reciben pedidos ni se muestran a compradores.
- **Cupones de origen:** `SANMATIAS`, `ELCANTON`, `PUERTOS` (se aceptan con tildes y espacios), 15 %
  sobre productos. Registran `orders.origin`. **El descuento lo absorbe CanCat** y compensa al
  comercio (`discount_funded_by = 'cancat'`).
- **Motivos de rechazo codificados:** sin stock, producto dañado o vencido, sin
  repartidor/logística, capacidad completa, fuera de horario, no llega a la zona hoy, local
  cerrado, otro, además de "sin respuesta en plazo". Solo los de stock afectan el factor de inventario.
- **Logística:** reparto propio o tercerizado por comercio. El operador va detrás de
  `LogisticsProvider` (pendiente / simulado). Ver [docs/logistica.md](docs/logistica.md).
- **Tablero** (`/admin`): indicadores, comercios con aceptaciones y rechazos por motivo, tiempos
  de respuesta, ventas, entregas a tiempo y reclamos; motivos de no aceptación; origen por cupón;
  recorrido de asignación de cada pedido; reclamos y resoluciones; y simulador con reloj de demo.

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

El checkout muestra 4 pasos: Productos, Entrega, Revisión y datos, Cierre.

1. **Catálogo y carrito** (`/`, `/carrito`): búsqueda, filtro por mascota (perro o gato) y
   categoría, orden por nombre o precio, y disponibilidad según el inventario de los comercios
   activos de la red. "Agregar al carrito" te deja en la misma página (con los filtros y la
   posición) y muestra un aviso con "Continuar compra" y "Ver carrito". En la ficha del producto,
   "Comprar ahora" agrega y va directo al paso de entrega.
2. **Entrega** (`/checkout`): **solo** código postal, envío o retiro y un cupón opcional. No se
   piden datos personales ni se cobra nada.
3. **Búsqueda de comercio** (estado `buscando_comercio`): la página se actualiza sola. Los
   candidatos ven solo productos, cantidades, CP y modalidad. El cliente no ve los intentos ni
   recibe correos por ellos.
4. **Revisión y datos** (estado `aceptado_por_comercio`): vendedor asignado (razón social, CUIT,
   condición de IVA, domicilio, contacto), productos y cantidades, precio final con envío, plazo
   de entrega o retiro, medios de pago, factura, garantía, cambios, arrepentimiento y atención.
   **Recién acá** se piden nombre, correo, teléfono, domicilio (solo si es envío) y DNI/CUIT
   opcional, con el aviso de privacidad y un consentimiento **separado y opcional** para
   publicidad. Los datos los recibe solo el comercio que aceptó (`saveBuyerDetails` rechaza
   cualquier otro estado). El stock queda reservado durante `reservationMinutes`.
5. **Cierre**: con un procesador real se autoriza y captura el pago. **Solo si el
   procesador lo confirma**, el pedido pasa a `confirmado`. Hoy no hay procesador: con
   `pendiente` el pedido queda en `aceptado_por_comercio` con pago `integracion_pendiente` y no
   se confirma. Al confirmar (solo con captura real) se descuenta el stock, se habilita la
   factura y se envía **un único correo** de confirmación (garantizado por `UNIQUE(order_id, kind)`).
   **En la demo** el pedido nunca se confirma: termina en `demo_completada` ("esto no es una
   compra"), con pago `simulacion_demo`, sin descontar stock (la reserva se libera), sin factura
   y con un único correo "[DEMO] ... no es una compra". El envío y los pasos siguientes quedan
   marcados como simulados.
6. **Seguimiento**: `enviado` o `listo_para_retiro`, y luego `entregado`. La factura la informa el comercio.

Si ningún comercio puede tomar el pedido, se cancela con `sin_comercio_disponible` y se informa
**en pantalla**, sin cobro. Como no hay datos personales todavía, no se envía correo. El comprador
puede dejar **opcionalmente** un correo para un único aviso si aparece una alternativa, solo si
hay un proveedor de correo verificado (`Mailer.verified`); hoy no lo hay, así que la pantalla dice
que el aviso no está disponible y no guarda el correo. Ese correo nunca se comparte con comercios. Como el pago ocurre **después** de que un comercio aceptó y reservó stock, no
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
  - incumplimientos atribuibles (20 %): cancelaciones, faltas de entrega, faltantes y reclamos
    con responsable **comercio** (`order_issues`);
  - atención y posventa (15 %): derivaciones resueltas dentro del plazo;
  - capacitación y marca (10 %): capacitaciones completadas y auditoría objetiva.

  Los comercios sin historial arrancan en un valor neutro (suavizado bayesiano). **El volumen
  mayorista y el precio de reventa no son insumos**: no existen en `MerchantMetrics` y hay tests
  que lo verifican.
- **Motivos y responsables**: rechazos, faltantes de stock, ofertas sin respuesta, cancelaciones,
  faltas de entrega, faltantes en la entrega y reclamos usan un catálogo configurable de motivos
  (`issue_reasons`, editable en `/admin/motivos`), cada uno con un responsable por defecto:
  comercio, comprador, CanCat, operador logístico, fuerza mayor o "a determinar". **Solo lo que es
  responsabilidad del comercio cuenta en su puntaje**; un rechazo por causa ajena tampoco cuenta
  como oferta. CanCat reclasifica cada caso con una nota de evidencia (`/admin/incidencias`) y
  queda auditado en `order_events`.
- **Verificación de la entrega**: el comprador ve un código de 4 dígitos en su pedido. Si entrega
  el propio comercio, solo puede marcar "entregado" con ese código (5 errores la bloquean y la
  registra CanCat con evidencia). Si entrega el operador logístico, lo informa su seguimiento. El
  comprador puede confirmar la recepción o informar un problema, que queda "a determinar".
- **Orden**: banda de puntaje (`equivalenceBandPoints`), luego **rotación** (menos pedidos
  aceptados en `rotationWindowDays` y asignación más antigua primero), luego cercanía. A mayor
  puntaje, banda más alta y oferta antes; dentro de la misma banda se reparte. Todo esto pasa
  solo entre comercios elegibles, y el comprador no ve ni elige comercios.
- **Panel interno**: `/admin/pedidos` e `/admin/incidencias` filtran por fecha, estado del pedido
  y de la entrega, comercio, importe y motivo (y en incidencias, por tipo y responsable), con
  filtros activos, limpiar y métricas por motivo, responsable y comercio. La ficha de cada
  comercio muestra puntaje, componentes con su explicación, tendencia, evidencia e historial de
  asignaciones.
- **Oferta**: se crea un intento con plazo `offerTimeoutMinutes`. El comercio solo ve productos,
  cantidades, CP y modalidad. Puede aceptar (y se verifica y reserva el stock), rechazar o
  marcar sin stock. Si no responde, `processTimeouts` (cada 30 s) lo marca `sin_respuesta` y pasa
  al siguiente, hasta `maxAttempts`.
- **Correos de compradores (de CanCat)**: el correo del comprador, el del aviso de alternativa y
  los de consultas y arrepentimiento se guardan en la base SQLite de la aplicación
  (`order_buyers.email`, `alternative_notice_requests.email`, `support_tickets.email`,
  `withdrawal_requests.email`, y el destinatario en `emails`). Solo los ven las vistas de CanCat
  (`/admin`). Ninguna vista ni servicio de comercio los expone: `merchantOrderView` no incluye el
  correo y `buyer_data_disclosures` no lo registra como compartido. Que esa base sea "de CanCat"
  depende de dónde se despliegue: hoy no hay nada desplegado (ver el informe).
- **Datos del comprador**: se revelan al comercio asignado recién con la compra confirmada, y
  cada revelación queda en `buyer_data_disclosures`.

Los parámetros se editan en `/admin/config`. Cada cambio crea una versión nueva y los pedidos
conservan la versión con la que se crearon.

## Estados

| Pedido (`orders.status`) | Pago (`payment_status`) | Factura (`invoice_status`) |
| --- | --- | --- |
| recibido · buscando_comercio · aceptado_por_comercio · confirmado · demo_completada (solo demo) · enviado · listo_para_retiro · entregado · cancelado · arrepentimiento_solicitado | no_iniciado · integracion_pendiente · simulacion_demo (solo demo) · rechazado · autorizado · capturado · anulado · devolucion_pendiente · devuelto | no_corresponde · pendiente_emision_por_comercio · informada_por_comercio |

Las transiciones válidas están en `src/domain/states.ts`, y toda transición deja un evento en `order_events`.

## Atención y arrepentimiento

- `/ayuda`: canal de CanCat para consultas y reclamos. Si hay pedido, se deriva internamente al
  comercio vendedor. Solo los reclamos que una persona marca como procedentes y atribuibles
  afectan el puntaje.
- `/arrepentimiento`: botón visible en todas las páginas, sin registro. Genera un código
  `ARR-XXXXXXXX` y registra una estimación del plazo legal (10 días corridos, configurable)
  **sin rechazar nunca automáticamente**.
