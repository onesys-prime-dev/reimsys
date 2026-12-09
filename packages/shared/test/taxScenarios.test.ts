import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, amountToPay, deductionsOf, netAmount, receiptProblems, round2, taxImpact, vatChecks } from '../src/index';

/**
 * Many invoices, made the way a vendor prints them, run through every tax and net amount rule.
 * Whatever the figures, the same answers must come out: the form, the server and the reports all use these functions.
 */
const rules = { ...DEFAULT_SETTINGS, defaultWhtRate: 2 };
const grosses = [0.01, 1, 9.99, 100, 112, 123.45, 999.99, 1120, 5000.5, 12345.67, 99999.99];
const rates = [1, 2, 5, 10, 15];
const discounts = [0, 0.01, 5, 50];
const exempts = [0, 10];

interface Invoice { amount: number; vatType: 'vatable' | 'non_vatable'; vatableAmount: number; vatAmount: number; vatExemptAmount: number }

/** An invoice as a vendor prints it: the VAT-exempt sales out of the gross, the rest split into vatable sales and 12% VAT. */
function invoice(gross: number, exempt: number, vatable: boolean): Invoice | null {
  const rest = round2(gross - exempt);
  if (rest <= 0) return null;
  if (!vatable) return { amount: gross, vatType: 'non_vatable', vatableAmount: rest, vatAmount: 0, vatExemptAmount: exempt };
  const v = round2(rest / 1.12);
  return { amount: gross, vatType: 'vatable', vatableAmount: v, vatAmount: round2(rest - v), vatExemptAmount: exempt };
}

const cases: { inv: Invoice; discount: number; rate: number }[] = [];
for (const g of grosses) for (const e of exempts) for (const vatable of [true, false]) for (const d of discounts) for (const r of rates) {
  const inv = invoice(g, e, vatable);
  if (inv) cases.push({ inv, discount: d, rate: r });
}

describe('net amount and tax withheld, in every scenario', () => {
  it('has a good number of scenarios', () => { expect(cases.length).toBeGreaterThan(700); });

  it('Yes: the net amount is the gross less the tax withheld and the discount, to the centavo, and the same everywhere', () => {
    for (const { inv, discount, rate } of cases) {
      const wht = round2((inv.vatableAmount + inv.vatExemptAmount) * rate / 100);
      const f = { amount: inv.amount, discountAmount: discount, withheld: true, whtAmount: wht };
      const expected = round2(inv.amount - wht - discount);
      expect(netAmount(f)).toBe(expected);
      expect(amountToPay(f)).toBe(expected);
      expect(deductionsOf(f)).toEqual({ tax: wht, discount });
      expect(Number.isFinite(expected)).toBe(true);
      expect(Math.round(expected * 100) / 100).toBe(expected);
    }
  });

  it('No: the tax withheld is never taken off, whatever was left in the boxes', () => {
    for (const { inv, discount } of cases) {
      const f = { amount: inv.amount, discountAmount: discount, withheld: false, whtAmount: 77 };
      expect(netAmount(f)).toBe(round2(inv.amount - discount));
      expect(amountToPay(f)).toBe(round2(inv.amount - discount));
      expect(deductionsOf(f).tax).toBe(0);
    }
  });

  it('not answered yet: nothing is taken off for tax, and with Yes and no amount typed there is no net amount to show', () => {
    expect(netAmount({ amount: 100, withheld: null, whtAmount: 5 })).toBe(100);
    expect(netAmount({ amount: 100, withheld: true, whtAmount: null })).toBeNull();
    expect(amountToPay({ amount: 100, withheld: true, whtAmount: null })).toBe(100);
  });

  it('an invoice printed correctly is never blocked, with Yes or No', () => {
    for (const { inv, discount, rate } of cases) {
      const wht = round2((inv.vatableAmount + inv.vatExemptAmount) * rate / 100);
      const yes = vatChecks({ birInvoice: true, ...inv, discountAmount: discount, withheld: true, whtRate: rate, whtAmount: wht } as never, rules);
      expect(yes.filter((c) => c.level !== 'warn'), JSON.stringify({ inv, rate, wht })).toEqual([]);
      const no = vatChecks({ birInvoice: true, ...inv, withheld: false } as never, rules);
      expect(no.filter((c) => c.level !== 'warn'), JSON.stringify(inv)).toEqual([]);
    }
  });

  it('a withholding amount that is not the rate on the net amount is stopped with Yes', () => {
    for (const { inv, rate } of cases.slice(0, 400)) {
      const right = round2((inv.vatableAmount + inv.vatExemptAmount) * rate / 100);
      const bad = vatChecks({ birInvoice: true, ...inv, withheld: true, whtRate: rate, whtAmount: round2(right + 0.5) } as never, rules);
      expect(bad.some((c) => c.field === 'whtAmount' && c.level === 'error')).toBe(true);
      // typed with the VAT-inclusive gross as the base instead: stopped too, unless there is no VAT to tell them apart
      const onGross = round2(inv.amount * rate / 100);
      if (Math.abs(onGross - right) > 0.011) {
        expect(vatChecks({ birInvoice: true, ...inv, withheld: true, whtRate: rate, whtAmount: onGross } as never, rules).some((c) => c.field === 'whtAmount')).toBe(true);
      }
    }
  });

  it('the potential loss is only for No, only with VAT, and is the rate on the VAT', () => {
    for (const { inv, rate } of cases) {
      const base = { birInvoice: true, ...inv, whtRate: rate };
      const no = taxImpact({ ...base, withheld: false }, rules);
      const yes = taxImpact({ ...base, withheld: true }, rules);
      expect(yes).not.toHaveProperty('potentialSavings');
      expect(yes.potentialLoss).toBe(0);
      expect(no.potentialLoss).toBeGreaterThanOrEqual(0);
      expect(no.potentialLoss).toBe(no.difference);
      if (inv.vatAmount === 0) expect(no.potentialLoss).toBe(0);
      // the rate on the VAT, within a centavo of rounding
      expect(Math.abs(no.potentialLoss - round2(inv.vatAmount * (no.rate) / 100))).toBeLessThanOrEqual(0.011);
    }
  });

  it('the rate that was not typed under No falls back to the usual rate, never to a stale one', () => {
    const inv = invoice(1120, 0, true)!;
    expect(taxImpact({ birInvoice: true, ...inv, withheld: false, whtRate: null }, rules).rate).toBe(2);
    expect(taxImpact({ birInvoice: true, ...inv, withheld: false, whtRate: null }, { ...rules, defaultWhtRate: 5 }).rate).toBe(5);
  });

  it('nothing left to pay is refused, and anything left is accepted', () => {
    const base = { birInvoice: true, amount: 100, reasonForSpending: 'meeting', classification: 'other', classificationOther: 'x', transactionType: 'service', invoiceUnderCompany: false, vendorAddress: 'Cebu', vendorTin: '123-456-789-00000', invoiceNo: '1', vatType: 'non_vatable', vatableAmount: 100, vatAmount: 0, vatExemptAmount: 0, chargeLocationId: 1, withheld: true, whtRate: 100, whtAmount: 100 };
    const left = (d: object) => receiptProblems({ ...base, ...d } as never, rules);
    expect(JSON.stringify(left({ whtAmount: 100, discountAmount: 0 }))).toContain('less than the gross');
    expect(JSON.stringify(left({ whtAmount: 50, discountAmount: 50 }))).toContain('less than the gross');
    expect(JSON.stringify(left({ whtRate: 1, whtAmount: 1, discountAmount: 98.99 }))).not.toContain('less than the gross');
  });
});

