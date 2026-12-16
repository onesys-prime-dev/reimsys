import type { AppSettings } from './settings';
import { DEFAULT_SETTINGS } from './settings';
import { taxRuleFor, withholdingOn } from './taxRules';

/** Money is always rounded to the centavo the same way, so the form, the server and the dashboard agree. */
// A half centavo goes up. The computer holds 2.425 as a hair less (242.49999999999997 centavos), so that hair is rounded off first.
export const round2 = (n: number) => Math.round(Number((n * 100).toFixed(6))) / 100;

/* ---------- vendor TIN: 000-000-000-00000 ---------- */
export const TIN_DIGITS = 14;
export const TIN_FORMAT = '000-000-000-00000';
const TIN_GROUPS = [3, 3, 3, 5];

/** Digits only, at most 14, with the hyphens put in: "123456789" becomes "123-456-789". Safe to run on every keystroke and on pasted text. */
export function formatTin(input: string): string {
  const digits = input.replace(/\D/g, '').slice(0, TIN_DIGITS);
  const parts: string[] = [];
  let at = 0;
  for (const g of TIN_GROUPS) {
    if (at >= digits.length) break;
    parts.push(digits.slice(at, at + g));
    at += g;
  }
  return parts.join('-');
}

/**
 * Formats what was typed and says where the caret goes. The caret stays after the same number of digits it was after before,
 * so typing in the middle, deleting a digit or pasting does not throw it to the end.
 */
export function formatTinAt(input: string, caret: number): { value: string; caret: number } {
  const before = input.slice(0, Math.max(0, caret)).replace(/\D/g, '').length;
  const value = formatTin(input);
  const digits = Math.min(before, TIN_DIGITS);
  if (digits === 0) return { value, caret: 0 };
  let seen = 0;
  for (let i = 0; i < value.length; i++) {
    if (/\d/.test(value[i]!)) seen++;
    if (seen === digits) return { value, caret: i + 1 };
  }
  return { value, caret: value.length };
}

export const isCompleteTin = (s: string | null | undefined) => /^\d{3}-\d{3}-\d{3}-\d{5}$/.test((s ?? '').trim());

/* ---------- what the "Tax withheld?" answer costs ---------- */
export interface ImpactInput {
  birInvoice?: boolean | null; amount: number; vatableAmount?: number | null; vatAmount?: number | null; vatExemptAmount?: number | null;
  withheld?: boolean | null; whtRate?: number | null;
  /** Where the rule says No (a product, unless the rules were changed), No costs nothing: no potential loss is shown for it. */
  transactionType?: string | null;
  /** The invoice date: the rule in force on it is the one used. */
  receiptDate?: string | null;
}

export interface TaxImpact {
  /** False when the receipt has no BIR invoice, the question is switched off, or the figures needed are missing. Nothing is invented then. */
  computable: boolean;
  rate: number;
  rateSource: 'entered' | 'default';
  net: number;
  gross: number;
  /** Tax withheld if the answer is Yes: the rate on the net (vatable) amount. */
  ifYes: number;
  /** Tax withheld if the answer is No: the rate on the gross amount. */
  ifNo: number;
  /** The difference between the two: the rate on the VAT. Money that could be lost by answering No. Answering Yes loses nothing, so nothing is "saved". */
  difference: number;
  /** What answering No may cost. Zero unless the answer is No. */
  potentialLoss: number;
}

const none = (rate: number, source: 'entered' | 'default', gross: number): TaxImpact =>
  ({ computable: false, rate, rateSource: source, net: 0, gross, ifYes: 0, ifNo: 0, difference: 0, potentialLoss: 0 });

/**
 * Yes: the withholding tax is worked out on the net amount (the vatable and VAT-exempt amounts, without VAT). No: on the gross amount.
 * The difference is the rate times the VAT. Every figure here is a potential one, not a verified one.
 * The rate is the one typed on the form when there is one, otherwise the default of the rule in force on the invoice date. What the tax is figured on follows that rule too.
 */
