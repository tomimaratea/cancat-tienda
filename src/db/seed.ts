/**
 * Datos de DEMOSTRACIÓN. Todos los comercios, CUIT, domicilios, contactos e historiales
 * son ficticios y quedan marcados con is_demo = 1. No representan comercios reales.
 * Los centroides de códigos postales son aproximados y solo sirven para medir cercanía.
 */
import { Ctx } from '../context.js';
import { get, run, tx } from './index.js';

const POSTAL_CODES: [string, string, number, number][] = [
  ['1043', 'CABA - San Nicolás', -34.6037, -58.3816],
  ['1405', 'CABA - Caballito', -34.6186, -58.4431],
  ['1406', 'CABA - Caballito / Flores', -34.6283, -58.4571],
  ['1414', 'CABA - Villa Crespo', -34.5985, -58.4371],
  ['1425', 'CABA - Palermo', -34.5881, -58.4205],
  ['1426', 'CABA - Colegiales', -34.5741, -58.4503],
  ['1428', 'CABA - Belgrano', -34.5627, -58.4563],
  ['1602', 'Vicente López - Florida', -34.5310, -58.4910],
  ['1636', 'Vicente López - Olivos', -34.5083, -58.4902],
  ['1704', 'La Matanza - Ramos Mejía', -34.6414, -58.5652],
];

const PRODUCTS = [
  ['p-perro-adulto-15', 'CC-PER-AD-15', 'Alimento balanceado perro adulto', 'Alimento completo para perros adultos de razas medianas.', 'perro', 'Bolsa 15 kg', 4590000],
  ['p-perro-cachorro-3', 'CC-PER-CA-3', 'Alimento balanceado cachorro', 'Fórmula para cachorros hasta 12 meses.', 'perro', 'Bolsa 3 kg', 1290000],
  ['p-gato-adulto-7', 'CC-GAT-AD-7', 'Alimento balanceado gato adulto', 'Alimento completo para gatos adultos.', 'gato', 'Bolsa 7,5 kg', 3150000],
  ['p-gato-humedo-12', 'CC-GAT-HU-12', 'Alimento húmedo gato', 'Pouches de 85 g sabor surtido.', 'gato', 'Caja x 12 pouches', 980000],
  ['p-piedras-4', 'CC-GAT-PI-4', 'Piedras sanitarias aglomerantes', 'Arena aglomerante sin perfume.', 'gato', 'Bolsa 4 kg', 640000],
  ['p-snack-dental', 'CC-PER-SN-DE', 'Snack dental perro', 'Snacks para higiene dental.', 'perro', 'Paquete x 7', 520000],
  ['p-correa', 'CC-ACC-CO', 'Correa reforzada', 'Correa de nylon 1,5 m con mosquetón.', 'perro', 'Unidad', 890000],
  ['p-rascador', 'CC-ACC-RA', 'Rascador con poste de sisal', 'Rascador de 60 cm de altura.', 'gato', 'Unidad', 1750000],
] as const;

const WARRANTY =
  'Garantía legal de 3 meses para bienes nuevos (art. 11, Ley 24.240) cuando corresponda. Productos perecederos: revisar al recibir.';

interface DemoMerchant {
  id: string; trade: string; lat: number; lng: number; radius: number; cps: string[];
  delivery: boolean; pickup: boolean; ship: number; dmin: number; dmax: number; ready: number; cap: number;
  status: string; tier: string; volume: number;
  history: { offers: number; acc: number; stockF: number; ful: number; onTime: number; inc: number; tk: number; tkSla: number; invDays: number; invFresh: number };
  compliance: [number, number, number, number];
}

