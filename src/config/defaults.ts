/**
 * Configuración inicial del negocio.
 *
 * Los parámetros de asignación se copian a la tabla `config_versions` al crear la base
 * y desde ahí se administran (con historial) en /admin/config. Este archivo es la ÚNICA
 * fuente de los valores por defecto: el resto del código lee la versión activa.
 */

export const SCORE_FACTORS = [
  'inventario',
  'aceptacion_y_plazos',
  'incumplimientos',
  'atencion_posventa',
  'capacitacion_marca',
] as const;
export type ScoreFactor = (typeof SCORE_FACTORS)[number];

/**
 * Motivos codificados por los que un comercio no toma un pedido.
 * `cuentaComoStock` = el motivo afecta el factor de inventario (confiabilidad del stock declarado).
 * Los demás afectan solo la tasa de aceptación. Ninguno se relaciona con precios.
 */
export const REJECTION_REASONS = {
  sin_stock: { label: 'Sin stock suficiente', cuentaComoStock: true },
  producto_danado_o_vencido: { label: 'Producto dañado o vencido', cuentaComoStock: true },
  sin_logistica: { label: 'Sin repartidor / logística disponible', cuentaComoStock: false },
  capacidad_completa: { label: 'Capacidad del día completa', cuentaComoStock: false },
  fuera_de_horario: { label: 'Fuera del horario de atención', cuentaComoStock: false },
  zona_no_cubierta_hoy: { label: 'No llega a esa zona hoy', cuentaComoStock: false },
  local_cerrado_imprevisto: { label: 'Local cerrado / imprevisto operativo', cuentaComoStock: false },
  otro: { label: 'Otro (detallar)', cuentaComoStock: false },
} as const;
export type RejectionCode = keyof typeof REJECTION_REASONS;
export const NO_RESPONSE_LABEL = 'Sin respuesta en plazo';

/**
 * Quién causó una falta (rechazo, cancelación, falta de entrega, faltante o reclamo).
 * Solo lo que es responsabilidad del COMERCIO cuenta en su puntaje. Lo causado por el
 * comprador, CanCat, el operador logístico o fuerza mayor no se le atribuye, y "a determinar"
 * queda neutro hasta que una persona de CanCat lo clasifique con evidencia.
 */
export const RESPONSIBLES = {
  comercio: 'Comercio',
  comprador: 'Comprador',
  cancat: 'CanCat',
  operador_logistico: 'Operador logístico',
  fuerza_mayor: 'Fuerza mayor',
  a_determinar: 'A determinar (revisión de CanCat)',
} as const;
export type Responsible = keyof typeof RESPONSIBLES;

/** Tipos de eventos de falta que se analizan en el panel interno. */
export const ISSUE_KINDS = {
  rechazo: 'Rechazo de la oferta',
  sin_stock: 'Faltante de stock al ofrecer',
  sin_respuesta: 'Sin respuesta en plazo',
  cancelacion: 'Cancelación',
  falta_entrega: 'Falta de entrega',
  faltante: 'Faltante en la entrega',
  reclamo: 'Reclamo procedente',
} as const;
export type IssueKind = keyof typeof ISSUE_KINDS;

export interface IssueReasonDef {
  code: string;
  label: string;
  /** Responsable por defecto. CanCat puede reclasificar cada caso con evidencia. */
  responsible: Responsible;
  /** En qué tipos de evento se puede usar. */
  kinds: IssueKind[];
  /** Afecta la confiabilidad del stock declarado (factor inventario). */
  countsAsStock: boolean;
  /** Lo registra el sistema; el comercio no lo puede elegir. */
  systemOnly: boolean;
  /** Exige un detalle escrito. */
  requiresDetail: boolean;
}

/**
 * Catálogo inicial de motivos. Se copia a la tabla `issue_reasons` al crear la base y desde
 * ahí se administra en /admin/motivos (etiqueta, responsable por defecto, activo y nuevos
 * motivos). Los códigos existentes de REJECTION_REASONS se conservan.
 */
const R = (
  code: string, label: string, responsible: Responsible, kinds: IssueKind[],
  opts: { stock?: boolean; system?: boolean; detail?: boolean } = {},
): IssueReasonDef => ({ code, label, responsible, kinds, countsAsStock: !!opts.stock, systemOnly: !!opts.system, requiresDetail: !!opts.detail });

