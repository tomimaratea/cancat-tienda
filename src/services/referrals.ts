import { STORE_CONFIG } from '../config/defaults.js';
import { Ctx } from '../context.js';
import { all, get, run, tx } from '../db/index.js';
import { ORDER_STATUS, PAYMENT_STATUS } from '../domain/states.js';
import { logEvent } from './core.js';

/**
 * Origen de los pedidos y comisiones a referentes.
 *
 * - Cada referente (paseador, adiestrador, peluquería, barrio) tiene un código propio, que sirve
 *   como enlace (/r/CODIGO) y como código para escribir en el checkout. Es distinto de un cupón:
 *   no cambia el precio.
 * - Un pedido se atribuye a un solo referente: el último código con el que entró el comprador
 *   (o el que escribió en el checkout, que tiene prioridad). Una recompra que vuelve a entrar por
 *   su enlace o código se atribuye de nuevo.
 * - Comisión (solo paseadores y adiestradores): la paga CanCat. El pet shop sigue cobrando y
 *   facturando la venta. Nada de esto transfiere dinero: la liquidación es para revisión manual.
 */

export const ORIGIN_KINDS = {
  paseador: 'Paseador',
  adiestrador: 'Adiestrador',
  peluqueria: 'Peluquería',
  barrio: 'Barrio',
  otro: 'Otro',
} as const;
export type OriginKind = keyof typeof ORIGIN_KINDS;
export const COMMISSION_KINDS: OriginKind[] = ['paseador', 'adiestrador'];

export class ReferralError extends Error {}

