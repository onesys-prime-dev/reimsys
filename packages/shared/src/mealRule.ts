/**
 * The meal rule: a Med Ref sends a meal receipt on the day of the meal, and only so many a day. Anything else needs an admin to
 * accept it, the same way an older receipt does. The admin sets how many a day, which classifications count as a meal, and how
 * many days late one may still be sent. Dates are "2026-12-09".
 */
import { findChoice } from './classifications';

export interface MealRules {
  /** How many a day. 0 turns the rule off. */
  mealPerDay: number;
  /** The classifications that count, separated by commas. They share the daily number. */
  mealClassifications: string;
  /** 0 = only on the day of the meal. */
  mealLateDays: number;
}

export const mealList = (v: string): string[] => [...new Set(v.split(',').map((x) => x.trim()).filter(Boolean))];
export const isMealList = (v: string) => { const l = mealList(v); return l.length > 0 && l.every((c) => !!findChoice(c)); };
/** Ticked as a meal, whether or not the rule is switched on just now. */
export const inMealList = (classification: string | null | undefined, rules: MealRules) => !!classification && mealList(rules.mealClassifications).includes(classification);
/** Whether the rule applies to a receipt of this classification. */
export const isMeal = (classification: string | null | undefined, rules: MealRules) => rules.mealPerDay > 0 && inMealList(classification, rules);

export type MealProblem = 'future' | 'late' | 'second';
/** What an admin accepted: a second meal of the day (it takes no one else's place) or one sent late. */
export type MealException = 'extra' | 'late';
export const MEAL_EXCEPTION_LABEL: Record<MealException, string> = { extra: 'Extra meal', late: 'Late meal' };

const DAY_MS = 86_400_000;
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);

/**
 * The day it counts as sent. A receipt that comes back (returned, or withdrawn and sent again) keeps the day it was first sent, so
 * fixing it later does not make it late. A date moved past that day is judged against today instead.
 */
export const sentDay = (receiptDate: string, firstSentOn: string | null, today: string) => (firstSentOn && receiptDate <= firstSentOn ? firstSentOn : today);

/**
 * What stops this meal receipt from being sent as it is. `taken` is how many other meal receipts already hold a place on its date;
 * `holdsPlace` is true for a returned one that already has its own.
 */
export function mealProblems(x: { receiptDate: string; today: string; firstSentOn: string | null; taken: number; holdsPlace: boolean }, rules: MealRules): MealProblem[] {
  if (x.receiptDate > x.today) return ['future'];
  const out: MealProblem[] = [];
  if (daysBetween(x.receiptDate, sentDay(x.receiptDate, x.firstSentOn, x.today)) > rules.mealLateDays) out.push('late');
  if (!x.holdsPlace && x.taken >= rules.mealPerDay) out.push('second');
  return out;
}

const days = (n: number) => `${n} day${n === 1 ? '' : 's'}`;
const sentWhen = (rules: MealRules) => (rules.mealLateDays === 0 ? 'on the day of the meal' : `within ${days(rules.mealLateDays)} of the meal`);

/** The rule in one line, for the form and the Help page. */
export const mealRuleText = (rules: MealRules) => `Meal receipts: ${rules.mealPerDay === 1 ? 'one' : rules.mealPerDay} a day, sent ${sentWhen(rules)}.`;

/** Why it needs an admin. `day` is the receipt's date as people read it; `others` are the reference numbers already holding that day. */
export function mealMessage(problems: MealProblem[], day: string, others: string[], rules: MealRules): string {
  if (problems.includes('future')) return `This meal is dated ${day}, which is after today. Correct the date.`;
  const out: string[] = [];
  if (problems.includes('late')) out.push(`Meal receipts are sent ${sentWhen(rules)}, and this one is dated ${day}.`);
  if (problems.includes('second')) {
    out.push(`There ${others.length === 1 ? 'is already a meal receipt' : `are already ${others.length} meal receipts`} dated ${day} (${others.join(', ')}). Only ${rules.mealPerDay === 1 ? 'one is' : `${rules.mealPerDay} are`} allowed a day.`);
  }
  return out.join(' ');
}

/* ---------- what an admin is asked about ---------- */

export const REQUEST_KINDS = ['date', 'meal_late', 'meal_second'] as const;
export type RequestKind = (typeof REQUEST_KINDS)[number];
export const REQUEST_KIND_LABEL: Record<RequestKind, string> = { date: 'Dated before the batch', meal_late: 'Meal sent late', meal_second: 'Second meal of the day' };
export const parseRequestKinds = (v: string | null | undefined): RequestKind[] => REQUEST_KINDS.filter((k) => (v ?? '').split(',').includes(k));