export const DEFAULT_ISSUE_REASONS: IssueReasonDef[] = [
  R('sin_stock', 'Stock incorrecto o insuficiente', 'comercio', ['rechazo', 'sin_stock', 'cancelacion', 'falta_entrega'], { stock: true }),
  R('producto_danado_o_vencido', 'Producto dañado o vencido', 'comercio', ['rechazo', 'sin_stock', 'cancelacion', 'falta_entrega'], { stock: true }),
  R('faltante_en_entrega', 'Entregó menos unidades o productos', 'comercio', ['faltante'], { stock: true }),
  R('sin_respuesta', 'Comercio sin respuesta en plazo', 'comercio', ['sin_respuesta'], { system: true }),
  R('capacidad_completa', 'Capacidad del día agotada', 'comercio', ['rechazo', 'cancelacion']),
  R('sin_logistica', 'Sin repartidor propio disponible', 'comercio', ['rechazo', 'cancelacion', 'falta_entrega']),
  R('fuera_de_horario', 'Fuera del horario de atención', 'comercio', ['rechazo']),
  R('zona_no_cubierta_hoy', 'No llega a esa zona hoy', 'comercio', ['rechazo']),
  R('local_cerrado_imprevisto', 'Local cerrado o imprevisto operativo', 'comercio', ['rechazo', 'cancelacion', 'falta_entrega']),
  R('reclamo_procedente', 'Reclamo procedente del comprador', 'comercio', ['reclamo']),
  R('problema_logistico', 'Problema del operador logístico', 'operador_logistico', ['rechazo', 'cancelacion', 'falta_entrega']),
  R('direccion_incompleta', 'Dirección incompleta o comprador ausente', 'comprador', ['cancelacion', 'falta_entrega']),
  R('cancelacion_comprador', 'Cancelación del comprador', 'comprador', ['cancelacion']),
  R('reserva_vencida_sin_pago', 'El comprador no completó el pago a tiempo', 'comprador', ['cancelacion'], { system: true }),
  R('pago_rechazado', 'Pago rechazado', 'a_determinar', ['cancelacion'], { system: true }),
  R('sin_comercio_disponible', 'Ningún comercio disponible para el pedido', 'cancat', ['cancelacion'], { system: true }),
  R('plazo_confirmacion_vencido', 'Venció el plazo total para confirmar un comercio', 'cancat', ['cancelacion'], { system: true }),
  R('comprador_informa_no_recibido', 'El comprador informa un problema con la entrega', 'a_determinar', ['falta_entrega'], { system: true }),
  R('error_cancat', 'Error de CanCat o de la plataforma', 'cancat', ['rechazo', 'cancelacion', 'falta_entrega']),
  R('fuerza_mayor', 'Fuerza mayor (clima, corte de servicios, etc.)', 'fuerza_mayor', ['rechazo', 'cancelacion', 'falta_entrega']),
  R('otro', 'Otro motivo documentado', 'a_determinar', ['rechazo', 'cancelacion', 'falta_entrega', 'faltante', 'reclamo'], { detail: true }),
];

export interface AssignmentConfig {
  /** Pesos de cada factor del puntaje. Deben sumar 1. */
  weights: Record<ScoreFactor, number>;
  /** Pesos internos de los sub-indicadores de cada factor (cada grupo suma 1). */
  subWeights: {
    inventario: { confiabilidad_stock: number; frescura_actualizacion: number };
    aceptacion_y_plazos: { aceptacion_en_plazo: number; cumplimiento_en_plazo: number };
    capacitacion_marca: { capacitacion: number; auditoria_marca: number };
  };
  /**
   * Suavizado bayesiano: un comercio sin historial arranca en `prior` y se acerca a su
   * desempeño real a medida que acumula `priorWeight` observaciones.
   */
  prior: number;
  priorWeight: number;
  /** Tasa de incumplimientos atribuibles (sobre pedidos cumplidos) a la que el factor llega a 0. */
  incidentRateForZero: number;
  /** Ventana de días para medir desempeño. */
  metricsWindowDays: number;
  /** Antigüedad máxima de un puntaje antes de recalcularlo. */
  scoreMaxAgeHours: number;
  /** Puntaje mínimo (0-100) para ser elegible. */
  minScore: number;
  /** Ancho de banda de "desempeño equivalente": puntajes en la misma banda rotan entre sí. */
  equivalenceBandPoints: number;
  /** Ventana usada para la rotación (pedidos aceptados recientemente). */
  rotationWindowDays: number;
  /** Minutos que tiene cada comercio para aceptar y confirmar stock (nunca más que el tiempo total restante). */
  offerTimeoutMinutes: number;
  /** Plazo TOTAL para confirmar un comercio, sumando todos los intentos. Vencido, no se cobra y se avisa al comprador. */
  assignmentTotalMinutes: number;
  /** Duración de cada franja horaria para el cupo real por franja de cada comercio (merchants.orders_per_slot). */
  capacitySlotHours: number;
  /** Intentos máximos antes de declarar que ningún comercio puede tomar el pedido. */
  maxAttempts: number;
  /** Antigüedad máxima del inventario declarado para considerarlo confiable. */
  maxInventoryAgeHours: number;
  /** Minutos que se reserva el stock aceptado mientras el cliente completa el pago. */
  reservationMinutes: number;
  /**
   * Regla de arranque: 1 de cada N pedidos de cada zona se ofrece primero a un comercio nuevo
   * elegible. 0 la desactiva. No cambia el ranking general.
   */
  newMerchantOfferEvery: number;
  /** Ofertas con resultado evaluable a partir de las cuales el comercio deja de ser nuevo. */
  newMerchantThresholdOffers: number;
  /** Radio (km) alrededor del domicilio del pedido que define su zona para la regla de arranque. */
  newMerchantZoneRadiusKm: number;
  /**
   * Respaldo de última instancia: si ningún comercio acepta el pedido en estos minutos (o se
   * agotan antes), se ofrece a CanCat como vendedor directo. 0 lo desactiva.
   * PENDIENTE de validación legal y fiscal: cambia quién vende y factura.
   */
  cancatFallbackMinutes: number;
  /** Horas que tiene el revisor interno para resolver un caso sin responsable (a determinar). */
  issueReviewHours?: number;
}

