# Checklist de salida del piloto

**Estado: el piloto NO está listo para cobrar.** El cobro real sigue bloqueado: la tienda solo
funciona con el procesador `pendiente` (no cobra) o `demo` (simulado, solo con `DEMO_MODE=true`).
No hay ningún proveedor elegido. Cada punto se cierra con la prueba indicada, no con una decisión
verbal. Este documento no es un dictamen legal ni contable.

Las personas de la columna "Quién decide" son roles a confirmar por CanCat: el documento no
asigna nombres.

| # | Tema | Estado hoy | Quién decide | Prueba que lo cierra |
| --- | --- | --- | --- | --- |
| 1 | Cobro y liquidación por comercio | Sin procesador. El comercio vende y factura; falta definir quién es titular del cobro y cómo llega el dinero a cada comercio (split, cuenta por comercio o cobro de CanCat y liquidación). | Dirección de CanCat, con contador y abogado | Contrato firmado con el procesador; cuenta o esquema de split por comercio verificado; un pago de prueba en el entorno de prueba del procesador con autorización, captura y liquidación conciliada contra el pedido. |
| 2 | Devoluciones y contracargos | Se registran devoluciones (parciales o totales) en el panel, sin ejecutar reintegros. Un pedido cobrado que el comercio cancela pasa a "devolución pendiente" y se deriva a atención. | Dirección de CanCat y abogado (quién absorbe cada caso) | Política aprobada por el abogado; reintegro y contracargo probados en el entorno de prueba del procesador; responsable y plazo definidos por escrito. |
| 3 | Factura, nota de crédito y envío al comprador | El comercio informa el número de comprobante a mano, sin verificación. No hay nota de crédito ni envío del comprobante al comprador. | Contador | Factura real de prueba emitida por un comercio piloto y entregada al comprador; nota de crédito de una devolución; circuito validado por el contador (quién emite, a nombre de quién, cómo llega). |
| 4 | Operador logístico | Sin operador. La demo usa un operador simulado. Peso y medidas por producto son **simulados** (rotulados) y deben reemplazarse por datos del fabricante. La cotización usa el centroide del código postal; no hay geocodificación del domicilio. | Dirección de CanCat (quién contrata y paga) | Contrato y credenciales del operador; peso y medidas reales cargados por SKU; una cotización real con el domicilio del comprador; seguro y procedimiento ante pérdida o rotura. |
| 5 | Accesos individuales y permisos | El panel de CanCat usa un token compartido. El ingreso de comercios es de demo, sin contraseña. Los revisores y quienes registran devoluciones escriben su nombre a mano. | Responsable técnico y dirección de CanCat | Usuarios individuales con contraseña y segundo factor; roles (CanCat, revisor, comercio); auditoría por persona en reclasificaciones, cupos, devoluciones y liquidaciones. |
| 6 | Tratamiento de datos | El correo del comprador queda en CanCat; el comercio ve nombre, teléfono y domicilio solo después de aceptar. Aviso de privacidad borrador. | Abogado | Aviso de privacidad y términos aprobados; inscripción de bases ante la AAIP si corresponde; acuerdo de tratamiento de datos firmado con cada comercio; plazo de conservación definido. |
| 7 | Responsable de posventa | Atención de CanCat con plazo configurable; derivación al comercio cuando corresponde. | Dirección de CanCat | Persona designada y horario; un reclamo de punta a punta resuelto dentro del plazo en el piloto. |
| 8 | Comisiones de referentes: tratamiento fiscal | El sistema calcula la comisión y arma la liquidación mensual para revisión manual. No transfiere dinero. Base sin IVA con alícuota general de 21 % (a validar por producto). Porcentaje general de 5 % **de demostración**. | Contador | Dictamen sobre cómo factura el referente (monotributo u otro), retenciones y alícuota de IVA por producto; porcentaje definitivo aprobado por CanCat. |
| 9 | Comisiones de referentes: aspecto laboral y contractual | Referentes de demo ficticios. | Abogado | Contrato modelo de referido que deje clara la relación (sin dependencia), condiciones de pago y baja; alta de referentes reales con sus datos fiscales. |
| 10 | Textos legales del checkout | Arrepentimiento y reclamos accesibles sin cuenta. Los textos son borradores: **no están aprobados**. | Abogado | Términos, política de cambios y devoluciones, botón de arrepentimiento y datos del vendedor revisados y aprobados por escrito. |
| 11 | Correo transaccional | Cola local, sin envío. Por eso el aviso de alternativa al comprador no se ofrece. | Responsable técnico | Proveedor verificado con dominio propio (SPF y DKIM) y una prueba de entrega. |
| 12 | Datos simulados a reemplazar | Comercios, stock, precios de referencia, peso y medidas, cupos por franja, códigos de origen, porcentaje de comisión y alícuota de IVA están rotulados como demo o simulados. | Dirección de CanCat | Datos reales cargados y revisados; ningún rótulo "simulado" o "ficticio" en los datos del piloto. |
| 13 | CanCat como vendedor de respaldo | **Apagado** (`cancatFallbackMinutes = 0`), queda configurable. | Abogado y contador | Solo se enciende con validación legal y fiscal escrita y datos reales de facturación, depósito e inventario de CanCat. |
| 14 | Imagen del QR de cada referente | El panel muestra el enlace `/r/CÓDIGO` al que apunta el QR. Generar la imagen dentro del panel requiere sumar una librería, que no se agregó. | Responsable técnico | Librería aprobada y QR impreso de prueba que abre el enlace y atribuye el pedido. |

## Lo que ya está resuelto en el código (verificado con tests)

- Plazo total de confirmación de 5 minutos (configurable) para todos los intentos; vencido el plazo no se cobra y se ofrece retiro solo si existe.
- Stock con antigüedad máxima de 24 h (configurable), revalidado al aceptar junto con la capacidad y el cupo por franja; reservas liberadas al cancelar o vencer el pago; carrito sin dividir.
- Vendedor visible junto al botón de pago, en el resumen y en la confirmación; reconfirmación si cambia el vendedor o una condición antes de cobrar; derivación a atención si ya se cobró.
- Puntaje sin doble castigo, con muestra visible; casos sin responsable fuera del puntaje hasta revisarlos, con revisor, plazo de 48 h e historial.
- Códigos de origen separados del descuento, tablero por origen, comercio y producto, y comisiones con liquidación manual.

El detalle de qué se probó está en `docs/informe-implementacion.md`.
