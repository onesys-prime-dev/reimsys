import type { Prisma } from '@prisma/client';
import { inMealList, isMeal, mealList, mealMessage, mealProblems, mealRuleText, sentDay, type MealProblem } from '@reimsys/shared';
import { prisma, type Tx } from '../db.js';
import { getSettings } from './appSettings.js';
import { fmtDay, isoDate, today } from './batches.js';
import { conflict } from './errors.js';

/** The meal rule on the server (the rule itself is in packages/shared/src/mealRule.ts). */

type Client = Tx | typeof prisma;

/** The parts of a receipt the rule looks at. `id` is null for one that is not saved yet. */
export interface MealReceipt {
  id: number | null; encoderId: number; status: string; classification: string | null; receiptDate: string;
  firstSentOn: string | null; mealSlotDate: string | null; mealException: string | null; mealExempt: boolean;
}

export const mealOf = (r: { id: number; encoderId: number; status: string; classification: string | null; receiptDate: Date; firstSentOn: Date | null; mealSlotDate: Date | null; mealException: string | null; mealExempt: boolean }): MealReceipt => ({
  id: r.id, encoderId: r.encoderId, status: r.status, classification: r.classification, receiptDate: isoDate(r.receiptDate),
  firstSentOn: r.firstSentOn ? isoDate(r.firstSentOn) : null, mealSlotDate: r.mealSlotDate ? isoDate(r.mealSlotDate) : null,
  mealException: r.mealException, mealExempt: r.mealExempt,
});

/**
 * What an edit takes back. An admin's acceptance, the one-time pass for older receipts and the place held for a day belong to the
 * date and to being a meal: change either and the rule applies afresh.
 */
export function mealAfterEdit(before: { receiptDate: string; classification: string | null }, after: { receiptDate: string; classification: string | null }) {
  const rules = getSettings();
  const changed = before.receiptDate !== after.receiptDate || inMealList(before.classification, rules) !== inMealList(after.classification, rules);
  return changed ? { mealException: null, mealNote: null, mealExempt: false, mealSlotDate: null } : {};
}

export interface MealCheck {
  /** It is a meal and the rule is on. */
  applies: boolean;
  /** It cannot be sent without an admin (or, for a date after today, without correcting it). */
  blocked: boolean;
  problems: MealProblem[];
  message: string | null;
  /** The rule in one line. */
  rule: string;
}

export async function mealCheck(r: MealReceipt, client: Client = prisma): Promise<MealCheck> {
  const rules = getSettings();
  const rule = mealRuleText(rules);
  const applies = isMeal(r.classification, rules);
  // An accepted extra meal, or one with the one-time pass, is not looked at again.
  if (!applies || r.mealException === 'extra' || r.mealExempt) return { applies, blocked: false, problems: [], message: null, rule };
  const date = new Date(`${r.receiptDate}T00:00:00Z`);
  // Who holds a place on that date: sent and not turned down, or returned and unchanged. A draft holds none, and neither does an extra
  // meal an admin accepted, so it never keeps the ordinary one from being sent again.
  const where: Prisma.ReceiptWhereInput = {
    encoderId: r.encoderId, receiptDate: date, classification: { in: mealList(rules.mealClassifications) },
    ...(r.id ? { id: { not: r.id } } : {}),
    AND: [
      { OR: [{ status: { in: ['submitted', 'checked', 'reserved', 'approved', 'paid'] } }, { status: 'returned', mealSlotDate: date }] },
      { OR: [{ mealException: null }, { mealException: { not: 'extra' } }] },
    ],
  };
  const others = await client.receipt.findMany({ where, select: { refNo: true }, orderBy: { id: 'asc' }, take: 20 });
  const found = mealProblems({ receiptDate: r.receiptDate, today: today(), firstSentOn: r.firstSentOn, taken: others.length, holdsPlace: r.status === 'returned' && r.mealSlotDate === r.receiptDate }, rules);
  // Accepted as late: that stays accepted, but it still takes the day's place, so a withdrawn one cannot come back beside another.
  const problems = r.mealException === 'late' ? found.filter((p) => p !== 'late') : found;
  return { applies, blocked: problems.length > 0, problems, message: problems.length ? mealMessage(problems, fmtDay(r.receiptDate), others.map((o) => o.refNo), rules) : null, rule };
}

/**
 * Two meal receipts of one person sent at the same moment: the second waits here until the first is saved, then counts it. Has to be
 * the first thing the transaction does, so that what it reads afterwards includes what the other one saved.
 */
export async function holdMeals(tx: Tx, userId: number) {
  const key = `meal-${userId}`;
  await tx.$executeRaw`INSERT INTO sequence (\`key\`, value) VALUES (${key}, 0) ON DUPLICATE KEY UPDATE value = value`;
}

/** What sending a receipt records, whatever it is: the day it was first sent, and the date it now holds a place for. */
export const sentMarks = (r: MealReceipt, sentOn = today()) => ({
  firstSentOn: new Date(`${sentDay(r.receiptDate, r.firstSentOn, sentOn)}T00:00:00Z`),
  mealSlotDate: inMealList(r.classification, getSettings()) ? new Date(`${r.receiptDate}T00:00:00Z`) : null,
});

/** Run first inside the transaction that submits: refuses a meal that breaks the rule and returns what to write on the receipt. */
export async function mealOnSubmit(tx: Tx, r: MealReceipt) {
  if (isMeal(r.classification, getSettings())) await holdMeals(tx, r.encoderId);
  const check = await mealCheck(r, tx);
  if (check.blocked) throw conflict(check.problems.includes('future') ? check.message! : `${check.message} Ask for it to be accepted, with your reason.`, 'MEAL_RULE');
  return sentMarks(r);
}
