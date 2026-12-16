import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_CHOICES, DEFAULT_SETTINGS, appSettingsSchema, checkChoices, choiceByName, choiceChanges, choicesFor, classificationText, labelMatches, receiptProblems, restoredChoices, setChoices, type Choice } from '../src';

const list = () => DEFAULT_CHOICES.map((c) => ({ ...c }));
const MEALS = ['meal_personal', 'representation_meal'];
const saved = (sent: { code?: string; label: string; active: boolean }[], before: readonly Choice[] = DEFAULT_CHOICES) => {
  const r = checkChoices(before, sent, MEALS);
  if (!r.choices) throw new Error(r.error);
  return r.choices;
};
const refused = (sent: { code?: string; label: string; active: boolean }[]) => checkChoices(DEFAULT_CHOICES, sent, MEALS).error ?? '';
const change = (code: string, p: Partial<Choice>) => list().map((c) => (c.code === code ? { ...c, ...p } : c));
const adding = (label: string) => [...list(), { label, active: true }];

afterEach(() => setChoices(DEFAULT_CHOICES));

describe('editing the classification choices', () => {
  it('saving the list unchanged changes nothing', () => {
    expect(saved(list())).toEqual(DEFAULT_CHOICES);
    expect(choiceChanges(DEFAULT_CHOICES, list())).toEqual([]);
  });

  it('adds a choice with its own code, before Other, with spaces tidied', () => {
    const out = saved(adding('  Toll   Fee '));
    expect(out.at(-2)).toEqual({ code: 'c_toll_fee', label: 'Toll Fee', active: true });
    expect(out.at(-1)!.code).toBe('other');
    expect(choiceChanges(DEFAULT_CHOICES, out)).toEqual(['added "Toll Fee"']);
  });

  it('gives every new choice a code of its own that fits the database', () => {
    const long = 'A very long classification name that goes on and on';
    const out = saved([...adding(long), { label: long + ' 2', active: true }, { label: '交通費', active: true }, { label: '食事代', active: true }]);
    const codes = out.map((c) => c.code);
    expect(new Set(codes).size).toBe(codes.length);
    expect(codes.every((c) => c.length <= 30)).toBe(true);
  });

  it('renames without changing the code, so old receipts show the new name', () => {
    const out = saved(change('parking', { label: 'Parking and Toll' }));
    expect(choiceChanges(DEFAULT_CHOICES, out)).toEqual(['renamed "Parking" to "Parking and Toll"']);
    setChoices(out);
    expect(classificationText('parking')).toBe('Parking and Toll');
  });

  it('retires and brings back, never deletes', () => {
    const out = saved(change('notarial', { active: false }));
    expect(choiceChanges(DEFAULT_CHOICES, out)).toEqual(['retired "Notarial"']);
    expect(choiceChanges(out, saved(list(), out))).toEqual(['brought back "Notarial"']);
    expect(refused(list().filter((c) => c.code !== 'notarial'))).toContain('cannot be deleted');
  });

  it('keeps Other as it is', () => {
    expect(refused(change('other', { active: false }))).toContain('"Other"');
    expect(refused(change('other', { label: 'Miscellaneous' }))).toContain('"Other"');
  });

  it('refuses an empty name, a repeated one, one starting with Other, and an unknown code', () => {
    expect(refused(adding(' \u200B '))).toContain('at least 2');
    expect(refused(adding('x'.repeat(61)))).toContain('under 60');
    expect(refused(adding('parking'))).toContain('two choices');
    expect(refused(change('parking', { label: 'Fuel' }))).toContain('two choices');
    expect(refused(adding('Others'))).toContain('cannot start with "Other"');
    expect(refused([...list(), { code: 'made_up', label: 'Made up', active: true }])).toContain('Reload');
    expect(refused([...list(), list()[0]!])).toContain('twice');
  });

  it('does not retire a choice that counts as a meal', () => {
    expect(refused(change('meal_personal', { active: false }))).toContain('counts as a meal');
  });

  it('restoring an earlier list keeps what was added since, retired', () => {
    const now = saved(adding('Toll Fee'));
    const back = saved(restoredChoices(now, DEFAULT_CHOICES), now);
    expect(back.find((c) => c.code === 'c_toll_fee')).toEqual({ code: 'c_toll_fee', label: 'Toll Fee', active: false });
    expect(back.at(-1)!.code).toBe('other');
  });
});

describe('edge cases', () => {
  it('restoring still works when a later choice took an old name', () => {
    const renamed = saved(change('parking', { label: 'Garage' }));
    const now = saved([...renamed, { label: 'Parking', active: true }], renamed);
    const back = saved(restoredChoices(now, DEFAULT_CHOICES), now);
    expect(back.find((c) => c.code === 'parking')!.label).toBe('Parking');
    expect(back.find((c) => c.code === 'c_parking')).toEqual({ code: 'c_parking', label: 'Parking (2)', active: false });
  });

  it('adding a retired name again says to bring it back', () => {
    const out = saved(change('notarial', { active: false }));
    expect(checkChoices(out, [...out, { label: 'notarial', active: true }], MEALS).error).toContain('Bring back');
  });

  it('a spreadsheet name finds the choice of that name before an old code', () => {
    setChoices(saved(adding('Meeting')));
    expect(choiceByName('meeting')!.code).toBe('c_meeting');
    expect(choiceByName('Meeting, Seminar, or Convention')!.code).toBe('meeting');
    expect(choiceByName('fuel')!.code).toBe('fuel');
    expect(choiceByName('nothing')).toBeUndefined();
  });
});

describe('the rest of the system follows the list', () => {
  const form = { birInvoice: 'no', vendorAddress: 'Cebu City', reasonForSpending: 'Toll on the way', receiptDate: '2026-10-12', payee: 'Toll booth', amount: '100', chargeLocationId: '1' };

  it('the form accepts a new choice, still accepts a retired one, and refuses an unknown one', () => {
    expect(receiptProblems({ ...form, classification: 'c_toll_fee' }).classification).toBeTruthy();
    setChoices(saved(adding('Toll Fee').map((c) => ('code' in c && c.code === 'notarial' ? { ...c, active: false } : c))));
    expect(receiptProblems({ ...form, classification: 'c_toll_fee' })).toEqual({});
    expect(receiptProblems({ ...form, classification: 'notarial' })).toEqual({});
    expect(receiptProblems({ ...form, classification: 'nothing' }).classification).toBeTruthy();
  });

  it('offers choices in use, plus the one a saved receipt has', () => {
    setChoices(saved(change('notarial', { active: false })));
    expect(choicesFor().some((c) => c.code === 'notarial')).toBe(false);
    expect(choicesFor('notarial').some((c) => c.code === 'notarial')).toBe(true);
  });

  it('a new choice can be ticked as a meal, and search finds it by name', () => {
    setChoices(saved(adding('Snacks')));
    const s = appSettingsSchema.parse({ ...DEFAULT_SETTINGS, mealClassifications: 'c_snacks,meal_personal' });
    expect(s.mealClassifications).toBe('meal_personal,c_snacks');
    expect(labelMatches('snack').classifications).toEqual(['c_snacks']);
  });
});
