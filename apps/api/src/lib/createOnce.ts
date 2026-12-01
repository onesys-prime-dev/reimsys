import crypto from 'node:crypto';
import { z } from 'zod';
import { prisma, type Tx } from '../db.js';
import { receiptInclude } from './receipts.js';
import type { Prisma } from '@prisma/client';

/**
 * The request that creates a receipt may be sent again: the answer to the first one can be lost (a dropped connection, a restart). The page sends a key of
 * its own with it, and the same person's same key gives back the receipt made the first time instead of making another. The key is remembered as a row of
 * the `sequence` table (key to receipt id), whose unique key also decides between two copies arriving at the same moment.
 */
export const requestKeySchema = z.object({ requestKey: z.string().regex(/^[a-f0-9]{32}$/, 'Not a request key.').optional() });

type Made = Prisma.ReceiptGetPayload<{ include: typeof receiptInclude }>;

const claimName = (userId: number, key: string) => `rq:${crypto.createHash('sha256').update(`${userId}:${key}`).digest('hex').slice(0, 36)}`;

export async function createOnce(userId: number, key: string | undefined, make: (tx: Tx) => Promise<Made>): Promise<{ receipt: Made; again: boolean }> {
  if (!key) return { receipt: await prisma.$transaction(make), again: false };
  const claim = claimName(userId, key);
  const earlier = async () => {
    const row = await prisma.sequence.findUnique({ where: { key: claim } });
    if (!row) return null;
    const receipt = await prisma.receipt.findFirst({ where: { id: row.value, encoderId: userId }, include: receiptInclude });
    // The draft made the first time has been deleted since: the key is free again. (Matched on the value, so a newer claim is never removed.)
    if (!receipt) await prisma.sequence.deleteMany({ where: { key: claim, value: row.value } });
    return receipt;
  };
  const found = await earlier();
  if (found) return { receipt: found, again: true };
  try {
    const receipt = await prisma.$transaction(async (tx) => {
      const r = await make(tx);
      await tx.sequence.create({ data: { key: claim, value: r.id } });
      return r;
    });
    return { receipt, again: false };
  } catch (e) {
    // Another copy of the same request got there first; this one was undone as a whole, its receipt number included.
    const first = (e as { code?: string }).code === 'P2002' ? await earlier() : null;
    if (first) return { receipt: first, again: true };
    throw e;
  }
}
