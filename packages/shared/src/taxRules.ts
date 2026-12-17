import { z } from 'zod';
import { DEFAULT_SETTINGS, type AppSettings } from './settings';
import { isRealDay } from './text';

/**
 * The tax rules of the reimbursement form, by the date on the invoice. Product, Service and Rental each say whether tax is withheld (and
 * may name the rate); the rule also says what the tax is figured on and what is taken off the amount paid. An administrator adds a change
 * that starts tomorrow or later (Access → Form → Tax rules). A receipt follows the rule that was in force on its invoice date, so a change
 * never rewrites receipts made before it. Before any change, the rule is the one the form was built with (with the VAT rate and default
 * withholding rate from Settings).
 */
export const TX_TYPES = ['product', 'service', 'rental'] as const;
export type TxType = (typeof TX_TYPES)[number];
export const TX_TYPE_NAME: Record<TxType, string> = { product: 'Product', service: 'Service', rental: 'Rental' };

/** What the tax withheld is figured on. */
export const TAX_BASES = ['net', 'vatable', 'gross'] as const;
export type TaxBase = (typeof TAX_BASES)[number];
export const TAX_BASE_LABEL: Record<TaxBase, string> = {
  net: 'The amount without VAT (vatable plus VAT-exempt)', vatable: 'The vatable amount only', gross: 'The invoice total',
};

export interface TypeRule { withheld: boolean; rate: number | null }
export interface TaxRule {
  /** The first invoice date it applies to, "2027-01-01". */
  from: string;
  vatRate: number;
  /** Used for the potential loss estimate when no rate was typed. */
  defaultWhtRate: number;
  types: Record<TxType, TypeRule>;
  base: TaxBase;
  /** Whether the tax withheld, and the discount, are taken off the amount that is paid. */
  takeTax: boolean;
  takeDiscount: boolean;
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const percent = (label: string, max: number) => z.number({ error: `${label} must be a number.` }).min(0, `${label} cannot be below 0.`).max(max, `${label} cannot be above ${max}.`).transform(r2);
const typeRule = z.object({ withheld: z.boolean(), rate: percent('A rate', 100).nullable() });
export const taxRuleSchema = z.object({
  from: z.string().refine(isRealDay, 'Enter the date the change starts.'),
  vatRate: percent('The VAT rate', 30),
  defaultWhtRate: percent('The default withholding rate', 100),
  types: z.object({ product: typeRule, service: typeRule, rental: typeRule }),
  base: z.enum(TAX_BASES, { error: 'Choose what the tax is figured on.' }),
  takeTax: z.boolean(),
  takeDiscount: z.boolean(),
});

export const ORIGINAL_TYPES: Record<TxType, TypeRule> = {
  product: { withheld: false, rate: null }, service: { withheld: true, rate: null }, rental: { withheld: true, rate: null },
};

/** The rule from the start: how the form was built, with the VAT rate and the default withholding rate of Settings. */
export const originalRule = (rules: Pick<AppSettings, 'vatRate' | 'defaultWhtRate'> = DEFAULT_SETTINGS): TaxRule => ({
  from: '', vatRate: rules.vatRate, defaultWhtRate: rules.defaultWhtRate,
  types: { product: { ...ORIGINAL_TYPES.product }, service: { ...ORIGINAL_TYPES.service }, rental: { ...ORIGINAL_TYPES.rental } },
  base: 'net', takeTax: true, takeDiscount: true,
});

// The changes in force, oldest first. The server reads them from the database and every screen from the server.
let table: readonly TaxRule[] = [];
export const setTaxRules = (list: readonly TaxRule[]) => { table = [...list].sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0)); };
export const taxChanges = () => table;

type RuleSettings = Pick<AppSettings, 'vatRate' | 'defaultWhtRate'> & { emailTimeZone?: string };

/** Today where the system is (the time zone in Settings), not by the server clock: in Manila the UTC day is still yesterday until 8 AM. */
function today(zone: string): string {
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date()).map((x) => [x.type, x.value]));
    return `${p.year}-${p.month}-${p.day}`;
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

/** The rule for an invoice dated `date`. With no date it is the rule in force today. */
export function taxRuleFor(date?: string | null, rules: RuleSettings = DEFAULT_SETTINGS): TaxRule {
  const on = date && /^\d{4}-\d{2}-\d{2}/.test(date) ? date.slice(0, 10) : today(rules.emailTimeZone ?? DEFAULT_SETTINGS.emailTimeZone);
  let found: TaxRule | undefined;
  for (const r of table) if (r.from <= on) found = r;
  return found ?? originalRule(rules);
}

