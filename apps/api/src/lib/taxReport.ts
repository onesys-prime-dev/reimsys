import type { Prisma } from '@prisma/client';
import { incompleteReasons, round2, taxImpact, withholdingOn } from '@reimsys/shared';
import { prisma } from '../db.js';
import { getSettings } from './appSettings.js';
import { visibleWhere } from './receipts.js';
import type { AuthContext } from '../types.js';

const dec = (v: { toString(): string } | null) => (v === null ? null : Number(v));

/** Management sees every employee; a Med Ref sees only their own receipts, which visibleWhere already limits. */
export const seesEveryone = (auth: AuthContext) => {
  const p = auth.permissions;
  return p.has('receipt.view_all') || p.has('review.check') || p.has('review.decide') || p.has('audit.view');
};

export interface ImpactRow {
  id: number; refNo: string; status: string; vendor: string; date: string; employeeId: number; employee: string; gross: number;
  withheld: boolean | null; /** A product's answer is always No, so it is not counted as one that answered No. */ transactionType: string | null; taxWithheld: number; potentialLoss: number; computable: boolean; reasons: string[];
  /** How the loss is worked out, when it can be: the rate on the gross amount against the rate on the net amount. */
  calc: { rate: number; gross: number; net: number; ifNo: number; ifYes: number } | null;
}

/**
 * The tax figures of every receipt this person can see, worked out from the saved answers with the same shared code the form uses.
 * Drafts and disapproved receipts are left out: they never reach payment. Everything is a potential figure, not a verified one.
 */
const LIMIT = 20000;
export async function impactRows(auth: AuthContext, filter: { from?: string; to?: string; employeeId?: number } = {}): Promise<ImpactRow[]> {
  const rules = getSettings();
  const where: Prisma.ReceiptWhereInput = {
    AND: [
      visibleWhere(auth),
      { birInvoice: true, status: { notIn: ['draft', 'disapproved'] } },
      // Only management sees other people's receipts here. Anyone else (Accounting can see approved receipts of everyone) gets their own.
      seesEveryone(auth) ? (filter.employeeId ? { encoderId: filter.employeeId } : {}) : { encoderId: auth.user.id },
      filter.from || filter.to ? { receiptDate: { ...(filter.from ? { gte: new Date(filter.from + 'T00:00:00Z') } : {}), ...(filter.to ? { lte: new Date(filter.to + 'T00:00:00Z') } : {}) } } : {},
    ],
  };
  const rows = await prisma.receipt.findMany({ where, include: { encoder: { select: { id: true, name: true } } }, orderBy: { receiptDate: 'desc' }, take: LIMIT + 1 });
  const cut = rows.length > LIMIT;
  if (cut) rows.pop();
  return Object.assign(rows.map((r) => {
    const f = { birInvoice: r.birInvoice, amount: Number(r.amount), vatableAmount: dec(r.vatableAmount), vatAmount: dec(r.vatAmount), vatExemptAmount: dec(r.vatExemptAmount), withheld: r.withheld, whtRate: dec(r.whtRate), transactionType: r.transactionType, receiptDate: r.receiptDate.toISOString().slice(0, 10) };
    const t = taxImpact(f, rules);
    return {
      id: r.id, refNo: r.refNo, status: r.status, vendor: r.payee, date: r.receiptDate.toISOString().slice(0, 10), employeeId: r.encoder.id, employee: r.encoder.name,
      gross: f.amount, withheld: r.withheld, transactionType: r.transactionType, taxWithheld: r.withheld ? dec(r.whtAmount) ?? 0 : 0,
      potentialLoss: t.potentialLoss, computable: t.computable,
      calc: t.computable ? { rate: t.rate, gross: t.gross, net: t.net, ifNo: t.ifNo, ifYes: t.ifYes } : null,
      reasons: incompleteReasons({ birInvoice: r.birInvoice, invoiceNo: r.invoiceNo, vendorAddress: r.vendorAddress, vendorTin: r.vendorTin, vatType: r.vatType, vatableAmount: f.vatableAmount, vatAmount: f.vatAmount, withheld: r.withheld, transactionType: r.transactionType, receiptDate: f.receiptDate }, rules),
    };
  }), { truncated: cut });
}