export function taxImpact(f: ImpactInput, rules: AppSettings = DEFAULT_SETTINGS): TaxImpact {
  const rule = taxRuleFor(f.receiptDate, rules);
  const entered = f.whtRate !== null && f.whtRate !== undefined && Number(f.whtRate) > 0;
  const rate = entered ? Number(f.whtRate) : rule.defaultWhtRate;
  const source = entered ? 'entered' : 'default';
  const gross = f.amount;
  if (f.birInvoice !== true || !rules.askWithholding || f.vatableAmount === null || f.vatableAmount === undefined) return none(rate, source, gross);
  // The net amount is what is left of the gross once the VAT is taken out: the vatable sales and any VAT-exempt sales.
  const net = round2(rule.base === 'gross' ? gross : rule.base === 'vatable' ? Number(f.vatableAmount) : Number(f.vatableAmount) + Number(f.vatExemptAmount ?? 0));
  const ifYes = round2(net * rate / 100);
  const ifNo = round2(gross * rate / 100);
  const difference = Math.max(0, round2(ifNo - ifYes));
  return {
    computable: true, rate, rateSource: source, net, gross, ifYes, ifNo, difference,
    potentialLoss: f.withheld === false && withholdingOn(f.transactionType, f.receiptDate, rules) !== false ? difference : 0,
  };
}

/* ---------- the net amount: what is reimbursed ---------- */
export interface NetInput { amount: number; discountAmount?: number | null; withheld?: boolean | null; whtAmount?: number | null; /** The invoice date: the rule in force on it says what is taken off. */ receiptDate?: string | null }

/** What is taken off the invoice gross amount. Withholding counts only when "Tax withheld?" is Yes, and only while the rule takes it off. */
export const deductionsOf = (f: NetInput) => {
  const rule = taxRuleFor(f.receiptDate);
  return { tax: rule.takeTax && f.withheld === true ? Number(f.whtAmount ?? 0) : 0, discount: rule.takeDiscount ? Number(f.discountAmount ?? 0) : 0 };
};

/**
 * What is left of the invoice gross amount after the tax withheld and the discount. Worked out when needed, never stored.
 * Null while "Tax withheld?" is Yes and the withholding amount is not in yet. (Not the `net` of taxImpact, which is the amount without VAT.)
 */
export function netAmount(f: NetInput): number | null {
  if (f.withheld === true && taxRuleFor(f.receiptDate).takeTax && (f.whtAmount === null || f.whtAmount === undefined)) return null;
  const off = deductionsOf(f);
  return round2(f.amount - off.tax - off.discount);
}

/** What Accounting pays for a saved receipt: the net amount. A withholding amount that was never entered takes nothing off. */
export const amountToPay = (f: NetInput) => netAmount({ ...f, whtAmount: f.whtAmount ?? 0 })!;

/** "tax withheld ₱2.00 and discount ₱5.00", or empty when nothing is taken off. */
export const deductionsText = (off: { tax: number; discount: number }, money: (n: number) => string) =>
  [off.tax > 0 ? `tax withheld ${money(off.tax)}` : '', off.discount > 0 ? `discount ${money(off.discount)}` : ''].filter(Boolean).join(' and ');

/* ---------- incomplete receipts ---------- */
export interface CompletenessInput {
  birInvoice?: boolean | null; invoiceNo?: string | null; vendorAddress?: string | null; vendorTin?: string | null;
  vatType?: string | null; vatableAmount?: number | null; vatAmount?: number | null; withheld?: boolean | null; transactionType?: string | null; receiptDate?: string | null;
}

/** Why a receipt counts as incomplete. Answering No to "Tax withheld?" counts, and so does a missing invoice detail. Empty when it is complete. */
export function incompleteReasons(f: CompletenessInput, rules: AppSettings = DEFAULT_SETTINGS): string[] {
  if (f.birInvoice !== true) return [];
  const out: string[] = [];
  // Where the rule says No (a product, unless the rules were changed), No is the required answer, so it is not a problem there.
  if (rules.askWithholding && f.withheld === false && withholdingOn(f.transactionType, f.receiptDate, rules) !== false) out.push('Tax withheld answered No');
  if (!f.invoiceNo) out.push('Invoice no. missing');
  if (!f.vendorAddress) out.push('Vendor address missing');
  if (!f.vendorTin) out.push('Vendor TIN missing');
  else if (!isCompleteTin(f.vendorTin)) out.push('Vendor TIN incomplete');
  if (!f.vatType || f.vatableAmount === null || f.vatableAmount === undefined || f.vatAmount === null || f.vatAmount === undefined) out.push('VAT details missing');
  return out;
}

/* ---------- the VAT checks ---------- */
/**
 * error: stops the person going to the next step (red).
 * warn: shown in yellow; the person may carry on.
 * blockSubmit: shown in red; the person may carry on but the form cannot be submitted until it is fixed.
 */
