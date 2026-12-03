/**
 * Datos de DEMOSTRACIÓN. Todos los comercios, CUIT, domicilios, contactos e historiales
 * son ficticios y quedan marcados con is_demo = 1. No representan comercios reales.
 * Los centroides de códigos postales son aproximados y solo sirven para medir cercanía.
 */
import { Ctx } from '../context.js';
import { get, run, tx } from './index.js';
import { CANCAT_PRODUCTS } from './catalog-cancat.js';
import { STORE_CONFIG } from '../config/defaults.js';

/** Zona piloto: radio de 15 km desde El Cantón (Escobar). Centroides aproximados. */
export const PILOT_CENTER = { name: 'El Cantón (Escobar)', lat: -34.3397, lng: -58.7435, radiusKm: 15 };

const POSTAL_CODES: [string, string, number, number][] = [
  ['1625', 'Belén de Escobar / El Cantón', -34.3480, -58.7950],
  ['1623', 'Ingeniero Maschwitz', -34.3810, -58.7420],
  ['1619', 'Garín', -34.4230, -58.7400],
  ['1621', 'Benavídez', -34.4100, -58.6900],
  ['1667', 'Tortuguitas', -34.4700, -58.7550],
  ['1627', 'Matheu', -34.3800, -58.8300],
];


const WARRANTY =
  'Garantía legal de 3 meses para bienes nuevos (art. 11, Ley 24.240) cuando corresponda. Revisar el producto al recibirlo.';

interface DemoMerchant {
  id: string; trade: string; lat: number; lng: number; radius: number; cps: string[];
  delivery: boolean; pickup: boolean; ship: number; dmin: number; dmax: number; ready: number; cap: number;
  status: string; tier: string; volume: number; mode: 'propia' | 'tercerizada'; locality: string;
  history: { offers: number; acc: number; stockF: number; ful: number; onTime: number; inc: number; tk: number; tkSla: number; invDays: number; invFresh: number };
  compliance: [number, number, number, number];
}

const MERCHANTS: DemoMerchant[] = [
  {
    id: 'm-demo-escobar', trade: 'Pet Shop Demo Escobar', lat: -34.3500, lng: -58.7900, radius: 12, mode: 'propia', locality: 'Belén de Escobar',
    cps: ['1625', '1623', '1627'], delivery: true, pickup: true, ship: 250000, dmin: 1, dmax: 2, ready: 4, cap: 20,
    status: 'activo', tier: 'Plata', volume: 1200000000,
    history: { offers: 120, acc: 110, stockF: 4, ful: 105, onTime: 98, inc: 2, tk: 10, tkSla: 9, invDays: 90, invFresh: 85 },
    compliance: [4, 4, 20, 18],
  },
  {
    id: 'm-demo-maschwitz', trade: 'Mascotería Demo Maschwitz', lat: -34.3830, lng: -58.7450, radius: 12, mode: 'tercerizada', locality: 'Ingeniero Maschwitz',
    cps: ['1623', '1625', '1619', '1627'], delivery: true, pickup: true, ship: 0, dmin: 1, dmax: 2, ready: 6, cap: 15,
    status: 'activo', tier: 'Plata', volume: 900000000,
    history: { offers: 100, acc: 92, stockF: 3, ful: 88, onTime: 82, inc: 2, tk: 8, tkSla: 7, invDays: 90, invFresh: 84 },
    compliance: [4, 4, 20, 18],
  },
  {
    id: 'm-demo-garin', trade: 'Veterinaria Demo Garín', lat: -34.4220, lng: -58.7380, radius: 10, mode: 'propia', locality: 'Garín',
    cps: ['1619', '1621', '1623', '1667'], delivery: true, pickup: false, ship: 220000, dmin: 2, dmax: 3, ready: 0, cap: 10,
    status: 'activo', tier: 'Oro', volume: 5000000000,
    // Mayor volumen mayorista, pero peor desempeño operativo: no debe dominar la asignación.
    history: { offers: 80, acc: 56, stockF: 12, ful: 50, onTime: 38, inc: 6, tk: 9, tkSla: 5, invDays: 90, invFresh: 50 },
    compliance: [4, 2, 20, 12],
  },
  {
    id: 'm-demo-benavidez', trade: 'Pet Shop Demo Benavídez', lat: -34.4110, lng: -58.6950, radius: 10, mode: 'tercerizada', locality: 'Benavídez',
    cps: ['1621', '1619', '1623'], delivery: true, pickup: true, ship: 0, dmin: 1, dmax: 2, ready: 3, cap: 12,
    status: 'activo', tier: 'Bronce', volume: 300000000,
    history: { offers: 0, acc: 0, stockF: 0, ful: 0, onTime: 0, inc: 0, tk: 0, tkSla: 0, invDays: 0, invFresh: 0 },
    compliance: [4, 4, 0, 0],
  },
  {
    id: 'm-demo-suspendido', trade: 'Comercio Demo Suspendido', lat: -34.4000, lng: -58.7500, radius: 15, mode: 'propia', locality: 'Ingeniero Maschwitz',
    cps: ['1625', '1623', '1619', '1621', '1667', '1627'], delivery: true, pickup: true, ship: 200000, dmin: 1, dmax: 2, ready: 2, cap: 30,
    status: 'suspendido', tier: 'Oro', volume: 8000000000,
    history: { offers: 50, acc: 25, stockF: 15, ful: 20, onTime: 10, inc: 8, tk: 6, tkSla: 1, invDays: 90, invFresh: 20 },
    compliance: [4, 1, 20, 6],
  },
];