/** Whether the rule in force on that date asks for tax to be withheld on this type. null when the type is not one of the three. */
export function withholdingOn(type: string | null | undefined, date?: string | null, rules?: RuleSettings): boolean | null {
  return (TX_TYPES as readonly string[]).includes(type ?? '') ? taxRuleFor(date, rules).types[type as TxType].withheld : null;
}

/**
 * What the withholding rate box holds after the type or the invoice date changes. A rate the rule fixes is filled in, one that was filled in
 * for the old type or date follows the new one (or is emptied), and a rate the person typed is left alone.
 */
export function ratePrefill(typed: string, from: { type?: string | null; date?: string | null }, to: { type?: string | null; date?: string | null }, rules?: RuleSettings): string {
  const fixedFor = (x: { type?: string | null; date?: string | null }) => ((TX_TYPES as readonly string[]).includes(x.type ?? '') ? taxRuleFor(x.date, rules).types[x.type as TxType].rate : null);
  const before = fixedFor(from), after = fixedFor(to);
  const filled = before !== null && typed !== '' && Number(typed) === before;
  if (typed !== '' && !filled) return typed;
  return after !== null ? String(after) : filled ? '' : typed;
}

const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
export const RULE_MAX = 30;

/** A change to add: starts tomorrow or later, and after any change already planned. `today` is the day where the system is. */
export function checkNewRule(list: readonly TaxRule[], sent: unknown, today: string): { rule: TaxRule; error?: never } | { error: string; rule?: never } {
  const parsed = taxRuleSchema.safeParse(sent);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Check the tax change.' };
  const rule = parsed.data;
  if (rule.from < addDays(today, 1)) return { error: 'A change can start tomorrow or later, never today, so receipts already made are not changed.' };
  const last = list.at(-1);
  if (last && rule.from <= last.from) return { error: `A change already starts on ${last.from}. Cancel it first, or choose a later date.` };
  if (list.length >= RULE_MAX) return { error: `Keep the list to ${RULE_MAX} changes.` };
  return { rule };
}

/** Only a change that has not started yet can be cancelled. */
export function checkCancel(list: readonly TaxRule[], from: string, today: string): string | null {
  const rule = list.find((r) => r.from === from);
  if (!rule) return 'That change was not found.';
  return rule.from <= today ? 'That change has started, so it cannot be cancelled. Add a new change instead.' : null;
}

/**
 * A worked example for the screen where a change is made: what an invoice of this size would cost in tax and what would be paid, for each type,
 * under the rule. The sample is a vatable invoice of 1,120 (1,000 and 12% VAT).
 */
export function ruleExample(rule: TaxRule, sample = { gross: 1120, vatable: 1000, exempt: 0, discount: 0 }) {
  const base = rule.base === 'gross' ? sample.gross : rule.base === 'vatable' ? sample.vatable : sample.vatable + sample.exempt;
  return Object.fromEntries(TX_TYPES.map((t) => {
    const rate = rule.types[t].rate ?? rule.defaultWhtRate;
    const tax = rule.types[t].withheld ? r2(base * rate / 100) : 0;
    return [t, { withheld: rule.types[t].withheld, rate, tax, pay: r2(sample.gross - (rule.takeTax ? tax : 0) - (rule.takeDiscount ? sample.discount : 0)) }];
  })) as Record<TxType, { withheld: boolean; rate: number; tax: number; pay: number }>;
}

/** What differs between two rules, in words. */
export function ruleChanges(before: TaxRule, after: TaxRule): string[] {
  const out: string[] = [];
  if (before.vatRate !== after.vatRate) out.push(`VAT rate ${before.vatRate}% to ${after.vatRate}%`);
  if (before.defaultWhtRate !== after.defaultWhtRate) out.push(`default withholding rate ${before.defaultWhtRate}% to ${after.defaultWhtRate}%`);
  for (const t of TX_TYPES) {
    const a = before.types[t], b = after.types[t];
    if (a.withheld !== b.withheld) out.push(`${TX_TYPE_NAME[t]}: tax withheld ${a.withheld ? 'Yes' : 'No'} to ${b.withheld ? 'Yes' : 'No'}`);
    if (a.rate !== b.rate) out.push(`${TX_TYPE_NAME[t]}: rate ${a.rate === null ? 'typed by the Med Ref' : `${a.rate}%`} to ${b.rate === null ? 'typed by the Med Ref' : `${b.rate}%`}`);
  }
  if (before.base !== after.base) out.push(`tax figured on ${TAX_BASE_LABEL[after.base].toLowerCase()}`);
  if (before.takeTax !== after.takeTax) out.push(after.takeTax ? 'tax withheld is taken off the amount paid' : 'tax withheld is not taken off the amount paid');
  if (before.takeDiscount !== after.takeDiscount) out.push(after.takeDiscount ? 'the discount is taken off the amount paid' : 'the discount is not taken off the amount paid');
  return out;
}
