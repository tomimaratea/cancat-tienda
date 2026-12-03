/**
 * Interfaz con el procesador de pagos.
 *
 * El flujo de la tienda NO intenta cobrar hasta que un comercio aceptó el pedido y
 * reservó el stock. Aun así el adaptador expone autorización y captura separadas para
 * poder anular una autorización si algo falla entre ambos pasos.
 *
 * Regla: el sistema solo registra como "autorizado", "capturado", "anulado" o "devuelto"
 * lo que el proveedor confirmó. Si una operación no está soportada, se devuelve
 * `unsupported` y el pedido queda en un estado que exige gestión manual.
 */
export interface PaymentRequest {
  orderId: string;
  amountCents: number;
  currency: string;
  description: string;
  /** Identificador del comercio vendedor ante el procesador (cuenta/split). PENDIENTE de definir. */
  sellerAccountRef: string | null;
}

export type PaymentResult =
  | { result: 'ok'; reference: string; detail?: string }
  | { result: 'rejected'; detail: string }
  | { result: 'unsupported'; detail: string };

export interface PaymentGateway {
  readonly name: string;
  /**
   * processor: procesador real (autoriza y captura por separado).
   * pending: no hay procesador; no se cobra ni se confirma ninguna venta.
   * demo_simulation: demostración sin procesador. NO autoriza, NO captura y NO devuelve:
   *   solo registra una "simulación de pago" con estado propio (simulacion_demo).
   */
  readonly mode: 'processor' | 'pending' | 'demo_simulation';
  /** true si el adaptador mueve dinero real. */
  readonly live: boolean;
  /** Descripción para mostrar al comprador antes de confirmar. */
  readonly customerNotice: string;
  readonly supportsDeferredCapture: boolean;
  authorize(req: PaymentRequest): Promise<PaymentResult>;
  capture(reference: string, amountCents: number): Promise<PaymentResult>;
  voidAuthorization(reference: string): Promise<PaymentResult>;
  refund(reference: string, amountCents: number): Promise<PaymentResult>;
}

/**
 * Adaptador por defecto: no hay procesador configurado. No cobra nada y lo dice.
 * Para activarlo hace falta decidir procesador (p. ej. uno con modelo marketplace /
 * split de pagos), quién es el titular del cobro y obtener credenciales reales.
 */
export class PendingPaymentGateway implements PaymentGateway {
  readonly name = 'pendiente';
  readonly mode = 'pending' as const;
  readonly live = false;
  readonly supportsDeferredCapture = false;
  readonly customerNotice =
    'El pago en línea todavía no está habilitado. No se realizará ningún cargo.';
  private unsupported(): Promise<PaymentResult> {
    return Promise.resolve({
      result: 'unsupported',
      detail: 'Integración de pagos pendiente: falta definir procesador, titular del cobro y credenciales.',
    });
  }
  authorize() { return this.unsupported(); }
  capture() { return this.unsupported(); }
  voidAuthorization() { return this.unsupported(); }
  refund() { return this.unsupported(); }
}

/**
 * Modo demostración (solo con DEMO_MODE). No hay procesador de pagos detrás, así que NO
 * simula autorización, captura, anulación ni devolución: esas operaciones devuelven
 * `unsupported`. El paso de pago de la demo se registra como "simulacion_demo", un estado
 * propio que nunca se muestra ni se cuenta como cobro. Un total terminado en 13 centavos
 * simula que el comprador no completa el pago (para probar ese camino).
 */
export class DemoPaymentGateway implements PaymentGateway {
  readonly name = 'demo';
  readonly mode = 'demo_simulation' as const;
  readonly live = false;
  readonly supportsDeferredCapture = false;
  readonly customerNotice =
    'DEMO: no hay un procesador de pagos conectado. Este paso no autoriza ni cobra nada: solo completa el recorrido de demostración.';
  private unsupported(): Promise<PaymentResult> {
    return Promise.resolve({ result: 'unsupported', detail: 'La demo no simula operaciones del procesador.' });
  }
  authorize() { return this.unsupported(); }
  capture() { return this.unsupported(); }
  voidAuthorization() { return this.unsupported(); }
  refund() { return this.unsupported(); }
  /** Simulación del paso de pago de la demo. No es una autorización ni una captura. */
  simulateCheckout(amountCents: number): { result: 'ok' | 'rejected'; detail: string } {
    return amountCents % 100 === 13
      ? { result: 'rejected', detail: 'Pago no completado (simulación de demo).' }
      : { result: 'ok', detail: 'Simulación de demo: sin autorización ni captura.' };
  }
}

/** El modo demostración solo se habilita junto con DEMO_MODE. */
export function paymentGatewayFromEnv(name: string | undefined, demoMode: boolean): PaymentGateway {
  if (name === 'demo') {
    if (!demoMode) throw new Error('PAYMENT_PROVIDER=demo requiere DEMO_MODE=true.');
    return new DemoPaymentGateway();
  }
  return new PendingPaymentGateway();
}
