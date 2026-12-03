/**
 * Operador logístico para envíos tercerizados (comercios con delivery_mode = 'tercerizada').
 *
 * Decisión de negocio: las entregas se tercerizan salvo que CanCat o el comercio tengan
 * flota propia. Falta elegir operador (mensajería on-demand o paquetería de última milla),
 * quién lo contrata y paga (CanCat o el comercio) y obtener credenciales. Hasta entonces:
 *  - `PendingLogisticsProvider`: no cotiza; los comercios tercerizados no son elegibles para envío.
 *  - `SimulatedLogisticsProvider` (demo): tarifa por distancia y seguimiento simulado, rotulado.
 *
 * `quote` es sincrónico porque se usa al evaluar candidatos: con un operador real se
 * implementaría con un tarifario cacheado y se confirmaría la tarifa al crear el envío.
 */
export interface PackageLine {
  productId: string;
  quantity: number;
  weightGrams: number | null;
  lengthCm: number | null;
  widthCm: number | null;
  heightCm: number | null;
}
export interface QuoteInput {
  originLat: number;
  originLng: number;
  /** Destino: centroide del CP al evaluar; con un operador real, el domicilio al confirmar. */
  destLat: number | null;
  destLng: number | null;
  /** Domicilio del comprador. Solo se manda al operador, nunca a los comercios candidatos. */
  destAddress?: string | null;
  units: number;
  packages: PackageLine[];
}

/** Sin peso y medidas de cada producto no hay cotización confiable. */
export function missingPackageData(packages: PackageLine[]): string[] {
  return packages.filter((p) => !(p.weightGrams && p.lengthCm && p.widthCm && p.heightCm)).map((p) => p.productId);
}
export type QuoteResult =
  | { result: 'ok'; costCents: number; etaHours: number }
  | { result: 'no_coverage'; detail: string }
  | { result: 'unsupported'; detail: string };

export type ShipmentStatus = 'creado' | 'retirado' | 'en_camino' | 'entregado' | 'fallido';

export interface LogisticsProvider {
  readonly name: string;
  readonly simulated: boolean;
  quote(input: QuoteInput): QuoteResult;
  createShipment(input: { orderId: string; costCents: number }): { result: 'ok'; trackingCode: string } | { result: 'unsupported'; detail: string };
  /** Siguiente estado simulado y minutos que tarda en llegar a él (solo demo). */
  nextSimulatedStep?(status: ShipmentStatus): { status: ShipmentStatus; afterMinutes: number } | null;
}

export class PendingLogisticsProvider implements LogisticsProvider {
  readonly name = 'pendiente';
  readonly simulated = false;
  quote(): QuoteResult {
    return { result: 'unsupported', detail: 'Operador logístico pendiente de contratación.' };
  }
  createShipment() {
    return { result: 'unsupported' as const, detail: 'Operador logístico pendiente de contratación.' };
  }
}

const haversine = (aLat: number, aLng: number, bLat: number, bLng: number) => {
  const R = 6371, r = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(r(bLat - aLat) / 2) ** 2 + Math.cos(r(aLat)) * Math.cos(r(bLat)) * Math.sin(r(bLng - aLng) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};

/** Tarifa simulada: base + por km + por kg facturable, cobertura hasta 20 km. Valores ficticios. */
export class SimulatedLogisticsProvider implements LogisticsProvider {
  readonly name = 'logistica_simulada';
  readonly simulated = true;
  private seq = 0;
  constructor(private tariff = { baseCents: 180000, perKmCents: 35000, perKgCents: 8000, maxKm: 20 }) {}
  quote(i: QuoteInput): QuoteResult {
    const missing = missingPackageData(i.packages);
    if (missing.length) return { result: 'unsupported', detail: `Faltan peso y medidas de ${missing.join(', ')}` };
    if (i.destLat === null || i.destLng === null) return { result: 'no_coverage', detail: 'Destino sin geolocalizar' };
    const km = haversine(i.originLat, i.originLng, i.destLat, i.destLng);
    if (km > this.tariff.maxKm) return { result: 'no_coverage', detail: `${km.toFixed(1)} km supera la cobertura` };
    // Peso facturable: el mayor entre el real y el volumétrico (cm³ / 5000).
    const kg = i.packages.reduce((a, p) => a + p.quantity * Math.max(p.weightGrams! / 1000, (p.lengthCm! * p.widthCm! * p.heightCm!) / 5000), 0);
    const cost = this.tariff.baseCents + Math.round(km * this.tariff.perKmCents) + Math.round(kg * this.tariff.perKgCents);
    return { result: 'ok', costCents: Math.round(cost / 100) * 100, etaHours: 24 };
  }
  createShipment(input: { orderId: string }) {
    return { result: 'ok' as const, trackingCode: `SIM-${input.orderId.slice(0, 6).toUpperCase()}-${++this.seq}` };
  }
  nextSimulatedStep(status: ShipmentStatus) {
    if (status === 'retirado') return { status: 'en_camino' as const, afterMinutes: 30 };
    if (status === 'en_camino') return { status: 'entregado' as const, afterMinutes: 120 };
    return null;
  }
}
