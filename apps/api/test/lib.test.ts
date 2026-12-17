import { describe, expect, it } from 'vitest';
import { changePasswordSchema } from '@reimsys/shared';
import { temporaryPassword } from '../src/lib/password';
import { toCsv } from '../src/lib/reports';
import { formatNumber } from '../src/lib/sequence';
import { sniff } from '../src/lib/storage';

const pad = (...b: number[]) => Buffer.from([...b, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);

describe('file type detection', () => {
  it('recognises real images and PDFs from their first bytes', () => {
    expect(sniff(pad(0xff, 0xd8, 0xff, 0xe0))?.mime).toBe('image/jpeg');
    expect(sniff(pad(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))?.mime).toBe('image/png');
    expect(sniff(Buffer.from('%PDF-1.7 and more content'))?.mime).toBe('application/pdf');
    expect(sniff(Buffer.concat([Buffer.from('RIFF'), Buffer.from([0, 0, 0, 0]), Buffer.from('WEBPVP8 ')]))?.mime).toBe('image/webp');
    expect(sniff(Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypheic'), Buffer.from([0, 0, 0, 0])]))?.mime).toBe('image/heic');
  });

  it('rejects scripts, text and executables pretending to be images', () => {
    expect(sniff(Buffer.from('<script>alert(1)</script>   '))).toBeNull();
    expect(sniff(Buffer.from('plain text pretending to be a photo'))).toBeNull();
    expect(sniff(Buffer.from([0x4d, 0x5a, 0x90, 0, 3, 0, 0, 0, 4, 0, 0, 0, 0xff]))).toBeNull();
    expect(sniff(Buffer.alloc(4))).toBeNull();
  });
});

describe('csv output', () => {
  it('quotes commas, quotes and newlines and starts with a BOM for Excel', () => {
    const out = toCsv([['a', 'b,c', 'd"e', 'f\ng'], [1, 2.5, '', 'x']]);
    expect(out.startsWith('﻿')).toBe(true);
    expect(out).toContain('a,"b,c","d""e","f\ng"');
    expect(out).toContain('1,2.5,,x');
  });
});

describe('numbering', () => {
  it('formats receipt and document numbers with the year and six digits', () => {
    expect(formatNumber('RC', 7, 2026)).toBe('RC-2026-000007');
    expect(formatNumber('REIM', 123456, 2026)).toBe('REIM-2026-123456');
  });
});

describe('temporary passwords', () => {
  it('always satisfy the password policy and are not repeated', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const p = temporaryPassword();
      seen.add(p);
      expect(changePasswordSchema.safeParse({ currentPassword: 'x', newPassword: p }).success).toBe(true);
    }
    expect(seen.size).toBe(200);
  });
});

import { isSameOrigin } from '../src/middleware/security';
describe('cross-site protection', () => {
  it('accepts a page that talks to the address it was loaded from', () => {
    expect(isSameOrigin('http://127.0.0.1:4000', '127.0.0.1:4000')).toBe(true);
    expect(isSameOrigin('http://192.168.1.77:4000', '192.168.1.77:4000')).toBe(true);
    expect(isSameOrigin('https://reimsys.example.com', 'reimsys.example.com')).toBe(true);
  });
  it('refuses another website pretending to be a page of ours', () => {
    expect(isSameOrigin('https://evil.example.org', 'localhost:4000')).toBe(false);
    expect(isSameOrigin('http://localhost:4001', 'localhost:4000')).toBe(false);
    expect(isSameOrigin('http://localhost:4000.evil.org', 'localhost:4000')).toBe(false);
    expect(isSameOrigin('not a url', 'localhost:4000')).toBe(false);
    expect(isSameOrigin('http://localhost:4000', undefined)).toBe(false);
  });
});

import { neutraliseFormula, toCsv as csvOf } from '../src/lib/reports';

describe('spreadsheet formulas in exports', () => {
  it('turns anything that looks like a formula into plain text', () => {
    for (const s of ['=HYPERLINK("http://evil","x")', '+cmd|\' /C calc\'!A0', '-2+3', '@SUM(1,1)', '\t=1+1', '\r=1']) expect(neutraliseFormula(s), s).toBe("'" + s);
  });
  it('leaves ordinary text and real numbers alone', () => {
    expect(neutraliseFormula('Mercury Drug - Mandaue')).toBe('Mercury Drug - Mandaue');
    expect(neutraliseFormula('2026-10-12')).toBe('2026-10-12');
    expect(neutraliseFormula(-12.5)).toBe(-12.5);
    expect(neutraliseFormula(null)).toBe('');
  });
  it('applies to every cell of a CSV, and still quotes properly', () => {
    const out = csvOf([['=1+1', 'a,b', 'ok', 5]]);
    expect(out).toContain("'=1+1,\"a,b\",ok,5");
  });
});

describe('export preview', () => {
  const head = ['Reference', 'Amount (PHP)', 'Vendor'];
  const data = Array.from({ length: 25 }, (_, i) => [`R-${i}`, 0.1, 'Shop']);
  it('counts and adds up what the file holds, and shows only the first rows', async () => {
    const { sheetPreview } = await import('../src/lib/exportPreview');
    const p = sheetPreview({ format: 'xlsx', filename: 'a.xlsx', head, data, found: 25, cap: 20000, show: ['Reference', 'Amount (PHP)'], total: { column: 'Amount (PHP)', label: 'Total' } });
    expect(p.format).toBe('XLSX');
    expect(p.count).toBe(25);
    expect(p.total).toBe(2.5);
    expect(p.rows).toHaveLength(10);
    expect(p.rows[0]).toEqual(['R-0', 0.1]);
    expect(p.columnCount).toBe(3);
    expect(p.capped).toBe(false);
  });
  it('says so when the file is cut short, and copes with a missing column or no rows', async () => {
    const { sheetPreview } = await import('../src/lib/exportPreview');
    const cut = sheetPreview({ format: 'csv', filename: 'a.csv', head, data: data.slice(0, 5), found: 30, cap: 5, show: ['Vendor', 'Not a column'] });
    expect(cut.capped).toBe(true);
    expect(cut.columns).toEqual(['Vendor']);
    expect(cut.total).toBeNull();
    const none = sheetPreview({ format: 'csv', filename: 'a.csv', head, data: [], found: 0, cap: 5, show: ['Reference'], total: { column: 'Amount (PHP)', label: 'Total' } });
    expect(none.count).toBe(0);
    expect(none.total).toBe(0);
    expect(none.rows).toEqual([]);
  });
});
