import { describe, expect, it } from 'vitest';
import { backupFileName, buildSnapshot, snapshotCounts } from './backup';
import { Category } from './models';

describe('backup', () => {
  const cats = [
    { id: 'a', is_system: true, name: 'Advertising' },
    { id: 'b', is_system: false, name: 'Workshop supplies' },
  ] as Category[];

  it('keeps only the owner’s own categories', () => {
    const s = buildSnapshot(
      { categories: cats, accounts: [] },
      'biz',
      new Date('2026-11-06T12:00:00Z'),
    );
    expect(s.tables.categories?.map((c) => c.id)).toEqual(['b']);
    expect(s.exported_at).toBe('2026-11-06T12:00:00.000Z');
    expect(snapshotCounts(s)).toEqual({ categories: 1, accounts: 0 });
  });

  it('names the file after the business and date', () => {
    expect(backupFileName('TRTS LLC', new Date('2026-11-06T12:00:00Z'))).toBe(
      'TRTS-LLC-backup-2026-11-06.json',
    );
    expect(backupFileName('', new Date('2026-11-06T12:00:00Z'))).toBe(
      'Ledgerline-backup-2026-11-06.json',
    );
  });
});