export const normalizeOriginCode = (c: unknown) => String(c ?? '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 40);

export function findOriginCode(ctx: Ctx, code: unknown) {
  const c = normalizeOriginCode(code);
  if (!c) return undefined;
  return get<any>(ctx.db, 'SELECT * FROM origin_codes WHERE code = ? AND active = 1', c);
}

export function currentDefaultPct(ctx: Ctx): number {
  return get<{ p: number }>(ctx.db, 'SELECT default_pct p FROM commission_settings ORDER BY id DESC LIMIT 1')?.p ?? 0;
}

export function setDefaultPct(ctx: Ctx, pct: number, by: string, note = '') {
  if (!(Number.isFinite(pct) && pct >= 0 && pct <= 50)) throw new ReferralError('El porcentaje debe estar entre 0 y 50.');
  run(ctx.db, 'INSERT INTO commission_settings (default_pct, created_at, created_by, note) VALUES (?, ?, ?, ?)', pct, ctx.clock.now().toISOString(), by, note || null);
}

export function setCodePct(ctx: Ctx, code: string, pct: number | null, by: string) {
  const oc = get<any>(ctx.db, 'SELECT * FROM origin_codes WHERE code = ?', code);
  if (!oc) throw new ReferralError('Código inexistente.');
  if (!COMMISSION_KINDS.includes(oc.kind)) throw new ReferralError('Este tipo de código no cobra comisión.');
  if (pct !== null && !(Number.isFinite(pct) && pct >= 0 && pct <= 50)) throw new ReferralError('El porcentaje debe estar entre 0 y 50.');
  run(ctx.db, 'UPDATE origin_codes SET commission_pct = ? WHERE code = ?', pct, code);
  run(ctx.db, 'INSERT INTO admin_audit (action, detail, by, created_at) VALUES (?, ?, ?, ?)', 'porcentaje_referente',
    JSON.stringify({ code, antes: oc.commission_pct, ahora: pct }), by, ctx.clock.now().toISOString());
}

export function createOriginCode(ctx: Ctx, input: { code: string; kind: string; holderName: string }, by: string) {
  const code = normalizeOriginCode(input.code);
  if (code.length < 3) throw new ReferralError('El código debe tener al menos 3 letras o números.');
  if (!(input.kind in ORIGIN_KINDS)) throw new ReferralError('Tipo inválido.');
  if (!input.holderName.trim()) throw new ReferralError('Falta el nombre del referente.');
  if (get(ctx.db, 'SELECT 1 FROM origin_codes WHERE code = ?', code)) throw new ReferralError('Ese código ya existe.');
  if (get(ctx.db, 'SELECT 1 FROM coupons WHERE UPPER(code) = ?', code)) throw new ReferralError('Ese código ya se usa como cupón de descuento.');
  run(ctx.db, 'INSERT INTO origin_codes (code, kind, holder_name, created_at) VALUES (?, ?, ?, ?)', code, input.kind, input.holderName.trim(), ctx.clock.now().toISOString());
  run(ctx.db, 'INSERT INTO admin_audit (action, detail, by, created_at) VALUES (?, ?, ?, ?)', 'alta_codigo_origen', JSON.stringify({ code, kind: input.kind }), by, ctx.clock.now().toISOString());
  return code;
}

/** Porcentaje vigente para un código (el propio o el general). null si no cobra comisión. */
export function pctFor(ctx: Ctx, code: string | null): number | null {
  if (!code) return null;
  const oc = get<any>(ctx.db, 'SELECT * FROM origin_codes WHERE code = ?', code);
  if (!oc || !COMMISSION_KINDS.includes(oc.kind)) return null;
  return oc.commission_pct ?? currentDefaultPct(ctx);
}

/** Al confirmarse la compra se guarda el porcentaje vigente en ese momento. */
export function snapshotCommission(ctx: Ctx, orderId: string) {
  const o = get<any>(ctx.db, 'SELECT origin_code, commission_pct FROM orders WHERE id = ?', orderId);
  if (!o?.origin_code || o.commission_pct !== null) return;
  const pct = pctFor(ctx, o.origin_code);
  if (pct === null) return;
  run(ctx.db, 'UPDATE orders SET commission_pct = ? WHERE id = ?', pct, orderId);
  logEvent(ctx, orderId, 'comision_porcentaje_fijado', 'sistema', { codigo: o.origin_code, porcentaje: pct });
}

// ---------- Devoluciones ----------

export function returnedByProduct(ctx: Ctx, orderId: string): Map<string, { quantity: number; amount: number }> {
  const m = new Map<string, { quantity: number; amount: number }>();
  for (const r of all<any>(ctx.db, 'SELECT product_id, SUM(quantity) q, SUM(amount_cents) a FROM order_returns WHERE order_id = ? GROUP BY product_id', orderId)) {
    m.set(r.product_id, { quantity: r.q, amount: r.a });
  }
  return m;
}

/**
 * Registra una devolución (parcial o total) de unidades entregadas. El importe es el pagado por
 * esas unidades, neto del descuento prorrateado. No ejecuta ningún reintegro: solo lo registra.
 */
export function registerReturn(ctx: Ctx, orderId: string, lines: { productId: string; quantity: number }[], note: string, by: string) {
  const o = get<any>(ctx.db, 'SELECT * FROM orders WHERE id = ?', orderId);
  if (!o) throw new ReferralError('Pedido inexistente.');
  if (!o.delivered_at) throw new ReferralError('Solo se registran devoluciones de pedidos entregados.');
  if (!note.trim()) throw new ReferralError('Dejá una nota con el motivo y la evidencia de la devolución.');
  const items = all<any>(ctx.db, 'SELECT * FROM order_items WHERE order_id = ?', orderId);
  const already = returnedByProduct(ctx, orderId);
  const discountRatio = o.subtotal_cents ? (o.subtotal_cents - o.discount_cents) / o.subtotal_cents : 1;
  const valid = lines.filter((l) => l.quantity > 0);
  if (!valid.length) throw new ReferralError('Indicá al menos una unidad devuelta.');
  tx(ctx.db, () => {
    for (const l of valid) {
      const it = items.find((i) => i.product_id === l.productId);
      if (!it) throw new ReferralError('Producto que no está en el pedido.');
      const left = it.quantity - (already.get(l.productId)?.quantity ?? 0);
      if (!Number.isInteger(l.quantity) || l.quantity > left) throw new ReferralError(`Se pueden devolver como máximo ${left} unidades de ${it.name_snapshot}.`);
      const amount = Math.round(it.unit_price_cents * l.quantity * discountRatio);
      run(ctx.db, 'INSERT INTO order_returns (order_id, product_id, quantity, amount_cents, note, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        orderId, l.productId, l.quantity, amount, note.trim(), by, ctx.clock.now().toISOString());
    }
    logEvent(ctx, orderId, 'devolucion_registrada', by, { lineas: valid, nota: note.trim() });
  });
}

// ---------- Comisiones ----------

export type CommissionStatus = 'pendiente' | 'liquidable' | 'pagada' | 'anulada';
export const COMMISSION_STATUS_LABEL: Record<CommissionStatus, string> = {
  pendiente: 'Pendiente', liquidable: 'Liquidable', pagada: 'Pagada', anulada: 'Anulada',
};

export interface Commission {
  orderId: string;
  publicCode: string;
  code: string;
  createdAt: string;
  pct: number;
  /** Productos cobrados, neto de descuento (con IVA). */
  productsNetCents: number;
  returnedCents: number;
  /** Base de cálculo: productos cobrados, neto de descuento, IVA, envío y devoluciones. */
  baseCents: number;
  amountCents: number;
  status: CommissionStatus;
  /** Desde cuándo es liquidable (entrega + plazo de devolución). */
  liquidableFrom: string | null;
  isSimulation: boolean;
  payoutId: number | null;
  why: string;
}

const CHARGED = [PAYMENT_STATUS.CAPTURADO, PAYMENT_STATUS.SIMULACION_DEMO] as string[];

/** Comisiones de todos los pedidos atribuidos a un código que cobra comisión. */
export function listCommissions(ctx: Ctx, opts: { code?: string } = {}): Commission[] {
  const now = ctx.clock.now().getTime();
  const iva = STORE_CONFIG.referral.ivaRate;
  const windowMs = STORE_CONFIG.withdrawalDays * 86400_000;
  const rows = all<any>(ctx.db,
    `SELECT o.*, p.payout_id FROM orders o JOIN origin_codes c ON c.code = o.origin_code
       LEFT JOIN commission_paid_orders p ON p.order_id = o.id
      WHERE c.kind IN (${COMMISSION_KINDS.map(() => '?').join(',')}) ${opts.code ? 'AND o.origin_code = ?' : ''}
      ORDER BY o.created_at`, ...COMMISSION_KINDS, ...(opts.code ? [opts.code] : []));
  const out: Commission[] = [];
  for (const o of rows) {
    // Solo pedidos efectivamente cobrados (o completados en la demo, rotulados como simulados).
    if (!CHARGED.includes(o.payment_status) && o.payment_status !== PAYMENT_STATUS.DEVOLUCION_PENDIENTE) continue;
    const pct = o.commission_pct ?? 0;
    const productsNet = o.subtotal_cents - o.discount_cents;
    const returned = all<any>(ctx.db, 'SELECT COALESCE(SUM(amount_cents),0) a FROM order_returns WHERE order_id = ?', o.id)[0].a as number;
    const netOfReturns = Math.max(0, productsNet - returned);
    const base = Math.round(netOfReturns / (1 + iva));
    const amount = Math.round((base * pct) / 100);
    const deliveredMs = o.delivered_at ? Date.parse(o.delivered_at) : null;
    const liquidableFrom = deliveredMs !== null ? new Date(deliveredMs + windowMs).toISOString() : null;
    let status: CommissionStatus;
    let why: string;
    if (o.status === ORDER_STATUS.CANCELADO || o.payment_status === PAYMENT_STATUS.DEVOLUCION_PENDIENTE) {
      status = 'anulada'; why = 'Pedido cancelado: no hubo venta cobrada que comisionar.';
    } else if (returned > 0 && netOfReturns === 0) {
      status = 'anulada'; why = 'Devolución total.';
    } else if (o.payout_id) {
      status = 'pagada'; why = `Registrada como pagada (liquidación #${o.payout_id}).`;
    } else if (deliveredMs === null) {
      status = 'pendiente'; why = 'Todavía no se entregó.';
    } else if (now < deliveredMs + windowMs) {
      status = 'pendiente'; why = `Entregado: espera el plazo de devolución de ${STORE_CONFIG.withdrawalDays} días.`;
    } else {
      status = 'liquidable'; why = returned ? 'Plazo de devolución cerrado; base ajustada por devolución parcial.' : 'Entregado y cerrado el plazo de devolución.';
    }
    out.push({
      orderId: o.id, publicCode: o.public_code, code: o.origin_code, createdAt: o.created_at, pct,
      productsNetCents: productsNet, returnedCents: returned, baseCents: status === 'anulada' ? 0 : base,
      amountCents: status === 'anulada' ? 0 : amount, status, liquidableFrom, isSimulation: !!o.is_simulation,
      payoutId: o.payout_id ?? null, why,
    });
  }
  return out;
}

export function referrerSummary(ctx: Ctx) {
  const codes = all<any>(ctx.db, 'SELECT * FROM origin_codes ORDER BY kind, code');
  const comms = listCommissions(ctx);
  return codes.map((c) => {
    const mine = comms.filter((x) => x.code === c.code);
    const sum = (s: CommissionStatus) => mine.filter((x) => x.status === s).reduce((a, x) => a + x.amountCents, 0);
    const attributed = get<any>(ctx.db, `SELECT COUNT(*) n, COALESCE(SUM(CASE WHEN payment_status IN ('capturado','simulacion_demo') THEN subtotal_cents - discount_cents ELSE 0 END),0) v,
        SUM(CASE WHEN payment_status IN ('capturado','simulacion_demo') THEN 1 ELSE 0 END) paid
        FROM orders WHERE origin_code = ?`, c.code);
    return {
      ...c,
      earnsCommission: COMMISSION_KINDS.includes(c.kind),
      pctNow: pctFor(ctx, c.code),
      ordersStarted: attributed.n as number,
      ordersCharged: (attributed.paid ?? 0) as number,
      salesCents: attributed.v as number,
      baseCents: mine.filter((x) => x.status !== 'anulada').reduce((a, x) => a + x.baseCents, 0),
      pendingCents: sum('pendiente'),
      liquidableCents: sum('liquidable'),
      paidCents: sum('pagada'),
      cancelledCount: mine.filter((x) => x.status === 'anulada').length,
    };
  });
}

/**
 * Resumen mensual para revisión manual: comisiones que se volvieron liquidables en el mes
 * (entrega + plazo de devolución dentro del mes) y que todavía no se registraron como pagadas.
 */
export function monthlySettlement(ctx: Ctx, month: string) {
  if (!/^\d{4}-\d{2}$/.test(month)) throw new ReferralError('Mes inválido (AAAA-MM).');
  const comms = listCommissions(ctx).filter((c) => c.liquidableFrom && c.liquidableFrom.slice(0, 7) <= month && (c.status === 'liquidable' || (c.status === 'pagada')));
  const byCode = new Map<string, Commission[]>();
  for (const c of comms) byCode.set(c.code, [...(byCode.get(c.code) ?? []), c]);
  const codes = new Map(all<any>(ctx.db, 'SELECT * FROM origin_codes').map((c) => [c.code, c]));
  const payoutMonth = new Map(all<any>(ctx.db, 'SELECT id, month FROM commission_payouts').map((p) => [p.id as number, p.month as string]));
  return [...byCode.entries()].map(([code, list]) => {
    const toPay = list.filter((c) => c.status === 'liquidable');
    return {
      code, holderName: codes.get(code)?.holder_name ?? code, kind: codes.get(code)?.kind,
      orders: toPay, baseCents: toPay.reduce((a, c) => a + c.baseCents, 0), amountCents: toPay.reduce((a, c) => a + c.amountCents, 0),
      alreadyPaid: list.filter((c) => c.status === 'pagada' && payoutMonth.get(c.payoutId!) === month),
      hasSimulated: list.some((c) => c.isSimulation),
    };
  }).filter((r) => r.orders.length || r.alreadyPaid.length);
}

/** Registra que CanCat pagó (por fuera del sistema) las comisiones liquidables de un referente. */
export function recordPayout(ctx: Ctx, code: string, month: string, reference: string, by: string) {
  if (!reference.trim()) throw new ReferralError('Indicá la referencia del pago hecho por fuera (n.º de transferencia o comprobante).');
  const row = monthlySettlement(ctx, month).find((r) => r.code === code);
  if (!row || !row.orders.length) throw new ReferralError('No hay comisiones liquidables para registrar.');
  if (row.orders.some((o) => o.isSimulation)) throw new ReferralError('Hay pedidos simulados de la demo: no se registran como pagados.');
  return tx(ctx.db, () => {
    const r = run(ctx.db, 'INSERT INTO commission_payouts (origin_code, month, amount_cents, order_ids, reference, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      code, month, row.amountCents, JSON.stringify(row.orders.map((o) => o.orderId)), reference.trim(), by, ctx.clock.now().toISOString());
    const id = Number(r.lastInsertRowid);
    for (const o of row.orders) run(ctx.db, 'INSERT INTO commission_paid_orders (order_id, payout_id) VALUES (?, ?)', o.orderId, id);
    return id;
  });
}

// ---------- Tablero de origen ----------

export type DashGroup = 'origen' | 'comercio' | 'producto';

export function originDashboard(ctx: Ctx, group: DashGroup) {
  const orders = all<any>(ctx.db, `SELECT o.*, m.trade_name, c.kind origin_kind, c.holder_name FROM orders o
    LEFT JOIN merchants m ON m.id = o.assigned_merchant_id LEFT JOIN origin_codes c ON c.code = o.origin_code`);
  const acceptedAt = new Map(all<any>(ctx.db, "SELECT order_id, MAX(responded_at) t FROM assignment_attempts WHERE outcome = 'aceptado' GROUP BY order_id").map((r) => [r.order_id, r.t]));
  const returned = new Set(all<any>(ctx.db, 'SELECT DISTINCT order_id FROM order_returns').map((r) => r.order_id));
  const items = all<any>(ctx.db, 'SELECT order_id, product_id, name_snapshot FROM order_items');
  const keyLabel = new Map<string, string>();
  const keysFor = (o: any): string[] => {
    if (group === 'origen') {
      const k = o.origin_code ?? 'compra_directa';
      keyLabel.set(k, o.origin_code ? `${o.origin_code} · ${ORIGIN_KINDS[o.origin_kind as OriginKind] ?? ''} ${o.holder_name ?? ''}` : 'Compra directa (sin código)');
      return [k];
    }
    if (group === 'comercio') {
      const k = o.assigned_merchant_id ?? 'sin_comercio';
      keyLabel.set(k, o.trade_name ?? 'Sin comercio asignado');
      return [k];
    }
    return items.filter((i) => i.order_id === o.id).map((i) => { keyLabel.set(i.product_id, i.name_snapshot); return i.product_id; });
  };
  const rows = new Map<string, { started: number; confirmed: number; delivered: number; returned: number; onTime: number; confMins: number[]; simulated: number }>();
  for (const o of orders) {
    for (const k of keysFor(o)) {
      const r = rows.get(k) ?? { started: 0, confirmed: 0, delivered: 0, returned: 0, onTime: 0, confMins: [], simulated: 0 };
      r.started++;
      if (o.is_simulation) r.simulated++;
      const acc = acceptedAt.get(o.id);
      if (acc) r.confMins.push((Date.parse(acc) - Date.parse(o.created_at)) / 60_000);
      if (CHARGED.includes(o.payment_status) || o.status === ORDER_STATUS.DEMO_COMPLETADA) r.confirmed++;
      if (o.delivered_at) {
        r.delivered++;
        if (!o.delivery_due_at || o.delivered_at <= o.delivery_due_at) r.onTime++;
      }
      if (returned.has(o.id)) r.returned++;
      rows.set(k, r);
    }
  }
  const median = (xs: number[]) => {
    if (!xs.length) return null;
    const s = [...xs].sort((a, b) => a - b);
    return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
  };
  return [...rows.entries()].map(([key, r]) => ({ key, label: keyLabel.get(key) ?? key, ...r, medianConfirmMinutes: median(r.confMins) }))
    .sort((a, b) => b.started - a.started);
}

/**
 * Primeras compras de un comprador (por correo, que queda en CanCat) que entraron con un código,
 * se entregaron y no tuvieron devoluciones. Es una lista para revisar referidos a mano: no se
 * paga ninguna recompensa automáticamente.
 */
export function firstPurchasesForReview(ctx: Ctx) {
  const rows = all<any>(ctx.db, `SELECT o.rowid rid, o.id, o.public_code, o.origin_code, o.created_at, o.delivered_at, o.is_simulation, b.email, c.holder_name, c.kind
      FROM orders o JOIN order_buyers b ON b.order_id = o.id JOIN origin_codes c ON c.code = o.origin_code
     WHERE o.delivered_at IS NOT NULL ORDER BY o.created_at`);
  return rows.filter((o) => {
    const earlier = get(ctx.db, `SELECT 1 FROM orders x JOIN order_buyers y ON y.order_id = x.id
        WHERE LOWER(y.email) = LOWER(?) AND (x.created_at < ? OR (x.created_at = ? AND x.rowid < ?))
          AND x.payment_status IN ('capturado','simulacion_demo')`, o.email, o.created_at, o.created_at, o.rid);
    const ret = get(ctx.db, 'SELECT 1 FROM order_returns WHERE order_id = ?', o.id);
    return !earlier && !ret;
  }).map(({ email: _email, rid: _rid, ...o }) => o); // el correo no se muestra en esta lista
}