describe('the second look at the withholding boxes (yellow, never a stop)', () => {
  const inv = { birInvoice: true, amount: 100, vatType: 'vatable', vatableAmount: 89.29, vatAmount: 10.71, vatExemptAmount: 0, withheld: true };
  const on = (f: object) => vatChecks({ ...inv, ...f } as never, rules).filter((c) => c.field === 'whtAmount');
  it('Yes with nothing withheld asks to check the rate and amount', () => {
    const w = on({ whtRate: 0, whtAmount: 0 });
    expect(w).toHaveLength(1);
    expect(w[0]).toMatchObject({ level: 'warn' });
    expect(w[0]!.message).toMatch(/Check the rate and amount/);
  });
  it('a 12% rate, the VAT rate, is questioned, also when the amount fits the rate', () => {
    const w = on({ whtRate: 12, whtAmount: 10.71 });
    expect(w).toHaveLength(1);
    expect(w[0]).toMatchObject({ level: 'warn' });
    expect(w[0]!.message).toMatch(/VAT rate/);
  });
  it('a tax withheld equal to the VAT amount is questioned', () => {
    // 10.71 is 10% of 107.10; make the amounts agree so only this note is left
    const f = { amount: 120, vatableAmount: 107.1, vatAmount: 10.71, vatExemptAmount: 2.19, whtRate: 10, whtAmount: 10.93 };
    expect(on({ ...f, whtAmount: 10.93 })).toEqual([]);
    const same = vatChecks({ birInvoice: true, amount: 100, vatType: 'vatable', vatableAmount: 89.29, vatAmount: 10.71, vatExemptAmount: 0, withheld: true, whtRate: 11.995, whtAmount: 10.71 } as never, rules);
    expect(same.some((c) => c.field === 'whtAmount' && c.level === 'warn' && /same as the VAT/.test(c.message))).toBe(true);
  });
  it('a usual rate on a usual amount raises nothing, and No raises nothing', () => {
    expect(on({ whtRate: 2, whtAmount: 1.79 })).toEqual([]);
    expect(on({ withheld: false })).toEqual([]);
  });
});