/**
 * Comercios REALES relevados de OpenStreetMap (© colaboradores de OpenStreetMap, ODbL) el
 * 2026-12-02, en un radio de 15 km de El Cantón. Solo nombre, rubro, dirección y ubicación
 * públicos. NO son adheridos: no reciben pedidos ni se muestran a compradores.
 * El relevamiento es parcial (OSM no lista todos los comercios).
 */
export const REFERENCE_BUSINESSES: [string, string, string, string | null, string, number, number][] = [
  ['osm-node-2298229917', 'Fangio', 'veterinaria', null, 'Ingeniero Maschwitz', -34.3863, -58.7372],
  ['osm-node-4282023892', 'Sieger', 'pet shop', 'Avenida de los Constituyentes', 'Benavídez', -34.44689, -58.67395],
  ['osm-node-4653350421', 'Dog Chow', 'pet shop', 'Luis María Drago', 'Tortuguitas', -34.46811, -58.75387],
  ['osm-node-4653820447', 'Niro', 'pet shop', 'Misiones', 'Tortuguitas', -34.46785, -58.75725],
  ['osm-node-4653939027', 'Pueblo Nuevo', 'veterinaria', 'Luis María Drago', 'Tortuguitas', -34.47141, -58.76059],
  ['osm-node-4736404221', 'Veterinaria Tortuguitas', 'pet shop', 'Luis María Drago', 'Tortuguitas', -34.47076, -58.7593],
  ['osm-node-7779762858', 'Matto Grosso', 'pet shop', null, 'Benavídez', -34.40968, -58.6855],
  ['osm-node-10950885718', 'Go Pets', 'veterinaria', null, 'El Cazador (Escobar)', -34.34472, -58.7258],
  ['osm-way-317271571', 'Hospital Veterinario', 'veterinaria', null, 'Belén de Escobar', -34.36429, -58.80262],
  ['osm-way-626690510', 'Forrajería "todo suelto"', 'pet shop', 'Boulevard Presidente Perón', 'Garín', -34.4223, -58.73703],
  ['osm-way-681493164', 'Veterinaria del Norte', 'veterinaria', null, 'Benavídez', -34.4043, -58.69218],
  ['osm-way-681498825', 'Cumellen', 'veterinaria', null, 'Benavídez', -34.40858, -58.69213],
  ['osm-way-832419740', 'La Granja', 'veterinaria', null, 'Benavídez', -34.41115, -58.69066],
  ['osm-way-1185360423', 'Veterinaria Mariano De Cabo Perez', 'veterinaria', 'Avenida General Juan Domingo Perón 6568', 'Benavídez', -34.41589, -58.70006],
];

/** Cupones de origen. Decisión de Tomi (2026-12-02): 15% y lo absorbe CanCat. */
export const COUPONS: [string, string, string][] = [
  ['SANMATIAS', 'San Matías', 'San Matías'],
  ['ELCANTON', 'El Cantón', 'El Cantón'],
  ['PUERTOS', 'Puertos', 'Puertos'],
];

/** Códigos de origen de DEMOSTRACIÓN: referentes ficticios (no son personas reales). */
const DEMO_ORIGIN_CODES: [string, string, string][] = [
  ['PASEO-DEMO1', 'paseador', 'Paseador Demo 1 (ficticio)'],
  ['PASEO-DEMO2', 'paseador', 'Paseadora Demo 2 (ficticia)'],
  ['ADIESTRA-DEMO1', 'adiestrador', 'Adiestrador Demo 1 (ficticio)'],
  ['PELU-DEMO1', 'peluqueria', 'Peluquería Demo 1 (ficticia)'],
  ['BARRIO-DEMO-MASCHWITZ', 'barrio', 'Volante barrio Maschwitz (demo)'],
];

