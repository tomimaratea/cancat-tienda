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
  /** Minutos que tiene un comercio para aceptar y confirmar stock. */
  offerTimeoutMinutes: number;
  /** Intentos máximos antes de declarar que ningún comercio puede tomar el pedido. */
  maxAttempts: number;
  /** Antigüedad máxima del inventario declarado para considerarlo confiable. */
  maxInventoryAgeHours: number;
  /** Minutos que se reserva el stock aceptado mientras el cliente completa el pago. */
  reservationMinutes: number;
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
  offerTimeoutMinutes: 15,
  maxAttempts: 5,
  maxInventoryAgeHours: 72,
  reservationMinutes: 30,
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
  paymentMethodsDescription:
    'Tarjeta de crédito o débito y otros medios que habilite el procesador de pagos (a definir: integración de pagos pendiente).',
  consumerAgencyUrl: 'https://www.argentina.gob.ar/produccion/defensadelconsumidor',
};
