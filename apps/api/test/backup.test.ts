import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
// @ts-expect-error a plain script without type declarations
import { pruneBackups } from '../../../scripts/backup-lib.mjs';

describe('old backups', () => {
  let dir = '';
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
  const make = (names: string[]) => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reimsys-prune-'));
    for (const n of names) fs.mkdirSync(path.join(dir, n));
  };
  const days = (n: number) => Array.from({ length: n }, (_, i) => `202611${String(i + 1).padStart(2, '0')}-020000`);

  it('keeps the newest ones and deletes the older ones', () => {
    make(days(17));
    expect(pruneBackups(dir, 14)).toEqual(days(3));
    expect(fs.readdirSync(dir).sort()).toEqual(days(17).slice(3));
  });
  it('leaves everything that is not a backup', () => {
    make([...days(3), 'photos', 'dddddddd-dddddd', '20261101']);
    pruneBackups(dir, 1);
    expect(fs.readdirSync(dir).sort()).toEqual(['20261101', '20261103-020000', 'dddddddd-dddddd', 'photos']);
  });
  it('deletes nothing while there are not more than it keeps', () => {
    make(days(14));
    expect(pruneBackups(dir, 14)).toEqual([]);
  });
});
