/**
 * Envío de correos. No hay proveedor configurado (SMTP / servicio transaccional):
 * los correos quedan registrados en la tabla `emails` con estado
 * "en_cola_sin_proveedor" y NO se informa que fueron enviados.
 */
export interface OutgoingEmail {
  to: string;
  subject: string;
  body: string;
}
export interface Mailer {
  readonly name: string;
  /** Devuelve el estado a registrar: 'enviado' solo si el proveedor lo confirmó. */
  send(mail: OutgoingEmail): Promise<'enviado' | 'en_cola_sin_proveedor' | 'error'>;
}

export class OutboxOnlyMailer implements Mailer {
  readonly name = 'sin_proveedor';
  async send(): Promise<'en_cola_sin_proveedor'> {
    return 'en_cola_sin_proveedor';
  }
}
