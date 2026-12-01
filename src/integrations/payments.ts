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
 * Simulación para la demo. No mueve dinero y todo lo que registra queda rotulado como
 * simulado (proveedor "demo"). Un monto terminado en 13 centavos simula un rechazo.
 */
export class DemoPaymentGateway implements PaymentGateway {
  readonly name = 'demo';
  readonly live = false;
  readonly supportsDeferredCapture = true;
  readonly customerNotice = 'DEMO: pago simulado. No se procesa dinero real.';
  private seq = 0;
  async authorize(req: PaymentRequest): Promise<PaymentResult> {
    if (req.amountCents % 100 === 13) return { result: 'rejected', detail: 'Rechazo simulado (demo).' };
    return { result: 'ok', reference: `DEMO-AUTH-${req.orderId.slice(0, 8)}-${++this.seq}`, detail: 'simulado' };
  }
  async capture(reference: string): Promise<PaymentResult> {
    return { result: 'ok', reference, detail: 'captura simulada' };
  }
  async voidAuthorization(reference: string): Promise<PaymentResult> {
    return { result: 'ok', reference, detail: 'anulación simulada' };
  }
  async refund(): Promise<PaymentResult> {
    // Ni siquiera en la demo se simulan devoluciones: quedan para gestión manual.
    return { result: 'unsupported', detail: 'Las devoluciones se gestionan manualmente.' };
  }
}

export function paymentGatewayFromEnv(name: string | undefined): PaymentGateway {
  if (name === 'demo') return new DemoPaymentGateway();
  return new PendingPaymentGateway();
}
