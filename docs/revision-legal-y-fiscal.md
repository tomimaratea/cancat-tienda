# Puntos para revisar con un abogado y un contador

> **Esta lista es orientativa, no es un dictamen.** La armamos al construir la demo para que
> los profesionales sepan qué mirar. Las normas citadas hay que verificarlas: pueden haber
> cambiado o no aplicar tal como se describen. El código no cierra ninguna de estas
> decisiones: los valores que dependen de ellas están marcados como `PENDIENTE` o son
> configurables.

## Para el abogado

### Rol de CanCat y responsabilidad
- **Calificación de CanCat frente al consumidor.** CanCat capta la demanda, publica el catálogo
  y la marca, fija la experiencia y asigna el vendedor. Hay que evaluar si queda alcanzado como
  proveedor o integrante de la cadena de comercialización (Ley 24.240, arts. 2 y 40, entre
  otros) y con qué alcance. Los términos de la demo **no** intentan excluir esa responsabilidad,
  y no deberían hacerlo.
- **Productos con marca CanCat** (si los hay): pueden sumar responsabilidad por quien pone la
  marca.
- **Reclamos.** CanCat recibe y deriva reclamos. Hay que definir plazos de respuesta, quién
  responde ante el consumidor y cómo se coordina con el comercio.

- **CanCat como vendedor directo (respaldo de última instancia).** Por decisión de negocio, si
  ningún comercio toma el pedido en 20 minutos (configurable), lo vende CanCat. Eso cambia el
  modelo: en esos pedidos CanCat es proveedor directo frente al consumidor (garantía,
  arrepentimiento, información previa, defensa del consumidor) y responsable de la entrega.
  Validar cómo se informa al comprador y si los términos cubren los dos casos.

### Contrato entre CanCat y los comercios asociados
- Obligación de aceptar o rechazar dentro del plazo (hoy 15 min, configurable), confirmar
  stock y mantener el inventario actualizado.
- Plazos de entrega comprometidos, capacidad diaria, cobertura y costo de envío que informa
  cada comercio.
- **Criterios de puntuación y asignación:** que estén en el contrato, sean objetivos y
  verificables (los pesos están en `src/config/defaults.ts`), y definir cómo se notifican los
  cambios y cómo puede el comercio pedir revisión de un incumplimiento que se le atribuyó.
- **Regla de arranque para comercios nuevos:** 1 de cada 10 pedidos por zona (configurable) se
  ofrece primero a un comercio nuevo elegible hasta que acumule 10 ofertas evaluables. Conviene
  que figure en el contrato junto con los criterios de asignación, para que sea transparente y
  pareja para todos los comercios.
- Estándares de marca y capacitación auditables, con evidencia.
- **Motivos y responsables de las faltas:** el catálogo de motivos (`/admin/motivos`) define qué
  cuenta como responsabilidad del comercio (por ejemplo, capacidad agotada o falta de repartidor
  propio) y qué no (comprador, CanCat, operador logístico, fuerza mayor). Conviene incorporarlo al
  contrato, junto con el procedimiento de revisión de las causas ajenas que declara el comercio y
  cómo puede pedir que se reclasifique un caso.
- **Rol de cada parte en el tratamiento de datos**, uso permitido de los datos del comprador
  (solo para vender, facturar y entregar; publicidad solo con consentimiento separado),
  confidencialidad, seguridad y destrucción.
- Gastos de devolución por arrepentimiento, garantías, cambios y cancelaciones del comercio.
- Suspensión, baja e indemnidades.

### Competencia
- **Precio al consumidor.** En la demo el precio que ve el cliente es el del catálogo de
  CanCat y el comercio vende a ese precio. Si los comercios son revendedores independientes,
  imponer el precio de reventa puede tener riesgo bajo la Ley 27.442 de Defensa de la
  Competencia. Hay que decidir quién fija el precio y bajo qué figura (por ejemplo,
  comisión, consignación o precio sugerido). Por pedido expreso, el puntaje **no** usa el
  precio de reventa ni castiga al comercio por él.
- **Programa mayorista:** que sus beneficios no condicionen la asignación (el código ya lo
  impide) y revisar eventuales cláusulas de exclusividad.

