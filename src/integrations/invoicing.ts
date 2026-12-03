/**
 * Facturación. La factura la emite el COMERCIO VENDEDOR con su propio CUIT y su
 * sistema de facturación electrónica (ARCA, ex AFIP). CanCat no factura la venta al
 * consumidor en este flujo.
 *
 * Hoy el comercio informa tipo y número de comprobante desde su portal, y el sistema lo
 * guarda como "informada_por_comercio" sin verificarlo. Verificar el comprobante (p. ej.
 * constatación de CAE) o integrarse con el sistema del comercio queda PENDIENTE.
 */
export interface InvoiceVerifier {
  readonly name: string;
  verify(input: { cuit: string; type: string; number: string; amountCents: number }): Promise<
    { result: 'verified' } | { result: 'not_verified'; detail: string } | { result: 'unsupported'; detail: string }
  >;
}

export class PendingInvoiceVerifier implements InvoiceVerifier {
  readonly name = 'pendiente';
  async verify() {
    return { result: 'unsupported' as const, detail: 'Verificación de comprobantes pendiente de integración.' };
  }
}