const sum = (rows: ImpactRow[], pick: (r: ImpactRow) => number) => round2(rows.reduce((t, r) => t + pick(r), 0));

export function totalsOf(rows: ImpactRow[]) {
  const incomplete = rows.filter((r) => r.reasons.length);
  return {
    receipts: rows.length,
    answeredYes: rows.filter((r) => r.withheld === true).length,
    answeredNo: rows.filter((r) => r.withheld === false && withholdingOn(r.transactionType, r.date) !== false).length,
    taxWithheld: sum(rows, (r) => r.taxWithheld),
    potentialLoss: sum(rows, (r) => r.potentialLoss),
    incomplete: incomplete.length,
    // The money tied up in receipts that are incomplete: their potential loss, which is zero when it cannot be worked out.
    incompleteLoss: sum(incomplete, (r) => r.potentialLoss),
    notEstimable: incomplete.filter((r) => !r.computable).length,
  };
}

/** How many receipts with a problem are listed at once for one person. The total is always given beside them. */
const SHOWN = 50;

/** One person's receipts with a problem, in one month or the whole period: how many there are, and the newest of them (rows arrive newest first). */
export function problemReceipts(rows: ImpactRow[], month?: string) {
  const issues = rows.filter((r) => r.reasons.length && (!month || r.date.startsWith(month)));
  return {
    total: issues.length,
    items: issues.slice(0, SHOWN).map((r) => ({ id: r.id, refNo: r.refNo, vendor: r.vendor, date: r.date, potentialLoss: r.potentialLoss, reasons: r.reasons, calc: r.calc })),
  };
}

export function byEmployee(rows: ImpactRow[]) {
  const groups = new Map<number, ImpactRow[]>();
  for (const r of rows) groups.set(r.employeeId, [...(groups.get(r.employeeId) ?? []), r]);
  return [...groups.values()].map((g) => {
    const t = totalsOf(g);
    const issues = g.filter((r) => r.reasons.length);
    return {
      employeeId: g[0]!.employeeId, employee: g[0]!.employee, receipts: t.receipts, answeredNo: t.answeredNo, incomplete: t.incomplete,
      potentialLoss: t.potentialLoss,
      // The same kind of problem keeps coming back: three or more flagged receipts.
      recurring: issues.length >= 3,
    };
  }).filter((e) => e.incomplete > 0).sort((a, b) => b.potentialLoss - a.potentialLoss || b.incomplete - a.incomplete);
}

/** Each listed employee, month by month (the last 12 months that have receipts, newest first). The month is the invoice date's month. */
export function byEmployeeMonth(rows: ImpactRow[], listed: { employeeId: number; employee: string }[]) {
  // Every month each person has receipts in, so their months always add up to their whole period (no month is left out).
  const months = [...new Set(rows.map((r) => r.date.slice(0, 7)))].sort().reverse();
  const groups = new Map<string, ImpactRow[]>();
  for (const r of rows) {
    const k = `${r.employeeId}|${r.date.slice(0, 7)}`;
    const g = groups.get(k);
    if (g) g.push(r); else groups.set(k, [r]);
  }
  return {
    months,
    employees: listed.map((e) => {
      const cells: Record<string, { receipts: number; answeredNo: number; incomplete: number; potentialLoss: number }> = {};
      for (const m of months) {
        const g = groups.get(`${e.employeeId}|${m}`);
        if (!g) continue;
        const t = totalsOf(g);
        cells[m] = { receipts: t.receipts, answeredNo: t.answeredNo, incomplete: t.incomplete, potentialLoss: t.potentialLoss };
      }
      return { employeeId: e.employeeId, employee: e.employee, cells };
    }),
  };
}

export function byMonth(rows: ImpactRow[]) {
  const m = new Map<string, ImpactRow[]>();
  for (const r of rows) m.set(r.date.slice(0, 7), [...(m.get(r.date.slice(0, 7)) ?? []), r]);
  return [...m.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).slice(-12).map(([month, g]) => ({ month, potentialLoss: sum(g, (r) => r.potentialLoss) }));
}
