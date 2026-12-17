import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, amountToPay, checkCancel, checkNewRule, deductionsOf, incompleteReasons, makeReceiptSchema, netAmount, originalRule, ratePrefill, receiptProblems, receiptWarnings, ruleChanges, setTaxRules, taxImpact, taxRuleFor, vatChecks, withholdingForType, withholdingMismatch, type TaxRule } from '../src';

const rule = (from: string, change: (r: TaxRule) => void): TaxRule => { const r = { ...originalRule(), from, types: { product: { ...originalRule().types.product }, service: { ...originalRule().types.service }, rental: { ...originalRule().types.rental } } }; change(r); return r; };
afterEach(() => { setTaxRules([]); vi.useRealTimers(); });

describe('the tax rule as the form was built', () => {
  it('product: No, service and rental: Yes, with the amount paid worked out as before', () => {
    expect(withholdingForType('product')).toBe(false);
    expect(withholdingForType('service')).toBe(true);
    expect(withholdingForType('rental')).toBe(true);
    expect(withholdingForType('')).toBeNull();
    expect(netAmount({ amount: 1120, discountAmount: 5, withheld: true, whtAmount: 20 })).toBe(1095);
    expect(amountToPay({ amount: 1120, withheld: true })).toBe(1120);
    expect(deductionsOf({ amount: 1120, discountAmount: 5, withheld: false, whtAmount: 20 })).toEqual({ tax: 0, discount: 5 });
  });
  it('takes the VAT rate and default withholding rate from Settings', () => {
    expect(taxRuleFor('2026-12-14', { vatRate: 10, defaultWhtRate: 5 })).toMatchObject({ vatRate: 10, defaultWhtRate: 5, base: 'net', takeTax: true, takeDiscount: true });
  });
});

