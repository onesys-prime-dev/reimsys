import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_FORM, answerText, checkAnswers, checkHidden, checkQuestions, checkWording, cleanFormData, fieldHint, fieldLabel, FIELDS, isHidden, makeReceiptSchema, mergeAnswers, parseAnswers, questionChanges, readConfig, receiptProblems, setChoices, setFormConfig, shownQuestions, unanswered, wordingChanges, DEFAULT_CHOICES, type FormConfig, type Question, type QuestionEdit } from '../src';

const q = (p: Partial<QuestionEdit> = {}): QuestionEdit => ({ label: 'Plate number', hint: '', kind: 'text', options: [], required: false, step: 'invoice', classifications: [], active: true, ...p });
const saved = (sent: QuestionEdit[], before: Question[] = []) => { const r = checkQuestions(before, sent); if (!r.questions) throw new Error(r.error); return r.questions; };
const refused = (sent: QuestionEdit[], before: Question[] = []) => checkQuestions(before, sent).error ?? '';
const use = (c: Partial<FormConfig>) => setFormConfig({ ...DEFAULT_FORM, ...c });
afterEach(() => { setFormConfig(DEFAULT_FORM); setChoices(DEFAULT_CHOICES); });

describe('reworded and hidden questions', () => {
  it('nothing is different until someone changes it', () => {
    expect(fieldLabel('invoiceNo')).toBe('Invoice no.');
    expect(fieldHint('invoiceNo')).toBe('');
    expect(isHidden('discountAmount')).toBe(false);
  });
  it('shows the new wording and hint, and only that question changes', () => {
    use({ wording: { invoiceNo: { label: 'OR number', hint: 'Top right' } } });
    expect([fieldLabel('invoiceNo'), fieldHint('invoiceNo'), fieldLabel('payee')]).toEqual(['OR number', 'Top right', 'Vendor complete name']);
  });
  it('keeps only what differs from the original, tidied', () => {
    const r = checkWording({ invoiceNo: { label: '  OR   number ', hint: '' }, payee: { label: FIELDS.payee.label, hint: '' }, receiptDate: { label: '', hint: ' Date on top ' } });
    expect(r.wording).toEqual({ invoiceNo: { label: 'OR number' }, receiptDate: { hint: 'Date on top' } });
    expect(wordingChanges({}, r.wording!)).toEqual(['added a hint to "Invoice date"', 'reworded "Invoice no."']);
  });
  it('refuses a question that is not on the form, and wording that is too long', () => {
    expect(checkWording({ nothing: { label: 'x' } }).error).toBeTruthy();
    expect(checkWording({ payee: { label: 'x'.repeat(201) } }).error).toContain('under 200');
    expect(checkWording({ payee: { label: 'a' } }).error).toContain('at least 2');
    expect(checkWording([]).error).toBeTruthy();
  });
  it('only the VAT-exempt amount and the discount can be hidden', () => {
    expect(checkHidden(['discountAmount', 'vatExemptAmount', 'discountAmount']).hidden).toEqual(['vatExemptAmount', 'discountAmount']);
    expect(checkHidden(['amount']).error).toContain('cannot be hidden');
    expect(checkHidden('x').error).toBeTruthy();
  });
  const form = { birInvoice: 'yes', invoiceUnderCompany: 'no', transactionType: 'product', invoiceNo: 'A', vendorAddress: 'Cebu', vendorTin: '123-456-789-00000', vatType: 'vatable', vatableAmount: '1000', vatAmount: '120', withheld: 'no', reasonForSpending: 'Water', classification: 'fuel', receiptDate: '2026-10-12', payee: 'Corner', amount: '1120', chargeLocationId: '1' };
  it('a hidden question is not asked, and counts as 0', () => {
    expect(receiptProblems(form)).toMatchObject({ vatExemptAmount: expect.any(String), discountAmount: expect.any(String) });
    use({ hidden: ['vatExemptAmount', 'discountAmount'] });
    expect(receiptProblems(form)).toEqual({});
    const parsed = makeReceiptSchema().parse(form);
    expect(cleanFormData(parsed)).toMatchObject({ vatExemptAmount: 0, discountAmount: 0 });
    expect(cleanFormData(makeReceiptSchema().parse({ ...form, discountAmount: '5' }))).toMatchObject({ vatExemptAmount: 0, discountAmount: 5 });
  });
});