### Consumidor y comercio electrónico
- Información previa obligatoria en contratos a distancia (CCyC, arts. 1100 y 1105 a 1116;
  Ley 24.240, art. 4): verificar que la pantalla de revisión
  (`src/web/routes/store.ts`, estado `aceptado_por_comercio`) cumple todo lo exigido.
- **Botón de arrepentimiento.** Normas revisadas el 2026-12-02 en fuentes oficiales:
  - Ley 24.240, art. 34 (texto según Ley 26.361): 10 días corridos desde la entrega del
    bien o la celebración del contrato, lo último que ocurra; no se puede renunciar; los
    gastos de devolución son del vendedor.
    [Texto actualizado](https://www.argentina.gob.ar/normativa/nacional/ley-24240-638/actualizacion).
  - CCyC, arts. 1110 a 1116 (revocación y excepciones del art. 1116).
  - Disposición SSDCyLC 954/2025 (B.O. 04/09/2025), que **derogó la Res. SCI 424/2020**:
    enlace "Botón de arrepentimiento" visible desde el primer acceso, sin registración ni
    trámite adicional, código de gestión dentro de las 24 h, excepciones del art. 3 (art.
    1116 CCyC, bienes usados o consumidos, compras para reventa, perecederos) y atención
    con horario mínimo (art. 6).
    [Boletín Oficial](https://www.boletinoficial.gob.ar/detalleAviso/primera/330827/20250904).
  - Disposición DNDCyAC 3/2026 (B.O. 06/02/2026): el proveedor puede prever pasos
    razonables de verificación de identidad, con finalidad exclusiva de seguridad.
    [Texto](https://www.argentina.gob.ar/normativa/nacional/disposici%C3%B3n-3-2026-423007/texto).
    Convive en tensión con la prohibición de "trámite adicional" de la 954/2025.
  - La página informativa [Derecho Fácil](https://www.argentina.gob.ar/justicia/derechofacil/leysimple/boton-arrepentimiento)
    todavía cita la Res. 424/2020: no usarla como fuente única.

  Qué hace el sistema: botón en el encabezado de todas las páginas, sin login; pide nombre,
  correo y, si lo tiene, el número de pedido; muestra el código en el momento y lo envía por
  correo; nunca rechaza automáticamente (las excepciones las evalúa una persona). **No**
  agrega verificación de identidad. A validar por un abogado: si conviene usarla, cómo
  aplicar las excepciones a piedras, arenas y snacks abiertos, quién responde (CanCat o el
  comercio) y cómo se reintegra el dinero cuando haya procesador de pagos.
- **Identidad del vendedor en letra chica.** Por decisión de negocio, la experiencia es "le
  compro a CanCat": la derivación a un comercio no se explica en pantalla y los datos del
  vendedor (razón social, CUIT, IVA, domicilio, contacto) aparecen en una línea de letra chica
  junto a la aceptación de términos y en el cierre. Validar si eso alcanza como información
  previa y si el operador (CanCat) debe figurar con más peso frente al consumidor.
- Garantía legal (Ley 24.240, arts. 11 y siguientes): confirmar a qué productos aplica
  y qué texto mostrar.
- Enlaces y leyendas obligatorias: autoridad de defensa del consumidor, datos del
  proveedor, términos. Revisar la normativa vigente y local (CABA, PBA).
- Cláusulas abusivas (Ley 24.240, art. 37) y trato digno en los textos.
- Productos regulados y habilitación de los comercios. El catálogo actual de CanCat
  (piedras, arenas, paños, accesorios, juguetes y snacks) incluye snacks comestibles:
  confirmar requisitos de rotulado y registro.

### Datos personales (Ley 25.326)
- Inscribir las bases de datos ante la Agencia de Acceso a la Información Pública.
- Base legal para comunicar datos al comercio vendedor y forma de informarlo. El texto de
  `/legales/privacidad` es un borrador.
- Consentimiento separado para publicidad del comercio: está implementado como casilla
  opcional y desmarcada. Hay que confirmar que alcanza y cómo se revoca.
- Plazos de conservación, transferencias internacionales según los proveedores de nube,
  correo y pagos, y medidas de seguridad.
- **Correo del comprador (validar antes de operar con pedidos reales).** Decisión de negocio:
  el correo queda en CanCat y no se comparte con el comercio; CanCat centraliza las
  comunicaciones y, si el circuito lo permite, le hace llegar al comprador la factura del
  vendedor. Confirmar si ese circuito sirve para la atención al comprador o si alguna
  comunicación exige compartir el correo. Si hiciera falta, debe ser una excepción explícita,
  informada al comprador y limitada a ese uso. El código hoy no la habilita.

## Para el contador

- **Quién factura y quién cobra.** En el modelo pedido, el comercio vende y factura con su
  CUIT. Si CanCat cobra en su cuenta y después transfiere al comercio, el fisco podría
  considerar que CanCat vendió o que actúa como intermediario. Eso cambia el IVA, Ingresos
  Brutos y la facturación. Conviene evaluar un procesador con **pago dividido (split)** o
  cobro directo del comercio.
- **Ventas directas de CanCat (respaldo).** En esos pedidos CanCat factura al consumidor con su
  CUIT: definir tipo de comprobante, IVA e Ingresos Brutos de la venta minorista, y cómo convive
  con su operación mayorista y con el cobro de los pedidos de comercios.
- **Ingresos de CanCat:** comisión, fee por pedido, margen mayorista u otro. Definir cómo se
  facturan a los comercios.
- **Facturación al consumidor:** tipo de comprobante según la condición del comercio,
  identificación del comprador según el monto (la demo pide DNI/CUIT como opcional),
  discriminación de impuestos (verificar el Régimen de Transparencia Fiscal al Consumidor,
  Ley 27.743) y facturación del envío.
- **Notas de crédito y reintegros** por arrepentimiento, cancelación o faltante.
- **Regímenes de retención y percepción** que apliquen a procesadores de pago y plataformas,
  y **Convenio Multilateral** si se opera en varias jurisdicciones.
- **Programa mayorista:** tratamiento de descuentos y bonificaciones por volumen.
- Precios "IVA incluido": confirmar la leyenda y su cálculo.
- **Entrega de la factura sin compartir el correo (validar antes de operar).** El vendedor
  factura, pero no recibe el correo del comprador: CanCat se lo haría llegar. Confirmar si eso
  es válido para la facturación electrónica o si exige compartir el correo con el comercio; en
  ese caso, solo como excepción explícita, informada al comprador y limitada a ese uso.

## Decisiones de negocio que bloquean la operación real

| Tema | Estado en la demo | Qué falta |
| --- | --- | --- |
| Procesador de pagos | `pendiente` (no cobra) o `demo` (simulado) | Elegir procesador con autorización y captura diferida y split; titular del cobro; credenciales |
| Factura | El comercio informa el comprobante a mano, sin verificación | Verificación del comprobante o integración |
| Correo | Cola local sin envío | Proveedor transaccional y dominio |
| Correo del comprador | Queda en CanCat; el comercio no lo ve | Validación de abogado y contador del circuito de factura y atención; cualquier excepción, explícita, informada y limitada |
| CanCat como vendedor directo (respaldo) | Apagado por defecto (`cancatFallbackMinutes = 0`), configurable; datos legales y depósito `PENDIENTE` | Validación legal y fiscal; datos de facturación, depósito e inventario reales |
| Datos legales de CanCat | `PENDIENTE` en `src/config/defaults.ts` | Razón social, CUIT, domicilio, casilla y horario de atención |
| Autenticación de comercios | Solo demo, sin contraseña | Usuarios por comercio |
| Política de cambios comerciales | `PENDIENTE` | Definición comercial |
| Conservación de datos | `PENDIENTE` | Plazo según asesoramiento |
| Comisiones de referentes | Cálculo y liquidación mensual para revisión manual; sin transferencias; % de demostración | Tratamiento fiscal (cómo factura el referente, retenciones, IVA por producto) con el contador; contrato de referido y aspecto laboral con el abogado |
| Operador logístico y peso y medidas | Operador simulado; peso y medidas simulados por categoría | Contrato del operador; datos del fabricante por SKU; geocodificación del domicilio |

El listado completo de bloqueos, con quién decide y qué prueba cierra cada uno, está en `docs/checklist-salida-piloto.md`.
