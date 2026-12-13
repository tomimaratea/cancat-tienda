# Informe de implementación: tienda B2C de CanCat con red de comercios

Fecha: 2026-12-02. Repositorio `tomimaratea/cancat-tienda`, rama `feat/tienda-red-comercios`
(PR #1). Este informe responde a la especificación revisada de Tomi. **No es un dictamen legal
ni contable.** La demo navegable se volvió a publicar el 2026-12-02 a pedido explícito de Tomi; no hay
ningún despliegue de la aplicación.

**Punto de partida.** El proyecto es el código de este repositorio. La referencia visual
(https://claude.ai/artifact/GgfDV65ePUzn4eDGbEAu3D) es la demo navegable que sale de este mismo
código (`npm run build:demo`), así que la inspeccioné reconstruyéndola localmente y no a través
del link.

- **Stack:** Node 22, TypeScript, Express 4, SQLite (`node:sqlite`), HTML renderizado en el
  servidor y Vitest.
- **Integraciones:** no hay integraciones reales previas de pagos, correo, facturación ni
  logística. Cada una vive detrás de una interfaz en `src/integrations/`.
- **Reutilización:** sumé lo pedido sobre la arquitectura existente. No creé otra aplicación.

## 1. Archivos y partes del sistema modificados

En esta revisión:

| Archivo | Cambio |
| --- | --- |
| `src/integrations/payments.ts` | La interfaz suma `mode` (`processor`, `pending` o `demo_simulation`). El modo demo ya **no simula autorización, captura, anulación ni devolución**: esas operaciones devuelven `unsupported`. `paymentGatewayFromEnv` rechaza `demo` si no está `DEMO_MODE`. |
| `src/services/orders.ts` | `payAndConfirm` separa los tres modos. Sin procesador, no confirma la venta y deja el pago en `integracion_pendiente`. Con procesador, autoriza y captura, y anula si algo falla; solo entonces `finalizeConfirmedOrder` confirma, consume stock, habilita la factura y envía "Tu compra quedó confirmada". En la demo, `completeDemoOrder` cierra el recorrido como **`demo_completada`**: no consume stock (libera la reserva), no crea factura, marca el envío y cada paso posterior como simulados y envía un único correo "[DEMO] ... (no es una compra)". `merchantReportInvoice` rechaza pedidos demo. |
| `src/domain/states.ts`, `src/services/core.ts` | Estado de pedido nuevo `demo_completada` y estado de pago `simulacion_demo`. `transition()` impide pasar a `confirmado` sin comercio asignado y pago `capturado`, y a `demo_completada` fuera de `DEMO_MODE` o sin `simulacion_demo`. |
| `src/db/schema.sql`, `src/db/index.ts` | Columnas `is_simulation` y `demo_completed_at` en `orders`, con migración. |
| `src/web/routes/store.ts`, `merchant.ts`, `admin.ts`, `src/services/dashboard.ts` | El cliente ve "Demo completada: esto no es una compra" (nunca "¡Compra confirmada!"). El comercio ve el pedido rotulado como simulado y sin formulario de factura. El tablero separa ventas confirmadas (pago capturado) de recorridos demo completados y entregas simuladas. El catálogo suma fotos, categoría y enlace a la ficha de CanCat. |
| `src/services/simulation.ts` | El simulador cuenta recorridos demo completados y ya no informa facturas. |
| `.github/workflows/ci.yml` | CI en GitHub Actions: `npm ci`, typecheck, tests y build de la demo (sin publicarla). |
| `src/web/routes/care.ts` | Textos del botón de arrepentimiento: los gastos de devolución no corren por cuenta del cliente, el código se da en el momento y la página avisa de las excepciones legales sin rechazar automáticamente. |
| `src/config/defaults.ts` | Fuentes legales vigentes del arrepentimiento y requisito de horario de atención (Disp. 954/2025, art. 6). |
| `src/server.ts` | Pasa `DEMO_MODE` al selector de pagos. |
| `src/db/catalog-cancat.ts`, `schema.sql`, `index.ts`, `seed.ts` | Catálogo con 18 productos reales de CanCat (precios de referencia). Columnas `category`, `image_url` y `source_url`, con migración para bases ya creadas. |
| `test/*.ts` | Procesador falso **solo en tests** para probar autorizar, capturar y anular. Tests del modo demo (`demo_completada`, stock intacto, sin factura, correo y pantalla sin "confirmada"), de las guardas de transición y del catálogo, de los datos pedidos recién tras la aceptación y de que el comercio no ve el correo. 48 tests. |
| `docs/revision-legal-y-fiscal.md`, `docs/logistica.md`, `README.md` | Normas vigentes con enlaces, semántica de pagos y catálogo. |

Ya existía de iteraciones anteriores, sin cambios de fondo:

- **Modelo de datos:** `src/db/schema.sql`.
- **Puntaje y orden:** `src/domain/scoring.ts` y `src/domain/ranking.ts`.
- **Asignación:** `src/services/assignment.ts`.
- **Atención:** `src/services/customer-care.ts`.
- **Panel de administración:** `src/web/routes/admin.ts`.
- **Portal de comercios:** `src/web/routes/merchant.ts`.
- **Integraciones:** correo, facturación y logística.
- **Simulador y demo navegable:** `src/services/simulation.ts` y `src/browser/`.

## 2. Recorrido del comprador y asignación en el back end

**Comprador:**

1. Navega el catálogo y arma el carrito.
2. Indica solo el código postal y si quiere envío o retiro. No se piden datos personales.
3. El pedido pasa a `buscando_comercio`. El cliente ve "Confirmando disponibilidad" y no ve los
   intentos ni recibe correos por ellos.
4. Un comercio acepta y reserva el stock. Recién entonces se piden nombre, correo, teléfono,
   domicilio (solo para envío) y DNI/CUIT opcional, con el aviso de privacidad y un
   consentimiento separado y opcional para publicidad. Antes del último paso, el cliente ve:
   - razón social, CUIT, condición de IVA, domicilio y contacto del vendedor;
   - productos y cantidades;
   - precio final con envío y descuento;
   - medios y condiciones de pago;
   - modalidad y plazo de entrega o retiro;
   - garantía, cambios, arrepentimiento y atención.

   Ver el vendedor no le permite elegir otro.
5. Confirmar y pagar:
   - **Con procesador real:** autoriza y captura. Solo con la captura confirmada el pedido pasa
     a `confirmado`. Recién ahí se descuenta el stock, se habilita la factura del comercio y se
     encola **un único** correo (`UNIQUE(order_id, kind)`).
   - **Sin procesador (hoy):** el pedido no se confirma; el pago queda `integracion_pendiente`.
   - **Demo (`DEMO_MODE=true`):** el recorrido termina en `demo_completada`, con la leyenda
     "esto no es una compra". No hay pago, no se descuenta stock y no corresponde factura. El
     correo, el envío y los pasos de entrega posteriores quedan marcados como simulados.
6. Si nadie puede tomar el pedido, se cancela con `sin_comercio_disponible`, sin cobro, y se
   informa en pantalla. El aviso opcional por correo solo se ofrece con un proveedor de correo
   verificado; hoy no hay, así que no se ofrece ni se guarda el correo.

**Asignación:** cada intento guarda en `assignment_runs` la evaluación completa de todos los
comercios.

- **Elegible** = cumple todo esto:
  - está activo;
  - cubre el CP;
  - está dentro de su radio;
  - ofrece la modalidad pedida;
  - tiene logística para el destino;
  - tiene **todos** los productos y cantidades (stock menos reservas);
  - su inventario se actualizó dentro de `maxInventoryAgeHours`;
  - tiene capacidad diaria;
  - no fue intentado antes para ese pedido;
  - supera el puntaje mínimo.
- **Inventario vencido:** si un producto del pedido tiene el inventario sin actualizar, el
  comercio no es elegible.
- **Indisponibilidad parcial:** el comercio no es elegible. No se divide el pedido.
- **Puntaje:** pesos 30/25/20/15/10, en `src/config/defaults.ts` y versionados en
  `config_versions`. Usa suavizado bayesiano para comercios sin historial. Cada cálculo guarda
  factores, valores, peso, resultado y fecha en `merchant_score_snapshots`.
- **Insumos excluidos:** el volumen mayorista y el precio de reventa no entran al puntaje, y hay
  tests que lo verifican.
- **Orden:** banda de puntaje (`equivalenceBandPoints`), después rotación (menos pedidos
  aceptados en la ventana y asignación más antigua primero), después cercanía y por último el id
  como desempate reproducible.
- **Oferta:** dura `offerTimeoutMinutes`. Se puede aceptar, rechazar con un motivo codificado o
  marcar sin stock. Si vence, el intento queda `sin_respuesta` y pasa al siguiente candidato,
  hasta `maxAttempts`. Todo queda en `assignment_attempts` con sus marcas de tiempo.
- **Privacidad:** los candidatos ven solo productos, cantidades, CP, localidad y modalidad. El
  comercio que acepta ve los datos del comprador recién con la compra confirmada (en la demo,
  con el recorrido completado, y la revelación se registra con finalidad "demo (simulado)"), y
  cada revelación queda en `buyer_data_disclosures`.

## 3. Integraciones conectadas y pendientes

| Integración | Estado | Qué falta |
| --- | --- | --- |
| Pagos | **Pendiente** (`PendingPaymentGateway`): no cobra y no confirma ventas. La interfaz ya separa autorizar, capturar, anular y devolver. | Elegir un procesador que permita autorizar y capturar por separado y que tenga modelo marketplace o split, porque el vendedor es el comercio. Definir quién es el titular del cobro (cada comercio o CanCat como agregador), conseguir credenciales y cuentas de cada comercio (`sellerAccountRef`) y decidir cómo se devuelve el dinero en un arrepentimiento. |
| Correo | **Solo bandeja interna** (`OutboxOnly`): los correos quedan en `emails` con estado `en_cola_sin_proveedor`. | Proveedor de envío, dominio y remitente verificados. |
| Facturación | **Pendiente** (`InvoiceVerifier`): el comercio informa tipo y número y el sistema muestra "informada por el comercio", sin verificarla. | Decidir si se verifica contra ARCA y cómo. La factura la emite el comercio; CanCat no emite por la venta. |
| Logística | **Pendiente** (`PendingLogisticsProvider`). En la demo hay un operador simulado. | Operador, tarifas, cobertura y credenciales, y quién lo contrata (ver `docs/logistica.md`). |
| Modo demo | Solo con `DEMO_MODE=true`. Pagos `simulacion_demo` sin autorización ni captura; pedidos `demo_completada`, nunca `confirmado`; sin consumo de stock ni factura. Comercios ficticios rotulados. | No aplica en producción. |

No verifiqué ninguna integración real porque no existe ninguna.

### Correos de compradores

- **Dónde se guardan:** en la base SQLite existente de la aplicación (`DB_PATH`; tablas
  `order_buyers`, `alternative_notice_requests`, `support_tickets`, `withdrawal_requests` y
  `emails`). En la demo del navegador quedan solo en ese navegador (sql.js + localStorage).
- **Quién accede:** solo las vistas internas de CanCat (`/admin`, con token). Los comercios no:
  ni los candidatos durante la búsqueda ni el vendedor. El vendedor recibe nombre, teléfono,
  domicilio (si es envío) y DNI/CUIT opcional; las comunicaciones del pedido las envía CanCat.
- **No verificado:** que esa base esté bajo control de CanCat. Hoy no hay ningún despliegue ni
  base gestionada por CanCat conectada. Falta decidir dónde se aloja, quién la administra,
  cifrado en reposo, copias de seguridad, plazo de conservación y acceso del personal.
- **Decisión de negocio (Tomi, 2026-12-02):** el correo queda en CanCat y **no se comparte con
  el comercio**. CanCat centraliza las comunicaciones del pedido y, si el circuito lo permite,
  le hace llegar al comprador la factura emitida por el vendedor. Hoy ese reenvío no está
  implementado: el comercio informa el comprobante a mano y no hay integración de correo
  verificada.
- **Validación previa a operar con pedidos reales (pendiente de revisión profesional):** abogado
  y contador tienen que confirmar si ese circuito sirve para la facturación y la atención al
  comprador, o si alguna comunicación exige compartir el correo con el vendedor. Si hiciera
  falta, tiene que ser una **excepción explícita, informada al comprador y limitada a ese
  uso**. El código no la habilita.
- **También a validar:** el consentimiento de promociones quedó como "CanCat envía promociones
  del comercio vendedor, sin compartir el correo".
- **El comercio no ve ni recibe el consentimiento ni el correo:** el panel Comercio ya no muestra
  un cartel de promociones y la vista del pedido no trae esos datos. El consentimiento queda
  registrado solo en CanCat (comprador, fecha y evento del pedido).

## 4. Datos y configuraciones reales que faltan

- **Datos de CanCat como operador de la tienda:** razón social, CUIT, domicilio, correo y
  horario de atención. Hoy figuran como `PENDIENTE` en `STORE_CONFIG`. Si la atención es solo
  electrónica, debe cubrir al menos 8 h en días hábiles (Disp. 954/2025, art. 6).
- **Comercios reales adheridos:** datos legales, cobertura (CP y radio), modalidad de entrega,
  capacidad, inventario inicial y cómo lo actualizan. Hoy solo hay comercios ficticios y
  prospectos de OpenStreetMap marcados como "no adheridos".
- **Lista de precios sugeridos al público de CanCat:** los de la demo son de referencia, porque
  el sitio no publica precios sin login mayorista. También falta definir quién fija el precio
  final.
- **Medios de pago y cuotas,** según el procesador que se elija.
- **Parámetros de asignación:** plazos de oferta y reserva, puntaje mínimo, banda de
  equivalencia y antigüedad máxima de inventario. Hay valores iniciales, configurables y
  versionados.
- **Políticas comerciales:** costos de envío, envío gratis, cambios y devoluciones, y garantía
  por tipo de producto.
- **Acceso de comercios al portal:** hoy es abierto solo en demo. Falta autenticación.
- **Acceso al panel de administración:** usuarios y roles. Hoy se usa un token único.

## 5. Temas a validar por un abogado y un contador

Detalle en `docs/revision-legal-y-fiscal.md`. Resumen:

- **Abogado: figura de CanCat frente al consumidor.** Aunque el vendedor sea el comercio, CanCat
  puede responder solidariamente (Ley 24.240, art. 40). Hay que definir los contratos con
  comercios (mandato, intermediación o agencia) y el reparto de responsabilidades.
- **Abogado: arrepentimiento.** Normas consultadas en fuentes oficiales:
  - [Ley 24.240, art. 34, texto actualizado](https://www.argentina.gob.ar/normativa/nacional/ley-24240-638/actualizacion):
    10 días corridos desde la entrega o la celebración del contrato, lo último que ocurra, con
    gastos de devolución a cargo del vendedor.
  - CCyC, arts. 1110 a 1116.
  - [Disposición SSDCyLC 954/2025](https://www.boletinoficial.gob.ar/detalleAviso/primera/330827/20250904):
    derogó la Res. 424/2020. Exige botón visible desde el primer acceso, sin registración ni
    trámite adicional, código dentro de las 24 h y fija excepciones.
  - [Disposición DNDCyAC 3/2026](https://www.argentina.gob.ar/normativa/nacional/disposici%C3%B3n-3-2026-423007/texto):
    permite pasos razonables de verificación de identidad.
  - La página [Derecho Fácil](https://www.argentina.gob.ar/justicia/derechofacil/leysimple/boton-arrepentimiento)
    todavía cita la Res. 424/2020.

  A decidir:
  - si se usa la verificación de identidad (hoy no se usa);
  - cómo se aplican las excepciones a productos abiertos o consumidos;
  - quién gestiona el reintegro.
- **Abogado: información previa en contratos a distancia** (CCyC, arts. 1100 y 1105 a 1116):
  revisar la pantalla de revisión.
- **Abogado: datos personales (Ley 25.326):**
  - base legal para comunicar datos al vendedor;
  - inscripción de bases;
  - consentimiento de publicidad y su revocación;
  - plazos de conservación;
  - transferencias a proveedores;
  - **correo del comprador:** la decisión es que queda en CanCat y no se comparte con el
    comercio. Confirmar antes de operar que ese circuito alcanza para la atención y las
    comunicaciones del pedido, o si alguna exige compartirlo; en ese caso, solo como
    excepción explícita, informada al comprador y limitada a ese uso.

  El aviso de privacidad es un borrador y no se presenta como eximente de responsabilidad.
- **Abogado: precio de reventa y programa mayorista** (Ley 27.442 de Defensa de la Competencia).
- **Contador:** quién factura qué:
  - venta del comercio;
  - comisión o fee de CanCat al comercio;
  - envío;
  - descuento de los cupones absorbido por CanCat (cómo se compensa y documenta).

  Además: retenciones y percepciones del procesador, IIBB por jurisdicción, régimen del
  agregador de pagos si CanCat cobra por cuenta de terceros, y verificación de comprobantes.
  También, antes de operar: si es válido que la factura del vendedor le llegue al comprador por
  CanCat sin que el comercio tenga su correo, o si la facturación exige compartirlo (en ese
  caso, excepción explícita, informada y limitada a ese uso).

## 6. Limitaciones y comprobaciones

**Comprobado** (localmente y en CI; la evidencia verificable es la corrida de GitHub Actions
del PR, enlazada en su descripción):

- `npx tsc --noEmit -p .` sin errores.
- `npx vitest run`: 48 tests pasan. Cubren:
  - flujo completo con procesador de prueba;
  - reintentos por rechazo, sin stock y vencimiento;
  - un solo correo;
  - privacidad de candidatos;
  - pago pendiente sin confirmación;
  - modo demo: termina en `demo_completada`, sin autorización ni captura, inventario intacto,
    reserva liberada, sin factura, correo y pantalla sin "confirmada";
  - guardas de transición: no se llega a `confirmado` sin pago capturado ni a
    `demo_completada` fuera del modo demo;
  - rechazo de pago;
  - arrepentimiento sin login;
  - puntaje sin volumen ni precio de reventa;
  - cupones y catálogo;
  - datos personales pedidos recién con un comercio que aceptó, retiro sin domicilio, pantalla
    sin comercio y aviso de alternativa no disponible sin correo verificado;
  - la vista y el HTML del comercio no incluyen el correo del comprador.
- `npm run build:demo` genera la demo; antes de publicarla la abrí en Chromium y cargó sin
  errores de consola.

**No comprobado o con límites:**

- Ninguna integración real: pagos, correo, ARCA y logística.
- Sin autenticación de comercios ni roles de administración.
- No se dividen pedidos entre comercios.
- Los centroides de CP son aproximados.
- La base es SQLite con un proceso único.
- Los precios del catálogo son de referencia.
- La demo publicada (https://claude.ai/artifact/GgfDV65ePUzn4eDGbEAu3D) se actualizó el
  2026-12-02 con el código del commit `ff346c4` de este PR. Todo corre en el navegador con datos
  ficticios: no cobra, no factura y no envía correos.

## 7. Ampliación: filtros, análisis de faltas y calificación de comercios (2026-12-02)

**Referencia de Vínculo Capital:** no tuve acceso a su código ni a una referencia visual (no hay
repositorio disponible en esta sesión). Seguí las pautas del pedido con los componentes de CanCat.

**Lo que ya existía y se conservó:** el puntaje con los pesos 30/25/20/15/10 en la configuración
central versionada, los snapshots con factores, valores, pesos, resultado y fecha, el orden por
banda de puntaje con rotación, y la exclusión del volumen mayorista y el precio de reventa.

**Lo que se completó:**

| Parte | Cambio | Archivos |
| --- | --- | --- |
| Catálogo | Rango de precio combinable con búsqueda, mascota, categoría y orden; filtros activos que se quitan uno a uno; limpiar todo; estado sin resultados con el rango del catálogo; rótulo "Precio de referencia"; la disponibilidad solo suma inventario actualizado de comercios activos. | `src/services/catalog.ts`, `src/web/routes/store.ts`, `src/config/defaults.ts`, `src/web/html.ts` |
| Motivos | Catálogo configurable `issue_reasons` con responsable por defecto (comercio, comprador, CanCat, operador logístico, fuerza mayor, a determinar). Tabla `order_issues` para cancelaciones, faltas de entrega, faltantes y reclamos. Los intentos guardan responsable. El comercio debe elegir motivo al rechazar o cancelar; "otro" exige detalle; no puede usar motivos del sistema. | `src/services/issues.ts`, `src/db/schema.sql`, `src/db/index.ts`, `src/services/assignment.ts`, `src/services/orders.ts`, `src/services/customer-care.ts`, `src/web/routes/merchant.ts` |
| Atribución | El puntaje cuenta solo casos con responsable comercio. Rechazos por causas ajenas o "a determinar" no cuentan como oferta. Sin comercio disponible queda como responsabilidad de CanCat. El rechazo automático porque el operador no cotiza queda a cargo del operador. | `src/services/scores.ts` |
| Panel interno | Filtros por fecha, estado del pedido y de la entrega, comercio, importe y motivo en Pedidos; además tipo y responsable en Incidencias, con métricas por motivo, responsable y comercio y reclasificación con evidencia. Página Motivos para editar y agregar. | `src/services/ops-filters.ts`, `src/web/routes/admin.ts` |
| Ficha del comercio | Puntaje, componentes con su explicación en números, cambio respecto del cálculo anterior, tendencia, cómo influye en la asignación (banda y competidores), evidencia de faltas con responsable e historial de asignaciones con el orden en cada corrida. | `src/domain/scoring.ts` (`explainScore`), `src/web/routes/admin.ts` |
| Demo | El simulador genera algunas faltas de entrega con motivos de distintos responsables (rotuladas como simuladas). La demo del navegador usa una base nueva (`cancat-demo-v5`). | `src/services/simulation.ts`, `src/browser/main.ts` |

**Cómo influyen los puntajes en las asignaciones:** solo entre los comercios elegibles para cada
pedido, el orden es: banda de puntaje (ancho `equivalenceBandPoints`, hoy 5 puntos) de mayor a
menor; dentro de la banda, menos pedidos aceptados en `rotationWindowDays` y asignación más
antigua primero; luego cercanía e id. Un comercio con mejor desempeño recibe la oferta antes y,
si la acepta, se queda con el pedido. Los equivalentes se reparten. El puntaje mínimo
(`minScore`) excluye a los de desempeño muy bajo. El comprador nunca ve puntajes, intentos ni la
lista de comercios.

**Decisiones pendientes:**

- **Causas ajenas declaradas por el comercio.** Si el comercio dice "fuerza mayor" o "problema
  del operador", el caso no cuenta mientras CanCat no lo reclasifique. Evita penalizar
  injustamente, pero puede usarse para esquivar el puntaje. Hay que definir quién revisa, con
  qué evidencia y en qué plazo (el panel muestra los casos "a revisar").
- **Responsables por defecto.** Los del catálogo inicial son una propuesta: por ejemplo,
  "capacidad del día agotada" y "sin repartidor propio" cuentan como del comercio, y "pago
  rechazado" queda a determinar. Conviene validarlos con los comercios y reflejarlos en el
  contrato, junto con cómo se notifican los cambios.
- **Probabilidad o banda.** Hoy el puntaje decide el orden por bandas (determinístico y
  auditable). Si se prefiere una asignación probabilística ponderada por puntaje, hay que
  decidirlo y documentarlo en el contrato.
- **Falta de entrega reintentada.** Se registra como evento y el pedido sigue su curso; no hay
  un estado de pedido "entrega fallida". Definir si hace falta.
- **Precios.** Siguen siendo de referencia hasta tener la lista de precios al público de CanCat.

**Comprobado:** `npx tsc --noEmit -p .` sin errores; `npx vitest run` con 66 tests (18 nuevos en
`test/filters-scoring.test.ts`: combinación de filtros del catálogo y del panel, atribución de
motivos, reclasificación, motivos configurables, efecto del puntaje en la asignación, rotación,
insumos permitidos del puntaje y que el comprador no ve comercios ni puntajes); `npm run
build:demo` y recorrido con Chromium a 1280 y 390 px sin desborde horizontal ni errores de
consola. **No** se publicó la demo con estos cambios.

## 8. Verificación de la entrega (2026-12-02)

**Antes:** el comercio marcaba "entregado" con un botón y nadie lo comprobaba. Aceptar el pedido
ya existía (en "Pedidos para aceptar"); lo que faltaba era verificar la entrega.

**Ahora:**

- **Código de entrega.** Cada pedido confirmado tiene un código de 4 dígitos que solo ve el
  comprador en la página de su pedido. Cuando entrega el propio comercio (envío propio o
  retiro en el local), solo puede marcar "entregado" ingresando ese código. Cada código
  incorrecto queda registrado (`codigo_entrega_incorrecto`); a los 5 errores se bloquea y la
  entrega solo la puede registrar CanCat.
- **Envío por operador logístico.** El comercio no la marca: la informa el seguimiento del
  operador. En la demo ese operador es simulado y queda rotulado así.
- **Comprador.** Ve su código, puede tocar "Recibí mi pedido" y puede informar "No lo recibí o
  hubo un problema". Ese aviso abre un reclamo y registra una falta de entrega con responsable
  **a determinar**: no baja el puntaje del comercio hasta que CanCat la reclasifique con
  evidencia.
- **CanCat.** La ficha del pedido muestra cómo se verificó la entrega (código del comprador,
  operador, CanCat con evidencia o sin verificación), si el comprador confirmó o informó un
  problema y los códigos fallidos. Puede registrar la entrega con una nota de evidencia
  obligatoria. La lista de pedidos muestra la verificación en la columna Entrega.

| Parte | Archivos |
| --- | --- |
| Código, bloqueo, confirmación y reporte | `src/services/delivery.ts`, `src/services/orders.ts`, `src/services/assignment.ts`, `src/db/index.ts`, `src/config/defaults.ts` |
| Pantallas | `src/web/routes/store.ts`, `src/web/routes/merchant.ts`, `src/web/routes/admin.ts`, `src/browser/shims/crypto.ts` |
| Simulador | `src/services/simulation.ts` |

**Límites:** el código prueba que quien entregó habló con el comprador, no que el paquete
estaba completo; los faltantes siguen por reclamo. No hay foto, firma ni geolocalización. En
producción, el comprador necesita recibir el código también por correo o mensaje (hoy no hay
proveedor de correo conectado). Los pedidos anteriores a este cambio no tienen código y quedan
"sin verificación". Hay que definir con el abogado y en el contrato con los comercios qué vale
como prueba de entrega y qué pasa si el comprador no confirma.

**Comprobado:** `npx tsc --noEmit -p .` sin errores; `npx vitest run` con 71 tests (5 nuevos en
`test/delivery.test.ts`: código incorrecto y bloqueo, código correcto, entrega del operador,
confirmación y reporte del comprador sin penalizar, y las pantallas); `npm run build:demo` y
recorrido con Chromium a 1280 y 390 px sin desborde horizontal ni errores de consola. **No** se
publicó la demo con estos cambios.

## 9. Agregar al carrito sin salir de la página (2026-12-02)

A pedido de Tomi, con la experiencia de Mercado Libre como referencia de interacción (no se copió
su diseño):

- **Agregar al carrito** ya no lleva al carrito: vuelve a la misma página, con los filtros y la
  posición del producto, y muestra un aviso fijo arriba con el producto, las unidades, el
  subtotal y los botones **Continuar compra** (paso de entrega) y **Ver carrito**. El contador del
  encabezado se actualiza.
- **Comprar ahora** en la ficha del producto: agrega la cantidad elegida y va directo al paso de
  entrega. Diferencia con Mercado Libre: allí "Comprar ahora" compra solo ese producto; acá suma
  al carrito y se compra todo lo que haya en él.
- La vuelta solo acepta rutas internas de la tienda (no redirige a otros sitios).
- **Seguir comprando** arriba del carrito (y abajo de la lista): vuelve a la última vista del
  catálogo con sus filtros. "Volver al catálogo" en la ficha del producto hace lo mismo.

Archivos: `src/web/routes/store.ts`, `src/web/html.ts`, `src/browser/main.ts`,
`src/browser/shell.html`, `test/web.test.ts`, `README.md`.

**Comprobado:** `npx tsc --noEmit -p .` sin errores; `npx vitest run` con 73 tests (dos nuevos);
demo construida y recorrida con Chromium a 1280 y 390 px sin desborde ni errores de consola.

## 10. El comprador le compra a CanCat (2026-12-02)

Decisión de Tomi: para el comprador, la compra es a CanCat. No hace falta explicarle en pantalla
que se deriva el pedido a un comercio de la red. Los avisos por temas legales van en letra chica,
en la factura o en los términos y condiciones.

- **Espera:** "Estamos buscando un comercio para tu pedido" pasa a **"Estamos preparando tu
  pedido"**, con el mismo indicador de carga.
- **Por qué se quedaba cargando:** no era un error. La demo espera a que alguien acepte la
  oferta desde la vista Comercio (o a que venza el plazo de 15 minutos). Tomi decidió dejarlo así
  porque muestra el flujo completo; el recuadro de la demo ahora lo explica paso a paso. Existe
  una aceptación automática opcional solo para la demo (`STORE_CONFIG.demoAutoAcceptSeconds`,
  hoy en 0, desactivada).
- **Textos del recorrido:** se quitaron las menciones a comercios y a la red en el catálogo
  ("Disponible"), el carrito, la entrega ("Retiro en local", botón "Continuar"), la revisión ("Tu
  pedido está listo para confirmar", "Reservamos tus productos"), los plazos de entrega, el
  pedido cancelado, el pie de página y "Cómo comprar".
- **Lo que se mantiene, en letra chica:** los datos de quien vende y factura (razón social,
  CUIT, condición de IVA, domicilio y contacto) en una línea junto a la aceptación de los
  términos y en el cierre del pedido; el detalle del modelo en los términos y condiciones y en
  el aviso de privacidad; el texto del consentimiento opcional de promociones sigue diciendo que
  son del vendedor, porque es un consentimiento y tiene que describir exactamente qué se acepta.

**A validar por el abogado:** si informar la identidad del vendedor en letra chica antes de
confirmar alcanza para la información previa obligatoria (Ley 24.240, art. 4; CCyC, arts. 1100
y 1105 a 1116), y si el aviso de privacidad y los términos cubren que los datos de entrega los
recibe el vendedor. Esto no es un dictamen.

**Comprobado:** `npx tsc --noEmit -p .` sin errores; `npx vitest run` con 75 tests (dos nuevos
sobre la espera de la demo); demo construida y recorrida con Chromium a 1280 y 390 px, sin
desborde ni errores de consola.
**No** se publicó la demo con estos cambios.

## 11. Primeros pedidos para comercios nuevos (2026-12-02)

Pedido de Tomi: una regla de arranque que no cambia el ranking general.

- **Regla.** En cada zona, 1 de cada `newMerchantOfferEvery`
  pedidos (hoy 10; 0 la desactiva) se ofrece primero a un comercio nuevo **elegible**: los mismos
  controles que el ranking (activo, cobertura del código postal, stock completo y actualizado,
  modalidad, logística que puede cotizar el plazo, capacidad del día y puntaje mínimo). Solo se
  aplica en la primera oferta del pedido. **Zona** (decisión de Tomi): un radio de
  `newMerchantZoneRadiusKm` (hoy 5 km) alrededor del domicilio del pedido, medido con el
  centroide del código postal. Se cuentan los pedidos ya asignados dentro de ese radio.
- **Rotación.** Si hay varios nuevos elegibles, va el que menos ofertas de arranque recibió y,
  a igualdad, el que la recibió hace más tiempo.
- **Sin demora.** Si a un pedido le toca el turno y no hay ningún nuevo elegible, en la misma
  corrida se ofrece al primero del ranking general. Si el nuevo rechaza o no responde, el pedido
  sigue con el ranking general (en ese caso sí corre su plazo de respuesta, como con cualquier
  comercio).
- **Nuevo.** Un comercio es nuevo hasta acumular `newMerchantThresholdOffers` (hoy 10) ofertas
  con resultado evaluable: entregas, rechazos o vencimientos atribuibles al local y cancelaciones
  atribuibles al local. No cuentan las causas de CanCat, del comprador, de la logística externa,
  de fuerza mayor ni las "a determinar". Si el comercio tiene historial previo cargado, suma sus
  entregas y sus ofertas no aceptadas a tiempo (ese historial no distingue responsables).
- **Panel.** La lista de comercios muestra las oportunidades de cada uno (cuántas por arranque)
  y si es nuevo (con su avance hacia el umbral) o ya compite por puntaje. La ficha detalla los
  evaluables y el historial de asignaciones dice por qué se le ofreció cada pedido; el detalle
  del pedido también. Cada corrida guarda la decisión (`arranque` en `assignment_runs`).

Archivos: `src/services/onboarding.ts` (nuevo), `src/services/assignment.ts`,
`src/config/defaults.ts`, `src/domain/scoring.ts` (validación), `src/db/index.ts`
(`assignment_attempts.offer_reason`),
`src/web/routes/admin.ts`, `test/onboarding.test.ts`.

**Observación:** el puntaje de un comercio sin historial arranca en el valor neutro (suavizado
bayesiano), así que un nuevo ya puede recibir ofertas por el ranking general. La regla de arranque
le garantiza un piso de oportunidades aunque esté en una banda más baja.

**Decisión abierta:** si el turno que no se pudo usar debería pasar al pedido siguiente (hoy no
se acumula).

**Comprobado:** `npx tsc --noEmit -p .` sin errores; `npx vitest run` con 82 tests (7 nuevos en
`test/onboarding.test.ts`: un local sin historial recibe la oferta en el décimo pedido de la zona,
si rechaza sigue el ranking, sin stock nunca entra y el pedido no se demora, rotación entre dos
nuevos, solo cuentan los resultados atribuibles y al llegar al umbral compite por puntaje,
proporción configurable y validada, y el panel); demo construida y panel recorrido con Chromium a
1280 y 390 px sin desborde ni errores de consola. **No** se publicó la demo con estos cambios.

## 12. Respaldo de última instancia: CanCat vende directo (2026-12-02)

> **Actualización (piloto):** por decisión de Tomi el respaldo queda **apagado por defecto**
> (`cancatFallbackMinutes = 0`) y sigue configurable. Ver sección 13.

Pedido de Tomi: si ningún comercio toma el pedido en un plazo corto, CanCat lo levanta para no
perder la venta, **solo como última instancia**.

**Esto cambia el modelo comercial de la especificación original**, que decía que CanCat no vende
ni factura y que no se pierde la asignación a comercios. Está implementado como opción
configurable y queda marcado para validar con abogado y contador antes de operar (ver
`docs/revision-legal-y-fiscal.md`).

- **Cuándo.** Si ningún comercio aceptó a los `cancatFallbackMinutes` (hoy 20) de la primera
  oferta, o si los comercios se agotan antes (ninguno elegible o se llegó al máximo de
  intentos). 0 lo desactiva y vuelve el comportamiento anterior (se cancela sin comercio).
- **Qué pasa con la oferta en curso.** A los 20 minutos se anula con responsable CanCat: no
  cuenta contra el comercio ni en su puntaje ni como oferta evaluable.
- **CanCat como vendedor.** Es un registro aparte (`m-cancat`, `is_operator = 1`) que no compite
  en el ranking ni en la regla de arranque y no tiene puntaje. Acepta o rechaza desde el portal
  de comercios como cualquier vendedor, con su propio stock: si CanCat tampoco tiene stock
  confirmado, el pedido se cancela sin comercio como antes.
- **Datos.** Razón social, CUIT, condición de IVA, domicilio y contacto de CanCat siguen
  `PENDIENTE` (no se inventaron). En la demo, el despacho sale del centro de la zona piloto y el
  stock de CanCat es simulado; en producción hay que cargar el depósito real y su inventario.
- **Panel.** La lista de comercios explica el respaldo y cuántos pedidos tomó CanCat; cada
  pedido dice "Respaldo de última instancia: CanCat vende directo" y queda el evento
  `respaldo_cancat`.

**Comprobado:** `npx tsc --noEmit -p .` sin errores; `npx vitest run` con 88 tests (6 nuevos:
zona por radio, CanCat fuera del ranking, respaldo al agotarse los comercios, respaldo a los 20
minutos sin cargo al comercio, respaldo desactivado y CanCat sin stock); demo construida y panel
recorrido con Chromium a 1280 y 390 px sin errores de consola. **No** se publicó la demo con estos
cambios.

## 13. Piloto controlado: correcciones (2026-12-02)

Trabajo sobre el PR #1 a partir del último commit y de este informe. La regla de negocio no
cambia: CanCat genera la demanda y atiende al comprador; el pet shop asignado vende, factura y
prepara. El comprador no elige comercio ni ve los intentos; su correo queda en CanCat.

**El piloto no está listo para cobrar.** El cobro real sigue bloqueado y hay bloqueos abiertos:
ver `docs/checklist-salida-piloto.md`.

### Cambios, por prioridad

1. **Checkout.** Junto al botón de pago, en un recuadro: precio final, envío, modalidad, plazo y
   «Vende y factura: [comercio] · Atención del pedido: CanCat». El vendedor se repite en el
   resumen y en la confirmación (los datos fiscales completos siguen en letra chica). El
   formulario lleva la huella de las condiciones mostradas; si cambian el vendedor, el precio, el
   envío, la modalidad o el plazo antes de cobrar, no se cobra y se pide revisar y confirmar de
   nuevo. Si el comercio cancela antes del cobro, se liberan las reservas y se busca otro
   vendedor (el plazo de 5 minutos vuelve a empezar). Si ya se cobró, no se reasigna: se abre un
   caso de atención y queda "devolución pendiente". «Comprar ahora» compra solo ese producto
   (compra aparte; el carrito no cambia). Arrepentimiento y reclamos siguen accesibles sin
   cuenta. Los textos legales siguen siendo borradores, no aprobados.
2. **Asignación, stock y entrega.** Plazo total de 5 minutos para confirmar un comercio
   (`assignmentTotalMinutes`); cada oferta vence a los 2 minutos o al final del plazo total, lo
   que ocurra antes. Vencido el plazo, el pedido se cancela sin cargo y la página ofrece retiro
   en local solo si hay un comercio que hoy puede prepararlo; el aviso por correo solo aparece si
   hay un servicio de correo verificado; la entrega programada no existe y no se ofrece. La
   espera dice «Estamos confirmando tu pedido con un comercio de tu zona que puede cumplirlo»
   con el tiempo restante; ya no dice «preparando». Al aceptar se revalidan stock (inventario de
   hasta 24 h, configurable), capacidad y cupo por franja; las reservas se liberan al cancelar o
   vencer el pago; el carrito no se divide. **Capacidad:** son dos límites distintos y se
   explican en la ficha del comercio: pedidos abiertos a la vez (`daily_capacity`) y cupo real
   por franja (`orders_per_slot`, franjas de `capacitySlotHours` = 4 h), editable desde el
   panel y auditado. **Peso y medidas por SKU** (columnas nuevas): la cotización del operador
   usa peso facturable (real o volumétrico) y, sin peso y medidas, no hay cotización y el
   comercio tercerizado no es elegible para envío. Los valores cargados son **simulados por
   categoría** y están rotulados. Antes de cobrar se recotiza con el domicilio (que va solo al
   operador, nunca a los comercios candidatos); si cambia el costo, se pide reconfirmar. Piedras
   sanitarias y aglomerantes arrancan con retiro en local seleccionado.
3. **Puntaje.** Ya resuelto en el commit anterior y verificado: entregas a tiempo sobre lo
   entregado; pedidos con falla sobre el universo de pedidos que correspondía cumplir; un pedido
   cuenta una vez aunque tenga varios eventos; faltantes una vez por pedido y motivo; muestra
   visible; suavizado para comercios sin historial; casos sin responsable fuera del puntaje.
   **Nuevo:** en Incidencias, cada caso sin responsable firme muestra plazo de revisión
   (`issueReviewHours` = 48 h, configurable), revisor interno asignable y marca de vencido. Cada
   reclasificación exige autor y evidencia y queda en un historial (`issue_reviews`) con fecha.
   Cupo de arranque (1 de cada 10 pedidos por zona) verificado con sus tests; la asignación no
   usa precio de reventa ni volumen mayorista.
4. **Origen y referentes.** Códigos de origen (`origin_codes`: paseador, adiestrador,
   peluquería, barrio) separados de los cupones: no cambian el precio. Se usan como enlace
   `/r/CÓDIGO` (destino del QR), `?origen=CÓDIGO` o escritos en el checkout (este último tiene
   prioridad). Un solo referente por pedido; una recompra que vuelve a entrar por el enlace o el
   código cuenta de nuevo. Tablero en **Origen**: iniciados, confirmados, entregados, devueltos,
   entregas a tiempo y mediana del tiempo de confirmación, por origen, comercio o producto.
   Lista de primeras compras entregadas y no devueltas para revisar referidos, sin recompensas
   automáticas. **Comisiones** (paseadores y adiestradores): porcentaje general configurable y
   propio por referente; cada pedido guarda el porcentaje vigente al comprar. Base: productos
   cobrados, neto de descuento, IVA (21 % general, a validar), envío y devoluciones. Estados:
   pendiente hasta la entrega y el cierre del plazo de devolución (10 días), liquidable, pagada
   (registro manual con referencia) o anulada (cancelación o devolución total). Devoluciones
   parciales y totales se registran desde el pedido y ajustan la base. Resumen de liquidación
   mensual para revisión manual; no se transfiere dinero; los pedidos simulados no se pueden
   marcar como pagados. La comisión la paga CanCat; el pet shop sigue cobrando y facturando.
5. **Checklist de salida.** `docs/checklist-salida-piloto.md`: cada bloqueo con quién decide y
   qué prueba lo cierra, incluidos el tratamiento fiscal y laboral de las comisiones.

### Pruebas ejecutadas

- `npx tsc --noEmit -p .`: sin errores.
- `npx vitest run`: **106 tests, todos pasan** (18 nuevos en `test/pilot.test.ts` y
  `test/referrals.test.ts`, más ajustes en `test/web.test.ts`). Casos pedidos: reintentos que
  respetan el plazo total; stock vencido y reserva liberada; cambio de vendedor y de condiciones
  antes de pagar; cobro ya hecho que se deriva a atención; reclamo duplicado que no castiga
  doble; caso "a determinar" fuera del puntaje; revisor, vencimiento a 48 h e historial;
  cupo por franja al aceptar y editable desde el panel; sin peso y medidas no hay envío por
  operador; referido cuya compra se devuelve (sale de la lista y la comisión se anula); recompra
  atribuida; liquidación sin doble pago. El caso "comercio nuevo que recibe oportunidades y
  luego sale del cupo" ya estaba cubierto en `test/onboarding.test.ts` y sigue pasando.
- Recorrido en celular (Chromium, iPhone 13) con el servidor en modo demo y dos comercios: el
  comprador entra por el enlace de un paseador, usa «Comprar ahora», ve la espera sin
  candidatos; el primer comercio rechaza por stock; el segundo acepta dentro del plazo total; el
  comprador ve al nuevo vendedor junto al botón, completa la demo y ve al vendedor en la
  confirmación; arrepentimiento y ayuda abren sin cuenta; CanCat ve los dos intentos, el pedido
  atribuido con 5 % fijado, Origen, Referentes, Incidencias y el cupo por franja. Sin errores de
  consola. También se construyó la demo navegable y se probó «Comprar ahora» en ella.

### Qué no se hizo o queda abierto

- No se hizo merge, no se publicó la demo y no se activó ningún cobro ni integración real.
- La imagen del QR no se genera en el panel: sumar la librería necesaria no fue aprobado en esta
  sesión. El panel muestra el enlace al que debe apuntar el QR.
- No hay geocodificación del domicilio: la recotización usa el mismo destino aproximado del
  código postal hasta que haya un operador real.
- Revisores y quien registra devoluciones escriben su nombre a mano (no hay usuarios
  individuales todavía).


## 14. Aviso de pedido nuevo al comercio (2026-12-03)

Pedido de Tomi: que el comercio se entere cuando le entra un pedido, con pop up y sonido o con un
cartel grande que interrumpa, al estilo de las apps de delivery.

- **Dos estilos, a elección de cada comercio** (panel → "Cómo te avisamos de un pedido nuevo"):
  cartel grande en el medio de la pantalla que bloquea hasta que lo atiende (por defecto), o
  aviso en una esquina que deja seguir trabajando. Sonido activado o no. Botón "Probar aviso".
- **Qué muestra:** zona, modalidad, productos y la cuenta regresiva del plazo para responder. Se
  puede **aceptar desde el mismo cartel**, ir al detalle o dejarlo para después. Nada del
  comprador.
- **Cómo se entera:** cualquier página del portal de comercios consulta cada 5 segundos
  `/comercio/ofertas/estado`, sin recargar. El sonido (generado en el navegador, sin archivos)
  se repite cada 3 segundos hasta que lo atiende; el título de la pestaña muestra "(1) Nuevo
  pedido" y en celulares vibra si el navegador lo permite.
- **Límites:** solo avisa con el portal abierto en el navegador. Los navegadores no dejan sonar
  hasta que la persona toca la página una vez: si hace falta, el aviso muestra "Activar sonido".
  Avisos con la pestaña cerrada (notificaciones push, WhatsApp o SMS) requieren un proveedor y
  quedan pendientes.

**Comprobado:** `tsc` sin errores; `vitest` con 108 tests (2 nuevos: estado de ofertas sin datos
del comprador y preferencia de aviso). En Chromium con el servidor de demo: el cartel aparece al
abrir el panel con una oferta pendiente y aparece solo, sin recargar, cuando entra otra; suena
(6 tonos en 3,5 s); "Después" no lo vuelve a mostrar; "Aceptar pedido" acepta la oferta; el modo
esquina y la prueba funcionan en tablet y celular. En la demo navegable el cartel aparece al
pasar a la vista Comercio y aceptar desde ahí actualiza al comprador. Sin errores de consola.