describe('a change by date', () => {
  it('applies from its start date by the invoice date, and never to earlier receipts', () => {
    setTaxRules([rule('2027-01-01', (r) => { r.types.rental.withheld = false; r.types.product.withheld = true; })]);
    expect(withholdingForType('rental', '2026-12-31')).toBe(true);
    expect(withholdingForType('rental', '2027-01-01')).toBe(false);
    expect(withholdingForType('product', '2026-12-31')).toBe(false);
    expect(withholdingForType('product', '2027-02-01')).toBe(true);
    expect(withholdingMismatch('rental', true, '2027-01-05')).toContain('must be No');
    expect(withholdingMismatch('rental', true, '2026-12-30')).toBe('');
  });
  it('the latest change in force is the one used, however many there are', () => {
    setTaxRules([rule('2027-01-01', (r) => { r.vatRate = 11; }), rule('2027-06-01', (r) => { r.vatRate = 10; })]);
    expect([taxRuleFor('2026-12-31').vatRate, taxRuleFor('2027-03-01').vatRate, taxRuleFor('2027-06-01').vatRate]).toEqual([12, 11, 10]);
  });
  it('what is taken off the amount paid follows the rule on the invoice date', () => {
    setTaxRules([rule('2027-01-01', (r) => { r.takeDiscount = false; r.takeTax = false; })]);
    const f = { amount: 1120, discountAmount: 20, withheld: true, whtAmount: 20 };
    expect(netAmount({ ...f, receiptDate: '2026-12-31' })).toBe(1080);
    expect(netAmount({ ...f, receiptDate: '2027-01-01' })).toBe(1120);
    expect(netAmount({ amount: 1120, withheld: true, whtAmount: null, receiptDate: '2027-01-01' })).toBe(1120);
    expect(netAmount({ amount: 1120, withheld: true, whtAmount: null, receiptDate: '2026-12-31' })).toBeNull();
  });
  it('what the tax is figured on changes the check and the estimate', () => {
    const inv = { birInvoice: true, amount: 1120, vatableAmount: 1000, vatAmount: 120, vatExemptAmount: 0, whtRate: 2 };
    setTaxRules([rule('2027-01-01', (r) => { r.base = 'gross'; })]);
    expect(taxImpact({ ...inv, withheld: false, receiptDate: '2026-12-31' }).potentialLoss).toBe(2.4);
    expect(taxImpact({ ...inv, withheld: false, receiptDate: '2027-01-02' }).potentialLoss).toBe(0);
    const check = (date: string, wht: number) => vatChecks({ ...inv, vatType: 'vatable', withheld: true, whtAmount: wht, receiptDate: date });
    expect(check('2026-12-31', 20).filter((c) => c.field === 'whtAmount')).toEqual([]);
    expect(check('2027-01-02', 22.4).filter((c) => c.field === 'whtAmount')).toEqual([]);
    expect(check('2027-01-02', 20).some((c) => c.field === 'whtAmount' && c.level === 'error')).toBe(true);
  });
  it('the VAT rate checked is the one in force on the invoice date', () => {
    setTaxRules([rule('2027-01-01', (r) => { r.vatRate = 10; })]);
    const f = { birInvoice: true, amount: 1100, vatType: 'vatable', vatableAmount: 1000, vatAmount: 100, vatExemptAmount: 0, withheld: false };
    expect(vatChecks({ ...f, receiptDate: '2027-01-02' }).length).toBe(0);
    expect(vatChecks({ ...f, receiptDate: '2026-12-30' }).some((c) => c.field === 'vatAmount')).toBe(true);
  });
  it('a type where the rule now says Yes costs a potential loss when answered No, and one that says No does not', () => {
    setTaxRules([rule('2027-01-01', (r) => { r.types.product.withheld = true; r.types.rental.withheld = false; })]);
    const inv = { birInvoice: true, amount: 1120, vatableAmount: 1000, vatAmount: 120, vatExemptAmount: 0, withheld: false };
    expect(taxImpact({ ...inv, transactionType: 'product', receiptDate: '2027-02-01' }).potentialLoss).toBe(2.4);
    expect(taxImpact({ ...inv, transactionType: 'rental', receiptDate: '2027-02-01' }).potentialLoss).toBe(0);
    expect(taxImpact({ ...inv, transactionType: 'rental', receiptDate: '2026-12-01' }).potentialLoss).toBe(2.4);
    const done = { birInvoice: true, invoiceNo: 'A', vendorAddress: 'x', vendorTin: '123-456-789-00000', vatType: 'vatable', vatableAmount: 1, vatAmount: 0, withheld: false };
    expect(incompleteReasons({ ...done, transactionType: 'rental', receiptDate: '2027-02-01' })).toEqual([]);
    expect(incompleteReasons({ ...done, transactionType: 'rental', receiptDate: '2026-12-01' })).toEqual(['Tax withheld answered No']);
  });
  it('the form checks the answer against the rule on the invoice date', () => {
    setTaxRules([rule('2027-01-01', (r) => { r.types.rental.withheld = false; })]);
    const base = { birInvoice: 'yes', invoiceUnderCompany: 'no', transactionType: 'rental', invoiceNo: 'A', vendorAddress: 'Cebu', vendorTin: '123-456-789-00000', vatType: 'vatable', vatableAmount: '1000', vatAmount: '120', vatExemptAmount: '0', discountAmount: '0', reasonForSpending: 'Rent', classification: 'fuel', payee: 'Landlord', amount: '1120', chargeLocationId: '1' };
    expect(receiptProblems({ ...base, receiptDate: '2026-12-30', withheld: 'yes', whtRate: '5', whtAmount: '50' }).withheld).toBeUndefined();
    expect(receiptProblems({ ...base, receiptDate: '2027-01-05', withheld: 'yes', whtRate: '5', whtAmount: '50' }).withheld).toContain('must be No');
    expect(receiptProblems({ ...base, receiptDate: '2027-01-05', withheld: 'no' }).withheld).toBeUndefined();
    expect(makeReceiptSchema().safeParse({ ...base, receiptDate: '2027-01-05', withheld: 'yes', whtRate: '5', whtAmount: '50' }).success).toBe(false);
  });
  it('a rate set for the type is worth a second look when another is typed', () => {
    setTaxRules([rule('2027-01-01', (r) => { r.types.rental.rate = 5; })]);
    const f = { birInvoice: true, amount: 1120, withheld: true, transactionType: 'rental', receiptDate: '2027-02-01', whtRate: 2, whtAmount: 20 };
    expect(receiptWarnings(f, DEFAULT_SETTINGS).join(' ')).toContain('is not the rate set for Rental (5%)');
    expect(receiptWarnings({ ...f, whtRate: 5 }, DEFAULT_SETTINGS).join(' ')).not.toContain('not the rate set');
    expect(receiptWarnings({ ...f, receiptDate: '2026-12-01' }, DEFAULT_SETTINGS).join(' ')).not.toContain('not the rate set');
  });
});

