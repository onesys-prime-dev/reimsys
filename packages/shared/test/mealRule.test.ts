import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, appSettingsSchema, inMealList, isMeal, mealMessage, mealProblems, mealRuleText, parseRequestKinds, sentDay, type MealRules } from '../src';

const rules: MealRules = DEFAULT_SETTINGS;
const TODAY = '2026-12-09';
const problems = (x: Partial<Parameters<typeof mealProblems>[0]>, r: MealRules = rules) =>
  mealProblems({ receiptDate: TODAY, today: TODAY, firstSentOn: null, taken: 0, holdsPlace: false, ...x }, r);

describe('which receipts the meal rule is about', () => {
  it('by default: Meal - Personal and Representation - Meal, one a day, on the day', () => {
    expect([rules.mealPerDay, rules.mealLateDays]).toEqual([1, 0]);
    for (const c of ['meal_personal', 'representation_meal']) expect(isMeal(c, rules)).toBe(true);
    for (const c of ['fuel', 'representation_recreation', 'other', '', null, undefined]) expect(isMeal(c, rules)).toBe(false);
  });
  it('0 a day turns it off, but the ticks are still known', () => {
    const off = { ...rules, mealPerDay: 0 };
    expect(isMeal('meal_personal', off)).toBe(false);
    expect(inMealList('meal_personal', off)).toBe(true);
  });
});

describe('what stops a meal receipt', () => {
  it('nothing, for the first one of today', () => expect(problems({})).toEqual([]));
  it('a second one for the same day', () => expect(problems({ taken: 1 })).toEqual(['second']));
  it('one sent after the day of the meal', () => expect(problems({ receiptDate: '2026-12-07' })).toEqual(['late']));
  it('both at once', () => expect(problems({ receiptDate: '2026-12-08', taken: 1 })).toEqual(['late', 'second']));
  it('a date after today, which only correcting it solves', () => expect(problems({ receiptDate: '2026-12-10', taken: 3 })).toEqual(['future']));
  it('allows as many a day as the admin sets', () => {
    expect(problems({ taken: 1 }, { ...rules, mealPerDay: 2 })).toEqual([]);
    expect(problems({ taken: 2 }, { ...rules, mealPerDay: 2 })).toEqual(['second']);
  });
  it('allows as many days late as the admin sets', () => {
    const two = { ...rules, mealLateDays: 2 };
    expect(problems({ receiptDate: '2026-12-07' }, two)).toEqual([]);
    expect(problems({ receiptDate: '2026-12-06' }, two)).toEqual(['late']);
  });
  it('counts days across a month and a year', () => {
    expect(problems({ receiptDate: '2026-12-31', today: '2027-01-01' }, { ...rules, mealLateDays: 1 })).toEqual([]);
    expect(problems({ receiptDate: '2026-11-30', today: '2026-12-02' }, { ...rules, mealLateDays: 1 })).toEqual(['late']);
  });
  it('does not call a receipt late that was sent in time and came back', () => {
    expect(problems({ receiptDate: '2026-12-07', firstSentOn: '2026-12-07' })).toEqual([]);
    // It was accepted late once already: sending it again is judged by when it was first sent.
    expect(problems({ receiptDate: '2026-12-01', firstSentOn: '2026-12-07' })).toEqual(['late']);
  });
  it('a returned one keeps its own place', () => expect(problems({ taken: 1, holdsPlace: true })).toEqual([]));
  it('judges a date moved past the day it was first sent against today', () => {
    expect(sentDay('2026-12-08', '2026-12-07', TODAY)).toBe(TODAY);
    expect(sentDay('2026-12-07', '2026-12-07', TODAY)).toBe('2026-12-07');
    expect(problems({ receiptDate: '2026-12-08', firstSentOn: '2026-12-07' })).toEqual(['late']);
  });
});

describe('what people read', () => {
  it('says the rule as it is set', () => {
    expect(mealRuleText(rules)).toBe('Meal receipts: one a day, sent on the day of the meal.');
    expect(mealRuleText({ ...rules, mealPerDay: 3, mealLateDays: 1 })).toBe('Meal receipts: 3 a day, sent within 1 day of the meal.');
  });
  it('names the receipts already holding the day', () => {
    expect(mealMessage(['second'], 'Dec 9, 2026', ['RC-2026-000001'], rules)).toBe('There is already a meal receipt dated Dec 9, 2026 (RC-2026-000001). Only one is allowed a day.');
    expect(mealMessage(['second'], 'Dec 9, 2026', ['A', 'B'], { ...rules, mealPerDay: 2 })).toBe('There are already 2 meal receipts dated Dec 9, 2026 (A, B). Only 2 are allowed a day.');
    expect(mealMessage(['late'], 'Dec 7, 2026', [], rules)).toBe('Meal receipts are sent on the day of the meal, and this one is dated Dec 7, 2026.');
    expect(mealMessage(['future'], 'Dec 10, 2026', [], rules)).toContain('Correct the date');
  });
  it('reads back what a request was about', () => {
    expect(parseRequestKinds('date')).toEqual(['date']);
    expect(parseRequestKinds('meal_second,meal_late,nonsense')).toEqual(['meal_late', 'meal_second']);
    expect(parseRequestKinds(null)).toEqual([]);
  });
});

describe('the settings', () => {
  const parse = (x: Record<string, unknown>) => appSettingsSchema.safeParse({ ...DEFAULT_SETTINGS, ...x });
  it('keeps the ticks in the order of the form', () => {
    const p = parse({ mealClassifications: 'representation_meal, meal_personal,meal_personal' });
    expect(p.success && p.data.mealClassifications).toBe('meal_personal,representation_meal');
  });
  it('needs at least one real classification', () => {
    expect(parse({ mealClassifications: '' }).success).toBe(false);
    expect(parse({ mealClassifications: 'lunch' }).success).toBe(false);
  });
  it('keeps the numbers in range', () => {
    expect(parse({ mealPerDay: '2', mealLateDays: '3' }).success).toBe(true);
    for (const bad of [{ mealPerDay: -1 }, { mealPerDay: 21 }, { mealLateDays: -1 }, { mealLateDays: 61 }, { mealPerDay: '' }]) expect(parse(bad).success).toBe(false);
  });
});
