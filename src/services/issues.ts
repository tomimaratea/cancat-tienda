import { ISSUE_KINDS, IssueKind, NO_RESPONSE_LABEL, RESPONSIBLES, Responsible } from '../config/defaults.js';
import { Ctx } from '../context.js';
import { all, get, run, tx } from '../db/index.js';
import { logEvent } from './core.js';

/**
 * Motivos estructurados de rechazos, faltantes, cancelaciones, faltas de entrega y reclamos.
 *
 * El catálogo vive en `issue_reasons` (configurable desde /admin/motivos). Cada caso guarda su
 * motivo y su responsable. Solo los casos con responsable "comercio" cuentan en el puntaje:
 * lo causado por el comprador, CanCat, el operador logístico o fuerza mayor no se le atribuye,
 * y "a determinar" queda neutro hasta que una persona de CanCat lo clasifique.
 */

export interface IssueReason {
  code: string;
  label: string;
  responsible: Responsible;
  kinds: IssueKind[];
  countsAsStock: boolean;
  systemOnly: boolean;
  requiresDetail: boolean;
  active: boolean;
}

export class IssueError extends Error {}

const toReason = (r: any): IssueReason => ({
  code: r.code,
  label: r.label,
  responsible: r.responsible,
  kinds: String(r.kinds).split(',').filter(Boolean) as IssueKind[],
  countsAsStock: !!r.counts_as_stock,
  systemOnly: !!r.system_only,
  requiresDetail: !!r.requires_detail,
  active: !!r.active,
});

export function listReasons(ctx: Ctx, opts: { kind?: IssueKind; forMerchant?: boolean; includeInactive?: boolean } = {}): IssueReason[] {
  return all<any>(ctx.db, 'SELECT * FROM issue_reasons ORDER BY label')
    .map(toReason)
    .filter((r) => (opts.includeInactive || r.active)
      && (!opts.kind || r.kinds.includes(opts.kind))
      && (!opts.forMerchant || !r.systemOnly));
}

export function getReason(ctx: Ctx, code: string | null | undefined): IssueReason | undefined {
  if (!code) return undefined;
  const r = get<any>(ctx.db, 'SELECT * FROM issue_reasons WHERE code = ?', code);
  return r ? toReason(r) : undefined;
}

export function reasonLabel(ctx: Ctx, code: string | null | undefined): string {
  if (!code) return '-';
  if (code === 'sin_respuesta') return getReason(ctx, code)?.label ?? NO_RESPONSE_LABEL;
  return getReason(ctx, code)?.label ?? code;
}

export const responsibleLabel = (r: string | null | undefined) => (r ? (RESPONSIBLES as any)[r] ?? r : '-');
export const kindLabel = (k: string) => (ISSUE_KINDS as any)[k] ?? k;
export const isResponsible = (r: unknown): r is Responsible => typeof r === 'string' && r in RESPONSIBLES;

/**
 * Valida un motivo para un tipo de evento y devuelve el responsable que corresponde.
 * Si quien declara es el comercio y el motivo apunta a otro responsable, el caso queda con ese
 * responsable por defecto (no penaliza) y se muestra en el panel como "declarado por el
 * comercio" para que CanCat lo revise.
 */
export function resolveReason(ctx: Ctx, kind: IssueKind, code: string, detail: string | undefined, opts: { byMerchant?: boolean } = {}) {
  const reason = getReason(ctx, code);
  if (!reason || !reason.active) throw new IssueError('Motivo inválido o inactivo.');
  if (!reason.kinds.includes(kind)) throw new IssueError(`El motivo "${reason.label}" no corresponde a ${kindLabel(kind).toLowerCase()}.`);
  if (opts.byMerchant && reason.systemOnly) throw new IssueError('Ese motivo lo registra el sistema.');
  if (reason.requiresDetail && !detail?.trim()) throw new IssueError(`Describí el motivo ("${reason.label}" exige detalle).`);
  return reason;
}

