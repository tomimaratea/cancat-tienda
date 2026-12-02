# Logística de entregas: opciones para la zona piloto (El Cantón, 15 km)

**Punto de partida (decisión de Tomi, 2026-12-02):** las entregas se tercerizan, salvo que CanCat
o el comercio tengan flota propia. El código ya soporta las dos modalidades por comercio
(`merchants.delivery_mode = 'propia' | 'tercerizada'`) y el operador queda detrás de la interfaz
`LogisticsProvider` (`src/integrations/logistics.ts`). En la demo se usa un operador
**simulado** con tarifas y seguimiento ficticios.

> Las tarifas, plazos y coberturas de cualquier operador real hay que pedirlas y confirmarlas.
> Este documento no cotiza ni recomienda una empresa en particular.

## Modelos posibles

| Modelo | Cómo funciona | A favor | En contra | Encaja si… |
| --- | --- | --- | --- | --- |
| **1. Reparto propio del comercio** | El pet shop entrega con su moto o camioneta (ya pasa en muchos locales). | Sin integración; costo conocido; el comercio ya lo hace. | Calidad y horarios desparejos; difícil medir plazos. | Comercios con delivery propio en su barrio. |
| **2. Mensajería on-demand** (apps de envíos en moto o auto, mismo día) | Se pide un retiro en el local al aceptar el pedido y se entrega en 1 a 3 h. | Rápido; tracking en vivo; API disponible en las grandes. | Costo por envío alto en distancias largas; bultos pesados (varias bolsas de piedras o arenas) pueden requerir auto. | Pedidos urgentes o de bajo peso; barrios cerrados cercanos. |
| **3. Paquetería de última milla** (envíos programados, 24 a 48 h) | Se retira en lotes de los comercios y se entrega al día siguiente. | Más barato por envío; maneja bultos pesados. | Más lento; ventanas de retiro fijas. | Piedras sanitarias, arenas y paños, que son los productos más pesados del catálogo. |
| **4. Flota contratada por CanCat** (fletero o cadete por zona) | CanCat contrata 1 o 2 repartidores para la zona piloto y hace rutas diarias. | Control de la experiencia y de la marca; costo por envío baja con volumen. | Costo fijo; CanCat asume la operación y riesgos laborales y de seguro. | Volumen sostenido en barrios concentrados (El Cantón, San Matías, Puertos). |

**Sugerencia para el piloto:** combinar el modelo 1 para los comercios que ya reparten con el 3
para el resto, y medir en el tablero (tiempos, rechazos por "Sin repartidor / logística
disponible" y reclamos). Si los barrios cerrados concentran el volumen, evaluar el 4.

## Barrios cerrados

El Cantón, San Matías y Puertos tienen control de acceso. Hay que resolver:
- autorización de ingreso del repartidor (lista previa, código o llamado al propietario);
- horarios permitidos de ingreso;
- entrega en guardia o en la puerta (y quién firma la recepción);
- un campo "lote / barrio" en el checkout (hoy se carga en "Indicaciones para la entrega").

## Decisiones pendientes

1. **Quién contrata y paga al operador:** el comercio vendedor o CanCat. Cambia quién factura
   el envío al cliente y el tratamiento fiscal (ver `docs/revision-legal-y-fiscal.md`).
2. **Quién cobra el envío al cliente** y si hay envío gratis desde cierto monto (y quién lo absorbe).
3. **Responsabilidad por daños o pérdidas** en tránsito y seguro de la carga.
4. **SLA por zona** (mismo día o 24 a 48 h) para medir "entregas a tiempo" en el puntaje.

## Qué ya hace el sistema

- Cada comercio declara si reparte por su cuenta o con tercero.
- Si es tercerizado, la elegibilidad exige que el operador **cotice** ese destino. Si no hay
  operador o no cubre, el comercio no es elegible para envío (queda como motivo en la auditoría).
- El costo de envío que ve el cliente sale de la cotización.
- Al confirmar la compra se crea el envío. Cuando el comercio marca "enviado" el operador lo
  retira y el seguimiento avanza hasta "entregado" (simulado en la demo).
- El comercio puede rechazar con el motivo "Sin repartidor / logística disponible", que se
  mide por separado en el tablero.

## Para conectar un operador real

Implementar `LogisticsProvider` con: tarifario o cotización por zona, alta de envío con retiro
en el local, webhook o consulta de estados y manejo de fallas (ausente, rechazo, devolución).
Hacen falta credenciales del operador y una cuenta a nombre de quien lo contrate.
