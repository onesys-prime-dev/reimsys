import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, amountToPay, deductionsOf, deductionsText, netAmount, receiptProblems, vatChecks } from '../src';

describe('net amount', () => {
  it('is the gross amount less the tax withheld and the discount', () => {
    expect(netAmount({ amount: 112, withheld: true, whtAmount: 2, discountAmount: 0 })).toBe(110);
    expect(netAmount({ amount: 1120, withheld: true, whtAmount: 20, discountAmount: 50.55 })).toBe(1049.45);
    expect(netAmount({ amount: 112, withheld: false, whtAmount: 2, discountAmount: 12 })).toBe(100); // "No": an amount left in the box does not count
    expect(netAmount({ amount: 350 })).toBe(350);
  });
  it('is not known while Tax withheld is Yes and the amount is not in yet', () => {
    expect(netAmount({ amount: 112, withheld: true })).toBeNull();
  });
  it('a discount that leaves nothing to pay is refused', () => {
    const f = { birInvoice: 'yes', invoiceUnderCompany: 'no', transactionType: 'product', invoiceNo: 'A', vendorAddress: 'Cebu', vendorTin: '123-456-789-00000', vatType: 'vatable', vatableAmount: '100', vatAmount: '12', vatExemptAmount: '0', discountAmount: '112.01', withheld: 'no', reasonForSpending: 'Water', classification: 'fuel', chargeLocationId: '1', receiptDate: '2026-10-12', payee: 'Corner', amount: '112' };
    expect(Object.keys(receiptProblems(f))).toEqual(['discountAmount']);
    expect(Object.keys(receiptProblems({ ...f, discountAmount: '112' }))).toEqual(['discountAmount']);
    expect(receiptProblems({ ...f, discountAmount: '111.99' })).toEqual({});
    // With no gross amount yet, only the amount is asked for.
    expect(Object.keys(receiptProblems({ ...f, amount: '0', vatableAmount: '0', vatAmount: '0', discountAmount: '0' }))).toEqual(['amount']);
  });
  it('is what gets paid, and a withholding amount never entered takes nothing off', () => {
    expect(amountToPay({ amount: 112, withheld: true, whtAmount: 2 })).toBe(110);
    expect(amountToPay({ amount: 112, withheld: true, whtAmount: null })).toBe(112);
    expect(amountToPay({ amount: 112, withheld: null, discountAmount: null })).toBe(112);
    expect(amountToPay({ amount: 100.1, discountAmount: 0.2 })).toBe(99.9);
    expect(deductionsText(deductionsOf({ amount: 112, withheld: true, whtAmount: 2, discountAmount: 5 }), String)).toBe('tax withheld 2 and discount 5');
    expect(deductionsText(deductionsOf({ amount: 112, withheld: false, whtAmount: 2, discountAmount: 0 }), String)).toBe('');
  });
});

describe('the VAT figures from the screenshot', () => {
  const seen = (vatAmount: number) => vatChecks({ birInvoice: true, amount: 112, vatType: 'vatable', vatableAmount: 100, vatAmount, withheld: true, whtRate: 2, whtAmount: 2 });
  it('12.00 passes without a note', () => {
    expect(seen(12)).toEqual([]);
  });
  it('11.98 is stopped', () => {
    expect(DEFAULT_SETTINGS.tolerance).toBe(0.01);
    expect(seen(11.98).some((c) => c.level === 'error')).toBe(true);
  });
  it('11.99 passes with a note to check the invoice', () => {
    expect(seen(11.99)).toEqual([expect.objectContaining({ field: 'vatAmount', level: 'warn' })]);
  });
});
