import { describe, expect, it } from 'vitest';
import {
  BATCH_MAX, BULK_MAX, DEFAULT_GRANTS, PERMISSIONS, batchActionSchema, batchCloseSchema, batchDoneText, batchLabel, batchListQuerySchema,
  batchPaySchema, batchWaitingText, canViewBatches, dateFits, dayIn, lateRejectSchema, lateRequestSchema, listQuerySchema, paymentRequestSchema, reportRequestSchema,
} from '../src/index';

const line = (receiptId: number) => ({ receiptId, version: 0, amount: 10, shortReason: null });

describe('the receipt date rule', () => {
  it('takes receipts dated on or after the day the batch was opened, and nothing older', () => {
    expect(dateFits('2026-12-01', '2026-12-01')).toBe(true);
    expect(dateFits('2026-12-02', '2026-12-01')).toBe(true);
    expect(dateFits('2026-11-30', '2026-12-01')).toBe(false);
    expect(dateFits('2025-12-31', '2026-01-01')).toBe(false);
  });
  it('reads the day in the system time zone, not in UTC', () => {
    // 7:30 in the morning in Manila is still the day before in UTC.
    const at = new Date('2026-11-30T23:30:00Z');
    expect(dayIn(at, 'Asia/Manila')).toBe('2026-12-01');
    expect(dayIn(at, 'UTC')).toBe('2026-11-30');
  });
});

describe('who works with batches', () => {
  it('only the two admin roles accept older receipts by default', () => {
    expect(DEFAULT_GRANTS['batch.override']).toEqual(['manager', 'admin']);
    for (const gone of ['batch.manage', 'batch.schedule']) expect(PERMISSIONS.some((p) => p.code === gone)).toBe(false);
  });
  it('every batch is for those who answer requests or act on receipts; a Med Ref sees only their own', () => {
    expect(canViewBatches(new Set(['receipt.create', 'report.generate']))).toBe(false);
    for (const p of ['batch.override', 'review.check', 'review.decide', 'payment.mark']) expect(canViewBatches(new Set([p]))).toBe(true);
    expect(canViewBatches((c: string) => c === 'review.check')).toBe(true);
  });
});

describe('asking for an older receipt', () => {
  it('needs an explanation a person can read, up to 300 characters', () => {
    expect(lateRequestSchema.safeParse({ reason: 'The store gave the invoice late.' }).success).toBe(true);
    for (const reason of ['', 'ok', '     ', '​​​​​']) expect(lateRequestSchema.safeParse({ reason }).success).toBe(false);
    expect(lateRequestSchema.safeParse({ reason: 'x'.repeat(301) }).success).toBe(false);
    expect(lateRequestSchema.safeParse({}).success).toBe(false);
  });
  it('turning it down needs a reason too', () => {
    expect(lateRejectSchema.safeParse({ note: 'Too old to claim.' }).success).toBe(true);
    expect(lateRejectSchema.safeParse({ note: '' }).success).toBe(false);
  });
  it('closing does not cancel waiting requests unless it is confirmed', () => {
    expect(batchCloseSchema.parse({}).cancelRequests).toBe(false);
    expect(batchCloseSchema.parse({ cancelRequests: true }).cancelRequests).toBe(true);
  });
});

describe('working on a batch', () => {
  it('only checking and approving run on a whole batch (paying has its own form)', () => {
    expect(batchActionSchema.safeParse({ action: 'check' }).success).toBe(true);
    expect(batchActionSchema.safeParse({ action: 'approve', note: 'ok' }).success).toBe(true);
    for (const action of ['pay', 'disapprove', 'return', 'submit']) expect(batchActionSchema.safeParse({ action }).success).toBe(false);
  });
  it('a batch can be paid in one go, past the limit of the plain payment form', () => {
    const many = Array.from({ length: BULK_MAX + 1 }, (_, i) => line(i + 1));
    const base = { method: 'Cash', paidOn: '2026-11-01' };
    expect(paymentRequestSchema.safeParse({ ...base, lines: many }).success).toBe(false);
    expect(batchPaySchema.safeParse({ ...base, lines: many }).success).toBe(true);
    expect(batchPaySchema.safeParse({ ...base, lines: Array.from({ length: BATCH_MAX + 1 }, (_, i) => line(i + 1)) }).success).toBe(false);
    expect(batchPaySchema.safeParse({ ...base, paidOn: '2026-02-31', lines: [line(1)] }).success).toBe(false);
  });
  it('lists open batches unless asked otherwise', () => {
    expect(batchListQuerySchema.parse({}).state).toBe('open');
    expect(batchListQuerySchema.safeParse({ state: 'deleted' }).success).toBe(false);
  });
  it('lists and reports can be limited to one batch', () => {
    expect(listQuerySchema.parse({ batchId: '4' }).batchId).toBe(4);
    expect(listQuerySchema.safeParse({ batchId: 'x' }).success).toBe(false);
    expect(reportRequestSchema.parse({ from: '2026-11-01', to: '2026-11-30', format: 'pdf', batchId: 4 }).batchId).toBe(4);
    expect(reportRequestSchema.parse({ from: '2026-11-01', to: '2026-11-30', format: 'pdf' }).batchId).toBeUndefined();
  });
});

describe('batch wording', () => {
  it('names a batch by its code, and its name when it has one', () => {
    expect(batchLabel({ code: 'B-2026-000004', name: null })).toBe('B-2026-000004');
    expect(batchLabel({ code: 'B-2026-000004', name: 'Pasig week 3' })).toBe('B-2026-000004 · Pasig week 3');
  });
  it('counts what was done in plain words', () => {
    expect(batchDoneText('check', 1)).toBe('1 receipt was checked');
    expect(batchDoneText('approve', 3)).toBe('3 receipts were approved');
  });
  it('says what is waiting, leaving out steps with nothing', () => {
    expect(batchWaitingText({ check: 3, pay: 0, approve: 2 })).toBe('3 to check · 2 to decide');
    expect(batchWaitingText({ pay: 0 })).toBe('');
    expect(BATCH_MAX).toBe(300);
  });
});