/** Peso (g) y medidas (cm) SIMULADOS por categoría para la demo. No son datos reales. */
const SIMULATED_PACKAGE: Record<string, [number, number, number, number]> = {
  'Piedras sílicas': [1800, 30, 20, 12], Aglomerantes: [4000, 35, 25, 10], 'Paños': [900, 30, 20, 10],
  Snacks: [150, 20, 12, 4], 'Juguetes gato': [200, 20, 15, 8], 'Juguetes perro': [300, 25, 15, 10],
  'Collares y pretales': [200, 20, 15, 5], Rascadores: [3500, 45, 45, 60], Literas: [1500, 50, 40, 20],
  'Comederos y bebederos': [600, 25, 25, 15], Higiene: [400, 25, 15, 10], Camas: [1500, 60, 50, 15],
  Transportadoras: [2500, 50, 35, 32],
};

export function seedDemo(ctx: Ctx, opts: { inventoryAgeHours?: number } = {}) {
  const db = ctx.db;
  if (get(db, 'SELECT 1 FROM merchants LIMIT 1')) return false;
  const now = ctx.clock.now();
  const nowIso = now.toISOString();
  const invAt = new Date(now.getTime() - (opts.inventoryAgeHours ?? 2) * 3600_000).toISOString();
  const periodStart = new Date(now.getTime() - 89 * 86400_000).toISOString();
  tx(db, () => {
    for (const [code, label, origin] of COUPONS) {
      run(db, "INSERT OR IGNORE INTO coupons (code, label, origin, percent_off, funded_by, created_at) VALUES (?, ?, ?, 15, 'cancat', ?)", code, label, origin, nowIso);
    }
    for (const [id, name, kind, address, locality, lat, lng] of REFERENCE_BUSINESSES) {
      run(db, `INSERT OR IGNORE INTO reference_businesses (id, name, kind, address, locality, lat, lng, source, source_ref, imported_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, 'OpenStreetMap (ODbL)', ?, ?)`,
        id, name, kind, address, locality, lat, lng, `https://www.openstreetmap.org/${id.replace('osm-', '').replace('-', '/')}`, nowIso);
    }
    for (const [code, kind, holder] of DEMO_ORIGIN_CODES) {
      run(db, 'INSERT OR IGNORE INTO origin_codes (code, kind, holder_name, is_demo, created_at) VALUES (?, ?, ?, 1, ?)', code, kind, holder, nowIso);
    }
    // Porcentaje general de comisión de DEMOSTRACIÓN (a definir por CanCat).
    run(db, 'INSERT INTO commission_settings (default_pct, created_at, created_by, note) VALUES (?, ?, ?, ?)', STORE_CONFIG.referral.defaultPctDemo, nowIso, 'semilla', 'Valor de demostración: a definir por CanCat');
    for (const [code, loc, lat, lng] of POSTAL_CODES) {
      run(db, 'INSERT OR IGNORE INTO postal_codes (code, locality, lat, lng) VALUES (?, ?, ?, ?)', code, loc, lat, lng);
    }
    for (const p of CANCAT_PRODUCTS) {
      run(db, `INSERT INTO products (id, sku, name, description, species, presentation, price_cents, warranty, category, image_url, source_url)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        p.id, p.sku, p.name, p.description, p.species, p.presentation, p.priceCents, WARRANTY, p.category, p.image, p.sourceUrl);
      // Peso y medidas: valores SIMULADOS por categoría, solo para la demo (no son datos del
      // fabricante). Quedan rotulados como 'simulado' y deben reemplazarse antes del piloto.
      const pk = SIMULATED_PACKAGE[p.category ?? ''];
      if (pk) run(db, "UPDATE products SET weight_grams = ?, length_cm = ?, width_cm = ?, height_cm = ?, package_source = 'simulado' WHERE id = ?", pk[0], pk[1], pk[2], pk[3], p.id);
    }
    MERCHANTS.forEach((m, idx) => {
      const n = String(idx + 1).padStart(2, '0');
      run(
        db,
        `INSERT INTO merchants (id, is_demo, trade_name, legal_name, cuit, iva_condition, legal_address, contact_email, contact_phone,
           status, lat, lng, coverage_radius_km, offers_delivery, offers_pickup, pickup_address, shipping_cost_cents,
           delivery_days_min, delivery_days_max, pickup_ready_hours, daily_capacity, wholesale_tier, wholesale_volume_12m_cents,
           delivery_mode, opening_hours, locality, created_at, updated_at)
         VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        m.id, m.trade, `${m.trade} S.R.L. (FICTICIO - DEMO)`, `DEMO-${n} (sin CUIT real)`, 'Responsable Inscripto (demo)',
        `Calle Ficticia ${100 * (idx + 1)}, ${m.locality} (demo)`, `comercio${n}@ejemplo.invalid`, `+54 11 0000-00${n}`,
        m.status, m.lat, m.lng, m.radius, m.delivery ? 1 : 0, m.pickup ? 1 : 0,
        m.pickup ? `Local demo: Calle Ficticia ${100 * (idx + 1)}, ${m.locality}` : null, m.ship, m.dmin, m.dmax, m.ready, m.cap,
        m.tier, m.volume, m.mode, 'Lun a sáb 9 a 20 h (demo)', m.locality, nowIso, nowIso,
      );
      for (const cp of m.cps) run(db, 'INSERT INTO merchant_coverage (merchant_id, postal_code) VALUES (?, ?)', m.id, cp);
      const [req, done, auditTot, auditOk] = m.compliance;
      run(db, `INSERT INTO merchant_compliance (merchant_id, trainings_required, trainings_completed, brand_audit_items_total,
                 brand_audit_items_passed, audited_at, evidence_note) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        m.id, req, done, auditTot, auditOk, auditTot ? nowIso : null, 'Datos simulados (demo)');
      const h = m.history;
      run(db, `INSERT INTO merchant_metric_history (merchant_id, period_start, period_end, is_demo, offers, accepted_in_time,
                 stock_failures, fulfilled, fulfilled_on_time, attributable_incidents, tickets, tickets_resolved_in_sla,
                 inventory_days, inventory_days_fresh) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        m.id, periodStart, nowIso, h.offers, h.acc, h.stockF, h.ful, h.onTime, h.inc, h.tk, h.tkSla, h.invDays, h.invFresh);
      CANCAT_PRODUCTS.forEach(({ id: pid }, pi) => {
        // Inventario simulado: no todos los comercios tienen todo.
        const qty = (idx * 3 + pi * 5) % 9 === 4 ? 0 : 5 + ((idx * 7 + pi * 3) % 20);
        run(db, 'INSERT INTO merchant_inventory (merchant_id, product_id, quantity, offered, updated_at) VALUES (?, ?, ?, 1, ?)',
          m.id, pid, qty, invAt);
      });
    });
    // Cupo real por franja: un comercio de la demo con límite de 3 pedidos por franja (simulado).
    run(db, "UPDATE merchants SET orders_per_slot = 3 WHERE id = 'm-demo-garin'");
    // CanCat como vendedor directo: respaldo de última instancia (no compite en el ranking).
    // Datos legales PENDIENTES; despacho desde el centro de la zona piloto y stock simulados (demo).
    run(db, `INSERT INTO merchants (id, is_demo, is_operator, trade_name, legal_name, cuit, iva_condition, legal_address, contact_email, contact_phone,
         status, lat, lng, coverage_radius_km, offers_delivery, offers_pickup, pickup_address, shipping_cost_cents,
         delivery_days_min, delivery_days_max, pickup_ready_hours, daily_capacity, wholesale_tier, wholesale_volume_12m_cents,
         delivery_mode, opening_hours, locality, created_at, updated_at)
       VALUES ('m-cancat', 1, 1, 'CanCat (venta directa)', ?, ?, 'PENDIENTE', ?, ?, 'PENDIENTE', 'activo', ?, ?, ?, 1, 0, NULL, 0,
         2, 3, 0, 50, NULL, 0, 'tercerizada', 'PENDIENTE', 'El Cantón (demo)', ?, ?)`,
      STORE_CONFIG.operator.legalName, STORE_CONFIG.operator.cuit, STORE_CONFIG.operator.address, STORE_CONFIG.support.email,
      PILOT_CENTER.lat, PILOT_CENTER.lng, PILOT_CENTER.radiusKm, nowIso, nowIso);
    for (const [code] of POSTAL_CODES) run(db, 'INSERT INTO merchant_coverage (merchant_id, postal_code) VALUES (?, ?)', 'm-cancat', code);
    for (const { id: pid } of CANCAT_PRODUCTS) {
      run(db, 'INSERT INTO merchant_inventory (merchant_id, product_id, quantity, offered, updated_at) VALUES (?, ?, 50, 1, ?)', 'm-cancat', pid, invAt);
    }
  });
  return true;
}
