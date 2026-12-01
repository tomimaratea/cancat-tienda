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

### Contrato entre CanCat y los comercios asociados
- Obligación de aceptar o rechazar dentro del plazo (hoy 15 min, configurable), confirmar
  stock y mantener el inventario actualizado.
- Plazos de entrega comprometidos, capacidad diaria, cobertura y costo de envío que informa
  cada comercio.
- **Criterios de puntuación y asignación:** que estén en el contrato, sean objetivos y
  verificables (los pesos están en `src/config/defaults.ts`), y definir cómo se notifican los
  cambios y cómo puede el comercio pedir revisión de un incumplimiento que se le atribuyó.
- Estándares de marca y capacitación auditables, con evidencia.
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
- **Botón de arrepentimiento** (Res. SCI 424/2020): ubicación, ausencia de registro previo,
  plazo de entrega del código de gestión, cómputo del plazo (CCyC art. 1110, Ley 24.240
  art. 34: 10 días corridos desde la celebración o la entrega, lo último). En la demo, la
  solicitud nunca se rechaza automáticamente y el código se muestra en el momento.
- Garantía legal (Ley 24.240, arts. 11 y siguientes): confirmar a qué productos aplica
  (los alimentos son consumibles) y qué texto mostrar.
- Enlaces y leyendas obligatorias: autoridad de defensa del consumidor, datos del
  proveedor, términos. Revisar la normativa vigente y local (CABA, PBA).
- Cláusulas abusivas (Ley 24.240, art. 37) y trato digno en los textos.
- Productos regulados (por ejemplo, alimentos balanceados con registro SENASA) y
  habilitación de los comercios.

### Datos personales (Ley 25.326)
- Inscribir las bases de datos ante la Agencia de Acceso a la Información Pública.
- Base legal para comunicar datos al comercio vendedor y forma de informarlo. El texto de
  `/legales/privacidad` es un borrador.
- Consentimiento separado para publicidad del comercio: está implementado como casilla
  opcional y desmarcada. Hay que confirmar que alcanza y cómo se revoca.
- Plazos de conservación, transferencias internacionales según los proveedores de nube,
  correo y pagos, y medidas de seguridad.

## Para el contador

- **Quién factura y quién cobra.** En el modelo pedido, el comercio vende y factura con su
  CUIT. Si CanCat cobra en su cuenta y después transfiere al comercio, el fisco podría
  considerar que CanCat vendió o que actúa como intermediario. Eso cambia el IVA, Ingresos
  Brutos y la facturación. Conviene evaluar un procesador con **pago dividido (split)** o
  cobro directo del comercio.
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

## Decisiones de negocio que bloquean la operación real

| Tema | Estado en la demo | Qué falta |
| --- | --- | --- |
| Procesador de pagos | `pendiente` (no cobra) o `demo` (simulado) | Elegir procesador con autorización y captura diferida y split; titular del cobro; credenciales |
| Factura | El comercio informa el comprobante a mano, sin verificación | Verificación del comprobante o integración |
| Correo | Cola local sin envío | Proveedor transaccional y dominio |
| Datos legales de CanCat | `PENDIENTE` en `src/config/defaults.ts` | Razón social, CUIT, domicilio, casilla y horario de atención |
| Autenticación de comercios | Solo demo, sin contraseña | Usuarios por comercio |
| Política de cambios comerciales | `PENDIENTE` | Definición comercial |
| Conservación de datos | `PENDIENTE` | Plazo según asesoramiento |
