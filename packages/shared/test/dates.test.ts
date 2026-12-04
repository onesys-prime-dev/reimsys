import { describe, expect, it } from 'vitest';
import { isRealDay, listQuerySchema, receiptProblems, reportRequestSchema } from '../src/index';

describe('dates that are not on the calendar', () => {
  it('knows which days exist', () => {
    for (const s of ['2026-01-31', '2024-02-29', '2026-12-31']) expect(isRealDay(s)).toBe(true);
    for (const s of ['2026-02-29', '2026-02-30', '2026-04-31', '2026-13-01', '2026-00-10', '2026-1-5', 'today', '']) expect(isRealDay(s)).toBe(false);
  });
  it('refuses them on a receipt instead of moving them into the next month', () => {
    expect(receiptProblems({ receiptDate: '2025-02-30' }).receiptDate).toBe('Enter a valid date.');
    expect(receiptProblems({ receiptDate: '2025-02-28' }).receiptDate).toBeUndefined();
  });
  it('refuses them in the list and report filters', () => {
    expect(listQuerySchema.safeParse({ from: '2026-04-31' }).success).toBe(false);
    expect(reportRequestSchema.safeParse({ from: '2026-02-01', to: '2026-02-30', format: 'csv' }).success).toBe(false);
  });
});
