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
  /**
   * true solo si hay un proveedor real cuya entrega se puede verificar. Las funciones que
   * prometen un aviso por correo (p. ej. "avisame si aparece una alternativa") solo se
   * ofrecen con un proveedor verificado: sin él no se simula el envío.
   */
  readonly verified: boolean;
  /** Devuelve el estado a registrar: 'enviado' solo si el proveedor lo confirmó. */
  send(mail: OutgoingEmail): Promise<'enviado' | 'en_cola_sin_proveedor' | 'error'>;
}

export class OutboxOnlyMailer implements Mailer {
  readonly name = 'sin_proveedor';
  readonly verified = false;
  async send(): Promise<'en_cola_sin_proveedor'> {
    return 'en_cola_sin_proveedor';
  }
}
