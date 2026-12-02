import { Ctx } from '../context.js';
import { all, get } from '../db/index.js';
import { getActiveConfig } from './scores.js';

/**
 * Búsqueda del catálogo: texto, especie, categoría, rango de precio y orden se combinan entre
 * sí. Usa solo los precios cargados en `products` (no inventa ni estima precios).
 */

export const SORTS = {
  relevancia: 'Destacados',
  nombre: 'Nombre (A-Z)',
  precio_asc: 'Precio: menor a mayor',
  precio_desc: 'Precio: mayor a menor',
} as const;
export type Sort = keyof typeof SORTS;

export interface CatalogFilters {
  q: string;
  especie: '' | 'perro' | 'gato';
  categoria: string;
  /** En pesos, enteros. null = sin límite. */
  precioMin: number | null;
  precioMax: number | null;
  orden: Sort;
}

export interface CatalogResult {
  filters: CatalogFilters;
  products: any[];
  categorias: string[];
  /** Rango de precios del catálogo activo, en pesos (para orientar al comprador). */
  priceBounds: { min: number; max: number } | null;
  notices: string[];
}

/** Acepta "12000", "12.000", "$ 12.000" o "12000,50" (se redondea hacia afuera del rango). */
export function parsePesos(v: unknown, round: 'floor' | 'ceil'): number | null {
  if (v === undefined || v === null) return null;
  const s = String(v).replace(/\$|\s/g, '').replace(/\./g, '').replace(',', '.');
  if (!s) return null;
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0) return null;
  return round === 'floor' ? Math.floor(n) : Math.ceil(n);
}

export function parseCatalogQuery(ctx: Ctx, query: Record<string, unknown>): { filters: CatalogFilters; categorias: string[]; notices: string[] } {
  const notices: string[] = [];
  const categorias = all<any>(ctx.db, 'SELECT DISTINCT category FROM products WHERE active = 1 AND category IS NOT NULL ORDER BY category')
    .map((c) => c.category as string);
  const especie = String(query.especie ?? '');
  const categoria = String(query.categoria ?? '');
  const orden = String(query.orden ?? '');
  let precioMin = parsePesos(query.precio_min, 'floor');
  let precioMax = parsePesos(query.precio_max, 'ceil');
  if (String(query.precio_min ?? '').trim() && precioMin === null) notices.push('El precio mínimo no es un número válido: no se aplicó.');
  if (String(query.precio_max ?? '').trim() && precioMax === null) notices.push('El precio máximo no es un número válido: no se aplicó.');
  if (precioMin !== null && precioMax !== null && precioMin > precioMax) {
    [precioMin, precioMax] = [precioMax, precioMin];
    notices.push('El mínimo era mayor que el máximo: los invertimos.');
  }
  if (precioMin === 0) precioMin = null;
  return {
    filters: {
      q: String(query.q ?? '').trim().slice(0, 80),
      especie: especie === 'perro' || especie === 'gato' ? especie : '',
      categoria: categorias.includes(categoria) ? categoria : '',
      precioMin,
      precioMax,
      orden: (orden in SORTS ? orden : 'relevancia') as Sort,
    },
    categorias,
    notices,
  };
}

export function searchCatalog(ctx: Ctx, query: Record<string, unknown>): CatalogResult {
  const { filters: f, categorias, notices } = parseCatalogQuery(ctx, query);
  const where = ['active = 1'];
  const args: any[] = [];
  if (f.q) {
    where.push("(name LIKE ? ESCAPE '\\' OR presentation LIKE ? ESCAPE '\\' OR category LIKE ? ESCAPE '\\' OR sku LIKE ? ESCAPE '\\')");
    const like = `%${f.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    args.push(like, like, like, like);
  }
  if (f.especie) { where.push("species IN (?, 'ambos')"); args.push(f.especie); }
  if (f.categoria) { where.push('category = ?'); args.push(f.categoria); }
  if (f.precioMin !== null) { where.push('price_cents >= ?'); args.push(f.precioMin * 100); }
  if (f.precioMax !== null) { where.push('price_cents <= ?'); args.push(f.precioMax * 100); }
  const orderBy = { relevancia: 'rowid', nombre: 'name', precio_asc: 'price_cents, name', precio_desc: 'price_cents DESC, name' }[f.orden];
  const products = all<any>(ctx.db, `SELECT * FROM products WHERE ${where.join(' AND ')} ORDER BY ${orderBy}`, ...args);
  const b = get<any>(ctx.db, 'SELECT MIN(price_cents) mn, MAX(price_cents) mx FROM products WHERE active = 1');
  return {
    filters: f,
    products,
    categorias,
    priceBounds: b?.mn === null || b?.mn === undefined ? null : { min: Math.floor(b.mn / 100), max: Math.ceil(b.mx / 100) },
    notices,
  };
}

/** Filtros activos (para mostrarlos y quitarlos uno a uno). El orden no es un filtro. */
export function activeCatalogFilters(f: CatalogFilters, fmtPesos: (n: number) => string): { key: keyof CatalogFilters | 'precio'; label: string }[] {
  const out: { key: keyof CatalogFilters | 'precio'; label: string }[] = [];
  if (f.q) out.push({ key: 'q', label: `Búsqueda: “${f.q}”` });
  if (f.especie) out.push({ key: 'especie', label: f.especie === 'perro' ? 'Perros' : 'Gatos' });
  if (f.categoria) out.push({ key: 'categoria', label: `Categoría: ${f.categoria}` });
  if (f.precioMin !== null && f.precioMax !== null) out.push({ key: 'precio', label: `Precio: ${fmtPesos(f.precioMin)} a ${fmtPesos(f.precioMax)}` });
  else if (f.precioMin !== null) out.push({ key: 'precio', label: `Precio: desde ${fmtPesos(f.precioMin)}` });
  else if (f.precioMax !== null) out.push({ key: 'precio', label: `Precio: hasta ${fmtPesos(f.precioMax)}` });
  return out;
}

/**
 * Unidades ofrecidas por la red, contando SOLO inventario de comercios activos actualizado
 * dentro del plazo de frescura configurado. Un local con inventario vencido no suma
 * disponibilidad. Nunca se muestra disponibilidad por comercio al comprador.
 */
export function networkStock(ctx: Ctx): Map<string, number> {
  const maxAgeH = getActiveConfig(ctx).cfg.maxInventoryAgeHours;
  const since = new Date(ctx.clock.now().getTime() - maxAgeH * 3600_000).toISOString();
  const m = new Map<string, number>();
  for (const row of all<any>(
    ctx.db,
    `SELECT i.product_id, SUM(i.quantity) q FROM merchant_inventory i JOIN merchants m ON m.id = i.merchant_id
      WHERE m.status = 'activo' AND i.offered = 1 AND i.quantity > 0 AND i.updated_at >= ? GROUP BY i.product_id`,
    since,
  )) m.set(row.product_id, row.q);
  return m;
}