const MERCHANTS: DemoMerchant[] = [
  {
    id: 'm-demo-palermo', trade: 'Pet Shop Demo Palermo', lat: -34.5865, lng: -58.4260, radius: 6,
    cps: ['1043', '1414', '1425', '1426', '1428'], delivery: true, pickup: true, ship: 250000, dmin: 1, dmax: 2, ready: 4, cap: 20,
    status: 'activo', tier: 'Plata', volume: 1200000000,
    history: { offers: 120, acc: 110, stockF: 4, ful: 105, onTime: 98, inc: 2, tk: 10, tkSla: 9, invDays: 90, invFresh: 85 },
    compliance: [4, 4, 20, 18],
  },
  {
    id: 'm-demo-belgrano', trade: 'Mascotería Demo Belgrano', lat: -34.5610, lng: -58.4580, radius: 7,
    cps: ['1425', '1426', '1428', '1602', '1636'], delivery: true, pickup: true, ship: 280000, dmin: 1, dmax: 3, ready: 6, cap: 15,
    status: 'activo', tier: 'Plata', volume: 900000000,
    history: { offers: 100, acc: 92, stockF: 3, ful: 88, onTime: 82, inc: 2, tk: 8, tkSla: 7, invDays: 90, invFresh: 84 },
    compliance: [4, 4, 20, 18],
  },
  {
    id: 'm-demo-caballito', trade: 'Veterinaria y Pet Shop Demo Caballito', lat: -34.6190, lng: -58.4420, radius: 5,
    cps: ['1043', '1405', '1406', '1414', '1425'], delivery: true, pickup: false, ship: 220000, dmin: 2, dmax: 3, ready: 0, cap: 10,
    status: 'activo', tier: 'Oro', volume: 5000000000,
    // Mayor volumen mayorista, pero peor desempeño operativo: no debe dominar la asignación.
    history: { offers: 80, acc: 56, stockF: 12, ful: 50, onTime: 38, inc: 6, tk: 9, tkSla: 5, invDays: 90, invFresh: 50 },
    compliance: [4, 2, 20, 12],
  },
  {
    id: 'm-demo-olivos', trade: 'Pet Shop Demo Olivos', lat: -34.5090, lng: -58.4890, radius: 8,
    cps: ['1428', '1602', '1636'], delivery: true, pickup: true, ship: 300000, dmin: 1, dmax: 2, ready: 3, cap: 12,
    status: 'activo', tier: 'Bronce', volume: 300000000,
    history: { offers: 0, acc: 0, stockF: 0, ful: 0, onTime: 0, inc: 0, tk: 0, tkSla: 0, invDays: 0, invFresh: 0 },
    compliance: [4, 4, 0, 0],
  },
  {
    id: 'm-demo-suspendido', trade: 'Comercio Demo Suspendido', lat: -34.6000, lng: -58.4300, radius: 10,
    cps: ['1043', '1405', '1414', '1425', '1426', '1428'], delivery: true, pickup: true, ship: 200000, dmin: 1, dmax: 2, ready: 2, cap: 30,
    status: 'suspendido', tier: 'Oro', volume: 8000000000,
    history: { offers: 50, acc: 25, stockF: 15, ful: 20, onTime: 10, inc: 8, tk: 6, tkSla: 1, invDays: 90, invFresh: 20 },
    compliance: [4, 1, 20, 6],
  },
];

export function seedDemo(ctx: Ctx, opts: { inventoryAgeHours?: number } = {}) {
  const db = ctx.db;
  if (get(db, 'SELECT 1 FROM merchants LIMIT 1')) return false;
  const now = ctx.clock.now();
  const nowIso = now.toISOString();
  const invAt = new Date(now.getTime() - (opts.inventoryAgeHours ?? 2) * 3600_000).toISOString();
  const periodStart = new Date(now.getTime() - 89 * 86400_000).toISOString();
  tx(db, () => {
    for (const [code, loc, lat, lng] of POSTAL_CODES) {
      run(db, 'INSERT OR IGNORE INTO postal_codes (code, locality, lat, lng) VALUES (?, ?, ?, ?)', code, loc, lat, lng);
    }
    for (const [id, sku, name, desc, species, pres, price] of PRODUCTS) {
      run(db, 'INSERT INTO products (id, sku, name, description, species, presentation, price_cents, warranty) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        id, sku, name, desc, species, pres, price, WARRANTY);
    }
    MERCHANTS.forEach((m, idx) => {
      const n = String(idx + 1).padStart(2, '0');
      run(
        db,
        `INSERT INTO merchants (id, is_demo, trade_name, legal_name, cuit, iva_condition, legal_address, contact_email, contact_phone,
           status, lat, lng, coverage_radius_km, offers_delivery, offers_pickup, pickup_address, shipping_cost_cents,
           delivery_days_min, delivery_days_max, pickup_ready_hours, daily_capacity, wholesale_tier, wholesale_volume_12m_cents,
           created_at, updated_at)
         VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        m.id, m.trade, `${m.trade} S.R.L. (FICTICIO - DEMO)`, `DEMO-${n} (sin CUIT real)`, 'Responsable Inscripto (demo)',
        `Calle Ficticia ${100 * (idx + 1)}, CABA (demo)`, `comercio${n}@ejemplo.invalid`, `+54 11 0000-00${n}`,
        m.status, m.lat, m.lng, m.radius, m.delivery ? 1 : 0, m.pickup ? 1 : 0,
        m.pickup ? `Local demo: Calle Ficticia ${100 * (idx + 1)}, CABA` : null, m.ship, m.dmin, m.dmax, m.ready, m.cap,
        m.tier, m.volume, nowIso, nowIso,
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
      PRODUCTS.forEach(([pid], pi) => {
        // Inventario simulado: no todos los comercios tienen todo.
        const qty = (idx + pi) % 4 === 3 ? 0 : 5 + ((idx * 7 + pi * 3) % 20);
        run(db, 'INSERT INTO merchant_inventory (merchant_id, product_id, quantity, offered, updated_at) VALUES (?, ?, ?, 1, ?)',
          m.id, pid, qty, invAt);
      });
    });
  });
  return true;
}