describe('adding and cancelling a change', () => {
  const next = (from: string) => rule(from, (r) => { r.vatRate = 11; });
  it('starts tomorrow or later, never today or in the past', () => {
    expect(checkNewRule([], next('2026-12-14'), '2026-12-14').error).toContain('tomorrow or later');
    expect(checkNewRule([], next('2026-12-01'), '2026-12-14').error).toContain('tomorrow or later');
    expect(checkNewRule([], next('2026-12-15'), '2026-12-14').rule?.from).toBe('2026-12-15');
  });
  it('goes after any change already planned', () => {
    expect(checkNewRule([next('2027-02-01')], next('2027-01-15'), '2026-12-14').error).toContain('Cancel it first');
    expect(checkNewRule([next('2027-02-01')], next('2027-02-01'), '2026-12-14').error).toBeTruthy();
    expect(checkNewRule([next('2027-02-01')], next('2027-03-01'), '2026-12-14').rule).toBeTruthy();
  });
  it('refuses nonsense', () => {
    for (const bad of [{ ...next('2027-01-01'), vatRate: 'a' }, { ...next('2027-01-01'), vatRate: 80 }, { ...next('2027-01-01'), base: 'half' }, { ...next('2027-01-01'), from: '2027-02-30' }, { ...next('2027-01-01'), types: { product: { withheld: true, rate: 120 } } }, null]) {
      expect(checkNewRule([], bad, '2026-12-14').error).toBeTruthy();
    }
  });
  it('only a change that has not started can be cancelled', () => {
    const list = [next('2026-12-01'), next('2027-02-01')];
    expect(checkCancel(list, '2027-02-01', '2026-12-14')).toBeNull();
    expect(checkCancel(list, '2026-12-01', '2026-12-14')).toContain('has started');
    expect(checkCancel(list, '2030-01-01', '2026-12-14')).toContain('not found');
  });
  it('says what differs', () => {
    const after = rule('2027-01-01', (r) => { r.vatRate = 11; r.types.rental.withheld = false; r.types.service.rate = 2; r.base = 'gross'; r.takeDiscount = false; });
    expect(ruleChanges(originalRule(), after)).toEqual(['VAT rate 12% to 11%', 'Service: rate typed by the Med Ref to 2%', 'Rental: tax withheld Yes to No', 'tax figured on the invoice total', 'the discount is not taken off the amount paid']);
    expect(ruleChanges(after, after)).toEqual([]);
  });
});

describe('today, where the system is', () => {
  it('follows the time zone, not the server clock: in Manila the day has already turned at 4 AM', () => {
    setTaxRules([rule('2026-12-15', (r) => { r.vatRate = 10; })]);
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-14T20:00:00Z'));
    expect(taxRuleFor(undefined, { vatRate: 12, defaultWhtRate: 2, emailTimeZone: 'Asia/Manila' }).vatRate).toBe(10);
    expect(taxRuleFor(undefined, { vatRate: 12, defaultWhtRate: 2, emailTimeZone: 'UTC' }).vatRate).toBe(12);
    expect(taxRuleFor(undefined).vatRate).toBe(10);
  });
  it('an invalid time zone falls back to the server clock instead of failing', () => {
    expect(() => taxRuleFor(undefined, { vatRate: 12, defaultWhtRate: 2, emailTimeZone: 'Nowhere/Land' })).not.toThrow();
  });
});

describe('the rate filled in on the form', () => {
  const rates = () => setTaxRules([rule('2027-01-01', (r) => { r.types.service.rate = 5; })]);
  const at = (type: string, date = '2027-02-01') => ({ type, date });
  it('is filled for a type with a fixed rate, and does not stay behind on a type without one', () => {
    rates();
    expect(ratePrefill('', at(''), at('service'))).toBe('5');
    expect(ratePrefill('5', at('service'), at('rental'))).toBe('');
    expect(ratePrefill('5', at('service'), at('service', '2026-12-01'))).toBe('');
    expect(ratePrefill('', at('service', '2026-12-01'), at('service'))).toBe('5');
  });
  it('leaves a rate the person typed', () => {
    rates();
    expect(ratePrefill('2', at('service'), at('rental'))).toBe('2');
    expect(ratePrefill('2', at('rental'), at('service'))).toBe('2');
    expect(ratePrefill('2', at('rental'), at('product'))).toBe('2');
  });
});