export type CheckLevel = 'error' | 'warn' | 'blockSubmit';
export interface FormCheck { field: string; level: CheckLevel; message: string; total?: boolean }

export interface VatCheckInput {
  birInvoice?: boolean | null; amount: number; vatType?: string | null; /** The invoice date: the rule in force on it has the VAT rate. */ receiptDate?: string | null;
  vatableAmount?: number | null; vatAmount?: number | null; vatExemptAmount?: number | null; withheld?: boolean | null; whtRate?: number | null; whtAmount?: number | null;
}

/**
 * The VAT details checked against each other, each with a level that depends on the "Tax withheld?" answer.
 * Yes: any amount that does not match is red and blocks the step. No: an ordinary mismatch is yellow and the person may carry on.
 * A total that does not match (vatable amount plus VAT against the gross amount) is red and blocks submitting, whatever the answer.
 */
export function vatChecks(f: VatCheckInput, rules: AppSettings = DEFAULT_SETTINGS): FormCheck[] {
  const out: FormCheck[] = [];
  if (f.birInvoice !== true) return out;
  const rule = taxRuleFor(f.receiptDate, rules);
  const vatRate = rule.vatRate;
  const close = (a: number, b: number) => Math.abs(a - b) <= rules.tolerance + 1e-9;
  const n = (v: unknown) => (v === null || v === undefined || v === '' ? null : Number(v));
  const vatable = n(f.vatableAmount), vat = n(f.vatAmount), exempt = n(f.vatExemptAmount) ?? 0, rate = n(f.whtRate), wht = n(f.whtAmount);
  const strict = rules.askWithholding && f.withheld === true;
  const ordinary: CheckLevel = strict ? 'error' : 'warn';
  const totalLevel: CheckLevel = strict ? 'error' : 'blockSubmit';

  // The invoice gross (Total Sales, VAT inclusive) is the vatable sales, the VAT and the VAT-exempt sales. A discount is a deduction after it, so it is not part of this.
  // The note goes under the amount most likely to be wrong, so the person sees it where they have to fix it.
  let totalOn = '';
  if (vatable !== null && vat !== null && !close(vatable + vat + exempt, f.amount)) {
    const parts = exempt ? `vatable amount ${vatable.toFixed(2)} plus VAT ${vat.toFixed(2)} plus VAT-exempt ${exempt.toFixed(2)}` : `vatable amount ${vatable.toFixed(2)} plus VAT ${vat.toFixed(2)}`;
    const c = totalCulprit(vatable, vat, exempt, f.amount, vatRate / 100, f.vatType === 'non_vatable', close);
    totalOn = c.field;
    out.push({
      field: c.field, level: totalLevel, total: true,
      message: `The total does not match: ${parts} is ${(vatable + vat + exempt).toFixed(2)}, but the invoice gross amount is ${f.amount.toFixed(2)}. ${c.hint}${strict ? '' : ' Correct it before submitting.'}`,
    });
  }
  // When the total note already says what the VAT amount should be, a second note about the same box would only repeat it.
  if (f.vatType === 'vatable' && vatable !== null && vat !== null && totalOn !== 'vatAmount' && !close(vatable * (vatRate / 100), vat)) {
    out.push({ field: 'vatAmount', level: ordinary, message: `VAT is usually ${vatRate}% of the vatable amount (${(vatable * vatRate / 100).toFixed(2)}), but ${vat.toFixed(2)} was entered.` });
  }
  if (f.vatType === 'non_vatable' && vat !== null && vat !== 0) {
    out.push({ field: 'vatAmount', level: ordinary, message: 'The invoice is marked non-vatable, but a VAT amount was entered.' });
  }
  // One centavo out passes (printed invoices round), but is worth another look at the invoice, as with 11.99 typed for 12.00. Never a stop.
  if (vatable !== null && vat !== null && !out.some((c) => c.total || c.field === 'vatAmount')) {
    const centavoOut = (a: number, b: number) => Math.abs(Math.round(round2(a) * 100) - Math.round(round2(b) * 100)) === 1;
    const usual = round2(vatable * vatRate / 100);
    if (f.vatType === 'vatable' && centavoOut(usual, vat)) {
      out.push({ field: 'vatAmount', level: 'warn', message: `${vatRate}% of ${vatable.toFixed(2)} is ${usual.toFixed(2)}, but ${vat.toFixed(2)} was entered. Check the VAT printed on the invoice.` });
    } else if (centavoOut(vatable + vat + exempt, f.amount)) {
      out.push({ field: 'vatableAmount', level: 'warn', message: `The amounts add up to ${(vatable + vat + exempt).toFixed(2)}, but the gross amount is ${f.amount.toFixed(2)}. Check them against the invoice.` });
    }
  }
  if (f.withheld === true && rules.askWithholding && rate !== null && wht !== null) {
    const base = rule.base === 'gross' || vatable === null ? f.amount : rule.base === 'vatable' ? vatable : vatable + exempt;
    if (!close(base * rate / 100, wht)) {
      out.push({ field: 'whtAmount', level: 'error', message: `${rate}% of ${base.toFixed(2)} is ${(base * rate / 100).toFixed(2)}, but a withholding amount of ${wht.toFixed(2)} was entered.` });
    }
  }
  // Yes with nothing withheld takes nothing off and shows no loss, the same as No but without being counted: ask for a second look. Never a stop.
  if (f.withheld === true && rules.askWithholding && (rate === 0 || wht === 0)) {
    out.push({ field: 'whtAmount', level: 'warn', message: 'Tax withheld is Yes, but the withholding rate or amount is 0. Check the rate and amount you entered.' });
  } else if (f.withheld === true && rules.askWithholding && rate !== null && rate > 0 && Math.abs(rate - vatRate) < 1e-9) {
    // 12% is the VAT rate, not a withholding rate: the VAT was probably typed in the withholding boxes.
    out.push({ field: 'whtAmount', level: 'warn', message: `${rate}% is the VAT rate, not a withholding rate. Check that the withholding boxes do not hold the VAT.` });
  } else if (f.withheld === true && rules.askWithholding && wht !== null && wht > 0 && vat !== null && vat > 0 && close(wht, vat)) {
    out.push({ field: 'whtAmount', level: 'warn', message: 'The tax withheld is the same as the VAT amount. Check that the VAT was not typed as the withholding amount.' });
  }
  return out;
}