export interface IssueInput {
  orderId: string;
  kind: Exclude<IssueKind, 'rechazo' | 'sin_stock' | 'sin_respuesta'>;
  reasonCode: string;
  /** Solo CanCat puede fijar un responsable distinto del que indica el catálogo. */
  responsible?: Responsible;
  detail?: string;
  by: string;
  byMerchant?: boolean;
}

/** Registra una cancelación, falta de entrega, faltante o reclamo con su motivo estructurado. */
export function registerIssue(ctx: Ctx, input: IssueInput): number {
  const o = get<any>(ctx.db, 'SELECT id, assigned_merchant_id FROM orders WHERE id = ?', input.orderId);
  if (!o) throw new IssueError('Pedido inexistente');
  const reason = resolveReason(ctx, input.kind, input.reasonCode, input.detail, { byMerchant: input.byMerchant });
  if (input.responsible && input.byMerchant) throw new IssueError('El responsable lo define CanCat.');
  if (input.responsible && !isResponsible(input.responsible)) throw new IssueError('Responsable inválido.');
  const responsible = input.responsible ?? reason.responsible;
  if (responsible === 'comercio' && !o.assigned_merchant_id) throw new IssueError('El pedido no tiene comercio asignado.');
  return tx(ctx.db, () => {
    const r = run(
      ctx.db,
      `INSERT INTO order_issues (order_id, merchant_id, kind, reason_code, responsible, detail, declared_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      o.id, o.assigned_merchant_id ?? null, input.kind, reason.code, responsible, input.detail?.trim() || null, input.by,
      ctx.clock.now().toISOString(),
    );
    // El registro de eventos del pedido conserva la auditoría.
    logEvent(ctx, o.id, responsible === 'comercio' ? 'incidente_atribuible' : 'incidencia_no_atribuible', input.by, {
      merchant_id: o.assigned_merchant_id ?? null, tipo: input.kind, motivo: reason.code, responsable: responsible, nota: input.detail ?? null,
    });
    return Number(r.lastInsertRowid);
  });
}

/** CanCat reclasifica el responsable de un caso con una nota de evidencia. Queda auditado. */
/** Asigna el caso a un revisor interno de CanCat (queda auditado). */
export function assignReviewer(ctx: Ctx, source: 'intento' | 'incidencia', id: number, reviewer: string, by = 'admin') {
  const name = reviewer.trim();
  if (!name) throw new IssueError('Indicá quién revisa el caso.');
  const table = source === 'intento' ? 'assignment_attempts' : 'order_issues';
  const row = get<any>(ctx.db, `SELECT id, review_assignee FROM ${table} WHERE id = ?`, id);
  if (!row) throw new IssueError('Caso inexistente');
  run(ctx.db, `UPDATE ${table} SET review_assignee = ? WHERE id = ?`, name, id);
  run(ctx.db, 'INSERT INTO admin_audit (action, detail, by, created_at) VALUES (?, ?, ?, ?)', 'asignar_revisor',
    JSON.stringify({ source, id, antes: row.review_assignee ?? null, ahora: name }), by, ctx.clock.now().toISOString());
}

/** Historial de reclasificaciones de un caso (evidencia, autor y fecha). */
export function reviewHistory(ctx: Ctx, source: 'intento' | 'incidencia', id: number) {
  return all<any>(ctx.db, 'SELECT * FROM issue_reviews WHERE source = ? AND ref_id = ? ORDER BY id', source, id);
}

export function reclassify(ctx: Ctx, source: 'intento' | 'incidencia', id: number, responsible: Responsible, note: string, by: string) {
  if (!isResponsible(responsible)) throw new IssueError('Responsable inválido.');
  if (!by.trim()) throw new IssueError('Indicá quién hace la revisión.');
  if (!note.trim()) throw new IssueError('Dejá una nota con la evidencia de la reclasificación.');
  const now = ctx.clock.now().toISOString();
  tx(ctx.db, () => {
    if (source === 'intento') {
      const a = get<any>(ctx.db, "SELECT * FROM assignment_attempts WHERE id = ? AND outcome IN ('rechazado','sin_stock','sin_respuesta')", id);
      if (!a) throw new IssueError('Intento inexistente');
      run(ctx.db, 'UPDATE assignment_attempts SET responsible = ?, reviewed_by = ?, reviewed_at = ?, review_note = ? WHERE id = ?', responsible, by, now, note, id);
      run(ctx.db, 'INSERT INTO issue_reviews (source, ref_id, order_id, before, after, evidence, reviewer, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', 'intento', id, a.order_id, a.responsible ?? null, responsible, note.trim(), by, now);
      logEvent(ctx, a.order_id, 'reclasificacion', by, { intento: id, merchant_id: a.merchant_id, antes: a.responsible, responsable: responsible, nota: note });
    } else {
      const i = get<any>(ctx.db, 'SELECT * FROM order_issues WHERE id = ?', id);
      if (!i) throw new IssueError('Incidencia inexistente');
      if (responsible === 'comercio' && !i.merchant_id) throw new IssueError('El pedido no tiene comercio asignado.');
      run(ctx.db, 'UPDATE order_issues SET responsible = ?, reviewed_by = ?, reviewed_at = ?, review_note = ? WHERE id = ?', responsible, by, now, note, id);
      run(ctx.db, 'INSERT INTO issue_reviews (source, ref_id, order_id, before, after, evidence, reviewer, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', 'incidencia', id, i.order_id, i.responsible, responsible, note.trim(), by, now);
      logEvent(ctx, i.order_id, 'reclasificacion', by, { incidencia: id, merchant_id: i.merchant_id, antes: i.responsible, responsable: responsible, nota: note });
    }
  });
}

export interface ReasonEdit {
  code: string;
  label: string;
  responsible: Responsible;
  kinds: IssueKind[];
  countsAsStock: boolean;
  requiresDetail: boolean;
  active: boolean;
}

/**
 * Alta o edición de un motivo. Cambiar el responsable por defecto afecta solo a los casos
 * nuevos: los ya registrados conservan el responsable que se les asignó.
 */
export function saveReason(ctx: Ctx, e: ReasonEdit, by: string): string[] {
  const errs: string[] = [];
  if (!/^[a-z][a-z0-9_]{2,40}$/.test(e.code)) errs.push('Código: minúsculas, números y guion bajo (3 a 41 caracteres).');
  if (!e.label.trim()) errs.push('Falta la etiqueta.');
  if (!isResponsible(e.responsible)) errs.push('Responsable inválido.');
  if (!e.kinds.length || e.kinds.some((k) => !(k in ISSUE_KINDS))) errs.push('Elegí al menos un tipo de evento válido.');
  if (errs.length) return errs;
  const existing = get<any>(ctx.db, 'SELECT * FROM issue_reasons WHERE code = ?', e.code);
  const now = ctx.clock.now().toISOString();
  if (existing) {
    run(
      ctx.db,
      `UPDATE issue_reasons SET label = ?, responsible = ?, kinds = ?, counts_as_stock = ?, requires_detail = ?, active = ?, updated_at = ?, updated_by = ? WHERE code = ?`,
      e.label.trim(), e.responsible, e.kinds.join(','), e.countsAsStock ? 1 : 0, e.requiresDetail ? 1 : 0, e.active ? 1 : 0, now, by, e.code,
    );
  } else {
    run(
      ctx.db,
      `INSERT INTO issue_reasons (code, label, responsible, kinds, counts_as_stock, system_only, requires_detail, active, updated_at, updated_by)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
      e.code, e.label.trim(), e.responsible, e.kinds.join(','), e.countsAsStock ? 1 : 0, e.requiresDetail ? 1 : 0, e.active ? 1 : 0, now, by,
    );
  }
  return [];
}
