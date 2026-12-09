import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, TRANSACTION_LABEL, TRANSACTION_TYPES, incompleteReasons, labelMatches, taxImpact, makeReceiptSchema, receiptProblems, withholdingForType, withholdingMismatch } from '../src';

/** A complete answer on the BIR path. Tax withheld is added by each test, as the type decides it. */
const base = {
  birInvoice: 'yes', invoiceUnderCompany: 'no', invoiceNo: 'A', vendorAddress: 'Cebu', vendorTin: '123-456-789-00000', vatType: 'vatable', vatableAmount: '1000', vatAmount: '120', vatExemptAmount: '0', discountAmount: '0',
  reasonForSpending: 'Water', classification: 'fuel', chargeLocationId: '1', receiptDate: '2026-10-12', payee: 'Corner', amount: '1120',
};
const withWht = { whtRate: '2', whtAmount: '20' };

describe('tax withheld follows the business transaction', () => {
  it('knows the three types and what each one needs', () => {
    expect([...TRANSACTION_TYPES]).toEqual(['product', 'service', 'rental']);
    expect(TRANSACTION_LABEL.rental).toBe('Rental');
    expect(withholdingForType('product')).toBe(false);
    expect(withholdingForType('service')).toBe(true);
    expect(withholdingForType('rental')).toBe(true);
    expect(withholdingForType('')).toBeNull();
    expect(withholdingForType(null)).toBeNull();
    expect(withholdingForType('something old')).toBeNull();
  });

  it('says what is wrong only when the two answers disagree', () => {
    expect(withholdingMismatch('product', false)).toBe('');
    expect(withholdingMismatch('service', true)).toBe('');
    expect(withholdingMismatch('rental', true)).toBe('');
    expect(withholdingMismatch('product', true)).toBe('Tax withheld must be No because the business transaction is product. If that is not right, go back and change the business transaction.');
    expect(withholdingMismatch('service', false)).toMatch(/must be Yes because the business transaction is service/);
    expect(withholdingMismatch('rental', false)).toMatch(/must be Yes because the business transaction is rental/);
    // Nothing to compare yet: no message (the "choose Yes or No" rule covers an empty answer).
    expect(withholdingMismatch('product', null)).toBe('');
    expect(withholdingMismatch('service', undefined)).toBe('');
    expect(withholdingMismatch('', true)).toBe('');
    expect(withholdingMismatch(null, false)).toBe('');
  });

  it('accepts the right answer for each type', () => {
    expect(receiptProblems({ ...base, transactionType: 'product', withheld: 'no' })).toEqual({});
    expect(receiptProblems({ ...base, transactionType: 'service', withheld: 'yes', ...withWht })).toEqual({});
    expect(receiptProblems({ ...base, transactionType: 'rental', withheld: 'yes', ...withWht })).toEqual({});
  });

  it('refuses the wrong answer, on the withheld field', () => {
    expect(Object.keys(receiptProblems({ ...base, transactionType: 'product', withheld: 'yes', ...withWht }))).toEqual(['withheld']);
    expect(Object.keys(receiptProblems({ ...base, transactionType: 'service', withheld: 'no' }))).toEqual(['withheld']);
    expect(Object.keys(receiptProblems({ ...base, transactionType: 'rental', withheld: 'no' }))).toEqual(['withheld']);
    for (const [type, withheld] of [['product', 'yes'], ['service', 'no'], ['rental', 'no']] as const) {
      const r = makeReceiptSchema(DEFAULT_SETTINGS, false).safeParse({ ...base, transactionType: type, withheld, ...withWht });
      expect(r.success).toBe(false);
      expect(!r.success && r.error.issues.map((i) => String(i.path[0]))).toEqual(['withheld']);
    }
  });

  it('still asks for a Yes or No, and for a type', () => {
    expect(receiptProblems({ ...base, transactionType: 'service' }).withheld).toBe('Choose Yes or No.');
    expect(receiptProblems({ ...base, transactionType: '', withheld: 'yes', ...withWht }).transactionType).toBe('Choose Product, Service or Rental.');
    expect(receiptProblems({ ...base, transactionType: 'lease', withheld: 'yes', ...withWht }).transactionType).toBe('Choose Product, Service or Rental.');
  });

  it('does not apply when the withholding question is turned off, or there is no BIR invoice', () => {
    const off = { ...DEFAULT_SETTINGS, askWithholding: false };
    expect(receiptProblems({ ...base, transactionType: 'service', withheld: 'no' }, off)).toEqual({});
    expect(receiptProblems({ ...base, transactionType: 'service', withheld: undefined }, off)).toEqual({});
    const noBir = { birInvoice: 'no', vendorAddress: 'Cebu', reasonForSpending: 'Water', classification: 'fuel', chargeLocationId: '1', receiptDate: '2026-10-12', payee: 'Corner', amount: '350' };
    expect(receiptProblems(noBir)).toEqual({});
  });

  it('finds Rental when searching', () => {
    expect(labelMatches('rent').types).toEqual(['rental']);
    expect(labelMatches('ser').types).toEqual(['service']);
    expect(labelMatches('pro').types).toEqual(['product']);
  });
});

describe('a product answered No is not a loss', () => {
  const f = { birInvoice: true, amount: 1120, vatableAmount: 1000, vatAmount: 120, vatExemptAmount: 0, withheld: false };
  const done = { birInvoice: true, invoiceNo: 'A', vendorAddress: 'Cebu', vendorTin: '123-456-789-00000', vatType: 'vatable', vatableAmount: 1000, vatAmount: 120, withheld: false };
  it('shows no potential loss for a product, and still does for anything else', () => {
    expect(taxImpact({ ...f, transactionType: 'product' }).potentialLoss).toBe(0);
    expect(taxImpact({ ...f, transactionType: 'product' }).computable).toBe(true);
    expect(taxImpact({ ...f, transactionType: 'service' }).potentialLoss).toBeGreaterThan(0);
    expect(taxImpact({ ...f, transactionType: 'rental' }).potentialLoss).toBeGreaterThan(0);
    expect(taxImpact({ ...f, transactionType: null }).potentialLoss).toBeGreaterThan(0); // an old receipt with no type
    expect(taxImpact(f).potentialLoss).toBeGreaterThan(0);
  });
  it('does not call No on a product incomplete', () => {
    expect(incompleteReasons({ ...done, transactionType: 'product' })).toEqual([]);
    expect(incompleteReasons({ ...done, transactionType: 'service' })).toEqual(['Tax withheld answered No']);
    expect(incompleteReasons({ ...done, transactionType: null })).toEqual(['Tax withheld answered No']);
    // A product with a real invoice problem is still flagged for that.
    expect(incompleteReasons({ ...done, invoiceNo: '', transactionType: 'product' })).toEqual(['Invoice no. missing']);
  });
});
