import { z } from 'zod';
import { paymentLineSchema, paymentRequestSchema } from './payments';
import { cleanText } from './text';

/**
 * A batch is one Med Ref's own claim: they open it, the receipts they submit join it, and closing it tells Accounting to reimburse.
 * Every receipt in it keeps its own status and goes through the same check and approval as any other. See "Med Ref's own batch" in docs/PLAN.md.
 */
export const BATCH_MAX = 300;

/** Statuses of a receipt that is still being worked on. */
export const UNFINISHED_STATUSES = ['submitted', 'returned', 'checked', 'reserved', 'approved'] as const;

/** Who may see every batch: those who answer requests and those who act on the receipts. A Med Ref sees their own. */
export const BATCH_VIEW_PERMISSIONS = ['batch.override', 'review.check', 'review.decide', 'payment.mark'] as const;
export const canViewBatches = (perms: ReadonlySet<string> | ((code: string) => boolean)) =>
  BATCH_VIEW_PERMISSIONS.some((p) => (typeof perms === 'function' ? perms(p) : perms.has(p)));

/** The steps a batch can be worked on at once, and the permission each needs. */
export const BATCH_ACTIONS = ['check', 'approve'] as const;
export type BatchAction = (typeof BATCH_ACTIONS)[number];
export const BATCH_ACTION_PERMISSION: Record<BatchAction | 'pay', string> = { check: 'review.check', approve: 'review.decide', pay: 'payment.mark' };

/* ---------- the receipt date rule ---------- */

/** The calendar date (2026-12-04) it is in that time zone at that moment. */
export function dayIn(at: Date, timeZone: string): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(at).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

/** A receipt joins a batch only when it is dated on or after the day the batch was opened. Both dates are "2026-12-04". */
export const dateFits = (receiptDate: string, openedOn: string) => receiptDate >= openedOn;

export const REQUEST_REASON_MAX = 300;
const reason = (min: string) => z.string().transform(cleanText).pipe(z.string().min(4, min).max(REQUEST_REASON_MAX, `Keep it to ${REQUEST_REASON_MAX} characters.`));
/** The Med Ref asking for a receipt to be accepted: one dated before the batch, or a meal that breaks the meal rule. */
export const lateRequestSchema = z.object({ reason: reason('Explain why this receipt should be accepted.') });
/** The request being answered, as the admin's page showed it. */
export const lateAnswerSchema = z.object({ requestId: z.number().int().positive().optional() });
export const lateRejectSchema = z.object({ note: reason('Say why it is not accepted.') });
/** Closing a batch. `cancelRequests` confirms that requests still waiting are cancelled. */
export const batchCloseSchema = z.object({ cancelRequests: z.boolean().default(false) });

/* ---------- working on a batch ---------- */

export const batchActionSchema = z.object({
  action: z.enum(BATCH_ACTIONS),
  note: z.string().trim().max(1000).optional(),
});
/** Paying a batch: one date, method and proof for every receipt. */
export const batchPaySchema = paymentRequestSchema.extend({
  lines: z.array(paymentLineSchema).min(1, 'Choose at least one receipt.').max(BATCH_MAX, `Pay up to ${BATCH_MAX} receipts at a time.`),
});

export const batchListQuerySchema = z.object({
  state: z.enum(['open', 'closed', 'all']).default('open'),
  q: z.string().trim().max(60).optional(),
});

/** "B-2026-000004" or, for a batch made before Med Refs had their own, "B-2026-000004 · Pasig week 3". */
export const batchLabel = (b: { code: string; name: string | null }) => (b.name ? `${b.code} · ${b.name}` : b.code);

const PAST: Record<BatchAction, string> = { check: 'checked', approve: 'approved' };
/** "3 receipts were approved" / "1 receipt was checked". */
export const batchDoneText = (action: BatchAction, n: number) => `${n} receipt${n === 1 ? ' was' : 's were'} ${PAST[action]}`;

export type BatchStep = BatchAction | 'pay';
export const BATCH_STEP_LABEL: Record<BatchStep, string> = { check: 'to check', approve: 'to decide', pay: 'to pay' };
/** "3 to check · 2 to pay": what is waiting for this person in a batch. Empty when nothing is. */
export const batchWaitingText = (w: Partial<Record<BatchStep, number>>) =>
  (Object.entries(w) as [BatchStep, number][]).filter(([, n]) => n > 0).map(([s, n]) => `${n} ${BATCH_STEP_LABEL[s]}`).join(' · ');
