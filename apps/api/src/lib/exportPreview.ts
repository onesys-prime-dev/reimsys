/**
 * What the screen shows before an export is downloaded: how many rows, the total, and the first few rows.
 * It is made from the very rows the file is made from, so what is previewed is what is downloaded.
 */
export const PREVIEW_ROWS = 10;

type Cell = string | number;

export function sheetPreview(o: {
  format: string;
  filename: string;
  head: string[];
  data: Cell[][];
  /** Rows that match the filters, which can be more than the file holds. */
  found: number;
  cap: number;
  /** The columns worth looking at on the screen; the file has all of them. */
  show: string[];
  /** The column to add up, if any. */
  total?: { column: string; label: string };
}) {
  const at = (name: string) => o.head.indexOf(name);
  const shown = o.show.filter((c) => at(c) >= 0);
  let sum: number | null = null;
  if (o.total && at(o.total.column) >= 0) {
    const i = at(o.total.column);
    sum = Math.round(o.data.reduce((s, r) => s + (Number(r[i]) || 0), 0) * 100) / 100;
  }
  return {
    format: o.format.toUpperCase(),
    filename: o.filename,
    count: o.data.length,
    found: o.found,
    capped: o.found > o.data.length,
    cap: o.cap,
    total: sum,
    totalLabel: o.total?.label ?? null,
    columnCount: o.head.length,
    columns: shown,
    rows: o.data.slice(0, PREVIEW_ROWS).map((r) => shown.map((c) => r[at(c)] ?? '')),
    asOf: new Date().toISOString(),
  };
}
