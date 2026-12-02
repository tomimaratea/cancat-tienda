/**
 * Estados del pedido. Un solo campo de estado por dimensión:
 *  - orders.status: ciclo comercial del pedido (esta máquina de estados).
 *  - orders.payment_status: lo que el procesador de pagos confirmó (o simulacion_demo en la demo).
 *  - orders.invoice_status: emisión de la factura por el comercio vendedor.
 */
export const ORDER_STATUS = {
  RECIBIDO: 'recibido',
  BUSCANDO_COMERCIO: 'buscando_comercio',
  ACEPTADO_POR_COMERCIO: 'aceptado_por_comercio',
  CONFIRMADO: 'confirmado',
  /** Solo demo: recorrido completado sin procesador de pagos. NO es una compra confirmada. */
  DEMO_COMPLETADA: 'demo_completada',
  ENVIADO: 'enviado',
  LISTO_PARA_RETIRO: 'listo_para_retiro',
  ENTREGADO: 'entregado',
  CANCELADO: 'cancelado',
  ARREPENTIMIENTO_SOLICITADO: 'arrepentimiento_solicitado',
} as const;
export type OrderStatus = (typeof ORDER_STATUS)[keyof typeof ORDER_STATUS];

const S = ORDER_STATUS;

/** Transiciones permitidas. Cualquier otra lanza error. */
export const TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  [S.RECIBIDO]: [S.BUSCANDO_COMERCIO, S.CANCELADO],
  [S.BUSCANDO_COMERCIO]: [S.ACEPTADO_POR_COMERCIO, S.CANCELADO],
  // El comercio aceptó y reservó stock; falta que el cliente revise y pague.
  // Volver a buscar: el vendedor que aceptó no puede cumplir y todavía no se cobró nada.
  [S.ACEPTADO_POR_COMERCIO]: [S.CONFIRMADO, S.DEMO_COMPLETADA, S.CANCELADO, S.BUSCANDO_COMERCIO],
  [S.CONFIRMADO]: [S.ENVIADO, S.LISTO_PARA_RETIRO, S.CANCELADO, S.ARREPENTIMIENTO_SOLICITADO],
  // En la demo el recorrido sigue (envío, retiro, entrega) con el pedido marcado is_simulation = 1.
  [S.DEMO_COMPLETADA]: [S.ENVIADO, S.LISTO_PARA_RETIRO, S.CANCELADO, S.ARREPENTIMIENTO_SOLICITADO],
  [S.ENVIADO]: [S.ENTREGADO, S.ARREPENTIMIENTO_SOLICITADO],
  [S.LISTO_PARA_RETIRO]: [S.ENTREGADO, S.CANCELADO, S.ARREPENTIMIENTO_SOLICITADO],
  [S.ENTREGADO]: [S.ARREPENTIMIENTO_SOLICITADO],
  [S.CANCELADO]: [],
  [S.ARREPENTIMIENTO_SOLICITADO]: [],
};

export function canTransition(from: OrderStatus, to: OrderStatus): boolean {
  return TRANSITIONS[from]?.includes(to) ?? false;
}

export const STATUS_LABEL: Record<OrderStatus, string> = {
  [S.RECIBIDO]: 'Recibido',
  [S.BUSCANDO_COMERCIO]: 'Confirmando disponibilidad',
  [S.ACEPTADO_POR_COMERCIO]: 'Comercio encontrado: revisá el pedido',
  [S.CONFIRMADO]: 'Confirmado',
  [S.DEMO_COMPLETADA]: 'Demo completada (no es una compra)',
  [S.ENVIADO]: 'Enviado',
  [S.LISTO_PARA_RETIRO]: 'Listo para retirar',
  [S.ENTREGADO]: 'Entregado',
  [S.CANCELADO]: 'Cancelado',
  [S.ARREPENTIMIENTO_SOLICITADO]: 'Arrepentimiento solicitado',
};

export const PAYMENT_STATUS = {
  NO_INICIADO: 'no_iniciado',
  INTEGRACION_PENDIENTE: 'integracion_pendiente',
  RECHAZADO: 'rechazado',
  AUTORIZADO: 'autorizado',
  CAPTURADO: 'capturado',
  ANULADO: 'anulado',
  /** Hay que devolver dinero y el procesador no lo permite automáticamente: gestión manual. */
  DEVOLUCION_PENDIENTE: 'devolucion_pendiente',
  DEVUELTO: 'devuelto',
  /**
   * Solo en modo demostración: el paso de pago se simuló SIN procesador. No hubo
   * autorización ni captura ni dinero. Nunca se informa como cobro.
   */
  SIMULACION_DEMO: 'simulacion_demo',
} as const;
export type PaymentStatus = (typeof PAYMENT_STATUS)[keyof typeof PAYMENT_STATUS];

export const INVOICE_STATUS = {
  NO_CORRESPONDE: 'no_corresponde',
  PENDIENTE_EMISION: 'pendiente_emision_por_comercio',
  INFORMADA_POR_COMERCIO: 'informada_por_comercio',
} as const;

export const CANCEL_REASON = {
  SIN_COMERCIO: 'sin_comercio_disponible',
  PLAZO_VENCIDO: 'plazo_confirmacion_vencido',
  RESERVA_VENCIDA: 'reserva_vencida_sin_pago',
  PAGO_RECHAZADO: 'pago_rechazado',
  COMERCIO_CANCELO: 'cancelado_por_comercio',
  CLIENTE_CANCELO: 'cancelado_por_cliente',
} as const;