describe('questions of your own', () => {
  it('adds one with an id that never changes', () => {
    const a = saved([q()]);
    expect(a[0]).toMatchObject({ id: 'q1', label: 'Plate number', active: true });
    const b = saved([...a, q({ label: 'Driver' })], a);
    expect(b.map((x) => x.id)).toEqual(['q1', 'q2']);
    expect(questionChanges(a, b)).toEqual(['added the question "Driver"']);
    expect(saved([{ ...b[0]!, label: 'Plate' }, b[1]!], b)[0]!.id).toBe('q1');
  });
  it('is tidied and kept short', () => {
    expect(saved([q({ label: '  Plate   number ' })])[0]!.label).toBe('Plate number');
    expect(refused([q({ label: 'x' })])).toContain('at least 2');
    expect(refused([q({ label: 'x'.repeat(81) })])).toContain('under 80');
    expect(refused([q({ hint: 'x'.repeat(161) })])).toContain('under 160');
    expect(refused([q(), q({ label: 'plate NUMBER' })])).toContain('two questions');
    expect(refused(Array.from({ length: 21 }, (_, i) => q({ label: `Question ${i}` })))).toContain('20 questions');
  });
  it('never deletes, and keeps its kind', () => {
    const a = saved([q(), q({ label: 'Driver' })]);
    expect(refused([a[0]!], a)).toContain('cannot be deleted');
    expect(refused([{ ...a[0]!, kind: 'number' }, a[1]!], a)).toContain('cannot change');
    expect(refused([{ id: 'q9', ...q({ label: 'Other' }) }])).toContain('Reload');
    expect(saved([{ ...a[0]!, active: false }, a[1]!], a)[0]!.active).toBe(false);
  });
  it('a list needs choices, which can be added to and never taken away', () => {
    expect(refused([q({ kind: 'list', options: [] })])).toContain('at least one choice');
    expect(refused([q({ kind: 'list', options: ['A', 'a'] })])).toContain('twice');
    const a = saved([q({ kind: 'list', options: ['Car', 'Truck'] })]);
    expect(saved([{ ...a[0]!, options: ['car', 'Truck', 'Van'] }], a)[0]!.options).toEqual(['Car', 'Truck', 'Van']);
    expect(refused([{ ...a[0]!, options: ['Car'] }], a)).toContain('cannot be taken away');
  });
  it('one that depends on a classification goes on the page where it is chosen', () => {
    const a = saved([q({ classifications: ['fuel', 'parking'] })]);
    expect(a[0]).toMatchObject({ step: 'spend', classifications: ['fuel', 'parking'] });
    expect(refused([q({ classifications: ['nonsense'] })])).toContain('from the list');
  });
  it('is asked for the classifications it was made for, and for all when it names none', () => {
    const list = saved([q({ label: 'Always' }), q({ label: 'Fuel only', classifications: ['fuel'] }), q({ label: 'Gone', active: false })]);
    expect(shownQuestions(list, 'fuel').map((x) => x.label)).toEqual(['Always', 'Fuel only']);
    expect(shownQuestions(list, 'parking').map((x) => x.label)).toEqual(['Always']);
    expect(shownQuestions(list, null).map((x) => x.label)).toEqual(['Always']);
    expect(shownQuestions(list, 'fuel', 'invoice').map((x) => x.label)).toEqual(['Always']);
  });
});