/**
 * Which amount is the likely mistake when vatable + VAT + VAT-exempt does not add up to the gross. Looks at what each amount should be if the other two are right.
 * With a VAT rate, the vatable amount should be (gross - exempt) / (1 + rate) and the VAT the rest.
 */
function totalCulprit(vatable: number, vat: number, exempt: number, gross: number, rate: number, nonVatable: boolean, close: (a: number, b: number) => boolean): { field: string; hint: string } {
  const n2 = (n: number) => n.toFixed(2);
  const rest = round2(gross - exempt);
  // The VAT-exempt sales are part of the gross, so they can never be more than it. Nothing sensible can be said about the other amounts until that is right.
  if (rest <= 0) return { field: 'vatExemptAmount', hint: `The VAT-exempt amount cannot be as much as the gross amount (${n2(gross)}). Check it, or the gross amount on the invoice details.` };
  if (nonVatable) {
    if (vat !== 0) return { field: 'vatAmount', hint: 'The invoice is non-vatable, so the VAT amount should be 0.' };
    return { field: 'vatableAmount', hint: `With no VAT, the vatable amount should be about ${n2(rest)}.` };
  }
  const vNet = rest / (1 + rate);
  if (!close(vatable * rate, vat)) {
    // The VAT is not the right share of the vatable amount: one of the two is wrong. The one further from what the gross implies is the mistake.
    const errV = vNet ? Math.abs(vatable - vNet) / vNet : 1;
    const expectedVat = rest - vNet;
    const errT = expectedVat ? Math.abs(vat - expectedVat) / expectedVat : 1;
    if (errT >= errV) return { field: 'vatAmount', hint: `With a vatable amount of ${n2(vNet)}, the VAT amount should be about ${n2(expectedVat)}.` };
    return { field: 'vatableAmount', hint: `With a VAT of ${n2(vat)}, the vatable amount should be about ${n2(rate ? vat / rate : 0)}.` };
  }
  // The vatable amount and the VAT agree with each other, so what is left over is VAT-exempt sales, or the gross amount is not right.
  const left = round2(gross - vatable - vat);
  if (left > 0) return { field: 'vatExemptAmount', hint: `${n2(left)} of the gross is not accounted for. If the invoice has VAT-exempt sales, enter ${n2(left)} here; if not, check the gross amount on the invoice details.` };
  return { field: 'vatableAmount', hint: 'The amounts add up to more than the gross. Check the vatable amount, or the gross amount on the invoice details.' };
}
