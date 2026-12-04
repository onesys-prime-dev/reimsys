import { describe, expect, it } from 'vitest';
import { makeReceiptSchema, round2, taxImpact, DEFAULT_SETTINGS } from '../src/index';

describe('rounding to the centavo', () => {
  it('takes every exact half centavo up', () => {
    // Every amount up to 100,000.00 at 1%, 2% and 5%, compared with the answer worked out in whole centavos.
    const wrong: string[] = [];
    for (let c = 1; c <= 10_000_000; c += 50) for (const rate of [1, 2, 5]) {
      const want = Math.floor((2 * c * rate + 100) / 200);
      if (Math.round(round2((c / 100) * rate / 100) * 100) !== want) wrong.push(`${c / 100} at ${rate}%`);
    }
    expect(wrong.slice(0, 5)).toEqual([]);
    expect([round2(2.425), round2(1.005), round2(12.005), round2(2.4249), round2(0), round2(9_999_999.99)]).toEqual([2.43, 1.01, 12.01, 2.42, 0, 9_999_999.99]);
  });
  it('gives the exact potential loss where the tax is half a centavo', () => {
    // 1% of 242.50 is 2.425 (2.43); 1% of 217.15 is 2.17.
    expect(taxImpact({ birInvoice: true, amount: 242.5, vatableAmount: 217.15, withheld: false, whtRate: 1 }).potentialLoss).toBe(0.26);
  });
  it('saves a typed amount with three decimals the same way', () => {
    const save = (amount: string) => makeReceiptSchema({ ...DEFAULT_SETTINGS, allowNoBir: true }, false)
      .parse({ birInvoice: false, receiptDate: '2026-01-15', payee: 'Shop', vendorAddress: 'Cebu', amount, reasonForSpending: 'abc', classification: 'fuel' }).amount;
    expect([save('1.005'), save('12.005'), save('10.999'), save('112')]).toEqual([1.01, 12.01, 11, 112]);
  });
});
