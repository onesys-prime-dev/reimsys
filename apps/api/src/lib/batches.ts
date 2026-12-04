import { Prisma, type Batch } from '@prisma/client';
import { BATCH_MAX, batchLabel, dateFits, dayIn } from '@reimsys/shared';
import { prisma, type Tx } from '../db.js';
import { getSettings } from './appSettings.js';
import { conflict } from './errors.js';
import { nextBatchCode } from './sequence.js';

/**
 * Each Med Ref's own batch (docs/PLAN.md, "Med Ref's own batch"). They open it, what they submit joins it, closing it tells Accounting
 * to reimburse. A receipt dated before the day the batch was opened needs an admin to accept it.
 */

type Client = Tx | typeof prisma;

/** Today's date where the system is (Settings), not in UTC. */
export const today = () => dayIn(new Date(), getSettings().emailTimeZone);
export const isoDate = (d: Date) => d.toISOString().slice(0, 10);

export const openBatchOf = (userId: number, client: Client = prisma) => client.batch.findUnique({ where: { openOwnerId: userId } });

/** Opens a batch for this person. The unique `openOwnerId` refuses a second open one, whatever arrives at the same moment. */
export async function openBatch(tx: Tx, userId: number) {
  return tx.batch.create({ data: { code: await nextBatchCode(tx), createdById: userId, ownerId: userId, openOwnerId: userId, openedOn: new Date(`${today()}T00:00:00Z`) } });
}
export const isAlreadyOpen = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

export interface PlaceReceipt { encoderId: number; batchId: number | null; wantBatchId: number | null; receiptDate: Date; dateRuleExempt: boolean; batchLateAt: Date | null }

export interface Place {
  /** The batch the receipt is in or would join. Null: submitting opens a new one. */
  batch: Batch | null;
  /** Already in it (a returned receipt): submitting changes nothing about the batch. */
  stays: boolean;
  /** Withdrawn from it, with the same date and amount: it goes back, even if that batch has closed since. */
  returning: boolean;
  /** The first receipt date accepted without an admin. Null for a batch made before Med Refs had their own. */
  openedOn: string | null;
  /** Its date is before that, so it cannot be submitted without an admin accepting it. */
  blocked: boolean;
}

/** Where a receipt goes when it is submitted, and whether its date allows that. */
export async function placeOf(r: PlaceReceipt, client: Client = prisma): Promise<Place> {
  let batch: Batch | null = null, stays = false, returning = false;
  if (r.batchId) { batch = await client.batch.findUnique({ where: { id: r.batchId } }); stays = !!batch; }
  if (!batch && r.wantBatchId) { batch = await client.batch.findUnique({ where: { id: r.wantBatchId } }); returning = !!batch; }
  if (!batch) batch = await openBatchOf(r.encoderId, client);
  // With no batch yet, submitting opens one today, so today is the first date it will take.
  const openedOn = batch ? (batch.openedOn ? isoDate(batch.openedOn) : null) : today();
  // Not blocked: already accepted by an admin (batchLateAt), saved before the rule existed (dateRuleExempt), or going back where it was.
  const blocked = !returning && !r.batchLateAt && !r.dateRuleExempt && openedOn !== null && !dateFits(isoDate(r.receiptDate), openedOn);
  return { batch, stays, returning, openedOn, blocked };
}

/** "Dec 1, 2026" */
export const fmtDay = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' });

export const dateBlocked = (receiptDate: Date, place: Place) => conflict(
  place.batch
    ? `This receipt is dated ${fmtDay(isoDate(receiptDate))}, before batch ${place.batch.code} was opened (${fmtDay(place.openedOn!)}). Ask for it to be accepted, with your reason.`
    : `This receipt is dated ${fmtDay(isoDate(receiptDate))}. A batch opened today takes receipts from today only. Open a batch, then ask for this one to be accepted.`,
  'BATCH_DATE',
);

/**
 * Run inside the transaction that submits the receipt: refuses a date the batch does not take, opens a batch when there is none, and
 * returns what to write on the receipt. The batch row is locked, so a receipt never slips into a batch that is being closed.
 */
export async function joinOnSubmit(tx: Tx, r: PlaceReceipt): Promise<{ data: { batchId?: number; wantBatchId?: null }; opened: Batch | null; joined: Batch | null }> {
  const place = await placeOf(r, tx);
  if (place.blocked) throw dateBlocked(r.receiptDate, place);
  if (place.stays) return { data: {}, opened: null, joined: null };
  let batch = place.batch;
  let opened: Batch | null = null;
  if (!batch) batch = opened = await openBatch(tx, r.encoderId);
  else if (!place.returning) {
    const held = await tx.batch.updateMany({ where: { id: batch.id, closedAt: null }, data: { updatedAt: new Date() } });
    if (!held.count) throw conflict(`Batch ${batchLabel(batch)} was just closed. Nothing was submitted. Submit again to use a new batch.`, 'BATCH_CHANGED');
  }
  if (!place.returning && (await tx.receipt.count({ where: { batchId: batch.id } })) >= BATCH_MAX) {
    throw conflict(`Batch ${batch.code} is full (${BATCH_MAX} receipts). Close it, then submit again.`, 'BATCH_FULL');
  }
  return { data: { batchId: batch.id, wantBatchId: null }, opened, joined: batch };
}

/** When an approved receipt could first be paid: when it was approved, or later when its batch was closed. */
export const payableSince = (approvedAt: Date, batch: { closedAt: Date | null } | null) => (batch?.closedAt && batch.closedAt > approvedAt ? batch.closedAt : approvedAt);
/** Whether Accounting has to wait: a receipt in a batch that is still open cannot be paid. */
export const waitsForClose = (batch: { closedAt: Date | null } | null | undefined) => !!batch && !batch.closedAt;
/** Receipts that are not held back by an open batch. */
export const payableBatch: Prisma.ReceiptWhereInput = { OR: [{ batchId: null }, { batch: { closedAt: { not: null } } }] };