export const DEFAULT_ASSIGNMENT_CONFIG: AssignmentConfig = {
  weights: {
    inventario: 0.3,
    aceptacion_y_plazos: 0.25,
    incumplimientos: 0.2,
    atencion_posventa: 0.15,
    capacitacion_marca: 0.1,
  },
  subWeights: {
    inventario: { confiabilidad_stock: 0.6, frescura_actualizacion: 0.4 },
    aceptacion_y_plazos: { aceptacion_en_plazo: 0.5, cumplimiento_en_plazo: 0.5 },
    capacitacion_marca: { capacitacion: 0.5, auditoria_marca: 0.5 },
  },
  prior: 0.75,
  priorWeight: 5,
  incidentRateForZero: 0.2,
  metricsWindowDays: 90,
  scoreMaxAgeHours: 24,
  minScore: 40,
  equivalenceBandPoints: 5,
  rotationWindowDays: 7,
  offerTimeoutMinutes: 2,
  assignmentTotalMinutes: 5,
  capacitySlotHours: 4,
  maxAttempts: 5,
  maxInventoryAgeHours: 24,
  reservationMinutes: 30,
  newMerchantOfferEvery: 10,
  newMerchantThresholdOffers: 10,
  newMerchantZoneRadiusKm: 5,
  cancatFallbackMinutes: 0,
  issueReviewHours: 48,
};

/**
 * Datos de la tienda y del derecho de arrepentimiento.
 * Los valores marcados PENDIENTE requieren una decisión o dato real de CanCat:
 * no se inventan.
 */
export const STORE_CONFIG = {
  brand: 'CanCat',
  /** Datos legales de CanCat como operador de la plataforma. */
  operator: {
    legalName: 'PENDIENTE: razón social de CanCat',
    cuit: 'PENDIENTE',
    address: 'PENDIENTE: domicilio legal',
  },
  support: {
    email: 'PENDIENTE: casilla de atención de CanCat',
    /** Disp. 954/2025 art. 6: si la atención es solo electrónica o telefónica, al menos 8 h en días hábiles. */
    hours: 'PENDIENTE: horario de atención',
    /** Canal web propio, siempre disponible. */
    webPath: '/ayuda',
    /** Plazo comprometido para resolver una derivación al comercio. */
    slaHours: 48,
  },
  /**
   * Ley 24.240 art. 34 (texto según Ley 26.361) y CCyC art. 1110: 10 días corridos desde la
   * celebración del contrato o la entrega del bien, lo último que ocurra; gastos de devolución a
   * cargo del vendedor. Botón: Disposición SSDCyLC 954/2025 (derogó la Res. SCI 424/2020):
   * sin registración ni trámite adicional y código de gestión dentro de 24 h. La Disposición
   * DNDCyAC 3/2026 permite al proveedor prever pasos razonables de verificación de identidad;
   * acá NO se agregan: el correo solo se usa para vincular la solicitud con el pedido.
   * Configurable para que lo valide un abogado; el sistema NUNCA rechaza automáticamente.
   */
  withdrawalDays: 10,
  currency: 'ARS',
  /**
   * Los precios del catálogo son orientativos: CanCat no publica una lista de precios al
   * público. Mientras sea true, la tienda los rotula "Precio de referencia".
   */
  pricesAreReference: true,
  /**
   * Comisiones a referentes (paseadores y adiestradores). La base excluye IVA con esta alícuota
   * general. PENDIENTE de validar con el contador (alícuota por producto, tratamiento fiscal).
   */
  referral: { ivaRate: 0.21, defaultPctDemo: 5, cookieDays: 30 },
  /** Categorías que arrancan con retiro en local como opción inicial (bultos pesados; envío a confirmar). */
  pickupFirstCategories: ['Piedras sílicas', 'Aglomerantes'] as string[],
  /**
   * Solo en modo demo: si nadie responde la oferta desde la vista Comercio, el comercio ficticio
   * la acepta solo después de estos segundos, para que el recorrido del comprador no quede
   * esperando. 0 lo desactiva.
   */
  demoAutoAcceptSeconds: 0,
  paymentMethodsDescription:
    'Tarjeta de crédito o débito y otros medios que habilite el procesador de pagos (a definir: integración de pagos pendiente).',
  consumerAgencyUrl: 'https://www.argentina.gob.ar/produccion/defensadelconsumidor',
};