describe('answers to your own questions', () => {
  const list = saved([q({ label: 'Plate', required: true }), q({ label: 'Litres', kind: 'number' }), q({ label: 'Date of trip', kind: 'date' }), q({ label: 'Company car', kind: 'yesno' }), q({ label: 'Vehicle', kind: 'list', options: ['Car', 'Truck'] })]);
  const ids = Object.fromEntries(list.map((x) => [x.label, x.id])) as Record<string, string>;
  it('are kept as text, as the person meant them', () => {
    const r = checkAnswers(list, 'fuel', { [ids.Plate!]: '  ABC 123 ', [ids.Litres!]: '1,234.50', [ids['Date of trip']!]: '2026-12-01', [ids['Company car']!]: true, [ids.Vehicle!]: 'truck' }, true);
    expect(r.problems).toEqual({});
    expect(r.values).toEqual({ [ids.Plate!]: 'ABC 123', [ids.Litres!]: '1234.5', [ids['Date of trip']!]: '2026-12-01', [ids['Company car']!]: 'yes', [ids.Vehicle!]: 'Truck' });
  });
  it('are refused when they make no sense', () => {
    const r = checkAnswers(list, 'fuel', { [ids.Plate!]: 'x'.repeat(301), [ids.Litres!]: 'lots', [ids['Date of trip']!]: '2026-02-30', [ids['Company car']!]: 'maybe', [ids.Vehicle!]: 'Boat' }, true);
    expect(Object.keys(r.problems).sort()).toEqual(Object.values(ids).sort());
  });
  it('a required one has to be answered by the form, but not by the API', () => {
    expect(checkAnswers(list, 'fuel', {}, true).problems).toEqual({ [ids.Plate!]: 'Answer "Plate".' });
    expect(checkAnswers(list, 'fuel', {}, false).problems).toEqual({});
    expect(unanswered(list, 'fuel', null).map((x) => x.label)).toEqual(['Plate']);
    expect(unanswered(list, 'fuel', JSON.stringify({ [ids.Plate!]: 'A' }))).toEqual([]);
  });
  it('the receipt form asks them and saves what was answered', () => {
    use({ questions: list });
    const form = { birInvoice: 'no', vendorAddress: 'Cebu City', reasonForSpending: 'Toll', receiptDate: '2026-10-12', payee: 'Toll booth', amount: '100', chargeLocationId: '1', classification: 'fuel' };
    expect(receiptProblems(form)[ids.Plate!]).toBe('Answer "Plate".');
    expect(receiptProblems(form, undefined, false)[ids.Plate!]).toBeUndefined();
    const ok = { ...form, extra: { [ids.Plate!]: 'ABC 123', [ids.Litres!]: 'x' } };
    expect(receiptProblems(ok)[ids.Litres!]).toContain('must be a number');
    const good = makeReceiptSchema().parse({ ...form, extra: { [ids.Plate!]: 'ABC 123', stray: 'gone' } });
    expect(cleanFormData(good).extraAnswers).toBe(JSON.stringify({ [ids.Plate!]: 'ABC 123' }));
  });
  it('a question retired since keeps its old answers through an edit, and a question for another classification is dropped', () => {
    const retired = list.map((x) => (x.label === 'Plate' ? { ...x, active: false } : x));
    const old = JSON.stringify({ [ids.Plate!]: 'ABC 123', [ids.Litres!]: '3' });
    expect(parseAnswers(mergeAnswers(retired, old, JSON.stringify({ [ids.Litres!]: '5' })))).toEqual({ [ids.Plate!]: 'ABC 123', [ids.Litres!]: '5' });
    expect(mergeAnswers(retired, null, null)).toBeNull();
    const fuel = saved([q({ label: 'Pump', classifications: ['fuel'] })]);
    expect(checkAnswers(fuel, 'parking', { [fuel[0]!.id]: 'P1' }, true).values).toEqual({});
    expect(answerText(list[3]!, 'yes')).toBe('Yes');
  });
});

describe('what is saved', () => {
  it('an older save with only choices reads as the original for the rest', () => {
    expect(readConfig({ choices: DEFAULT_CHOICES })).toEqual({ ...DEFAULT_FORM, choices: DEFAULT_CHOICES });
    expect(readConfig({ choices: [] })).toBeNull();
    expect(readConfig(null)).toBeNull();
  });
});
