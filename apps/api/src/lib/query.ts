/** Values read from an address (?page=2&from=2026-01-01). Anyone can type anything there, so each is checked before the database sees it. */

/** A database id, or undefined when the text is not one. */
export function intParam(v: unknown): number | undefined {
  const n = typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isInteger(n) && n > 0 && n <= 2_147_483_647 ? n : undefined;
}

/** A page number from 1 up. Anything else means the first page. */
export const pageParam = (v: unknown): number => Math.min(1_000_000, Math.max(1, Math.floor(Number(v)) || 1));

/** A day written 2026-11-20 that really exists (not 2026-02-30), or undefined. */
export function dayParam(v: unknown): string | undefined {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return undefined;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(v) ? v : undefined;
}
