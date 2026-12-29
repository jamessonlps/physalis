import { BACKUP_ERROR_CODES, BackupManifest } from '@physalis/contracts';
import type { BackupKind } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import {
  backupFileName,
  DEFAULT_RETENTION,
  manifestNameOf,
  parseBackupFileName,
  parseBackupManifest,
  parseBackupManifestJson,
  selectBackupsToDelete,
  serializeBackupManifest,
} from './index.ts';

const MANIFEST = {
  formatVersion: 1,
  kind: 'daily',
  createdAt: '2026-11-10T03:00:00.000Z',
  fileName: 'physalis-daily-20261110T030000Z-a1b2.phsbk',
  sizeBytes: 1_234_567,
  sha256: 'a'.repeat(64),
  keyId: '0badcafe',
  postgres: { serverVersion: '18.4', pgDumpVersion: 'pg_dump (PostgreSQL) 18.4' },
  lastMigration: { hash: 'b'.repeat(64), createdAt: 1_793_000_000_000 },
  counts: { tasks: 120, workspaces: 2, activity: 0 },
};

describe('manifest', () => {
  it('accepts the full manifest, and the round trip through JSON is equal', () => {
    expect(parseBackupManifest(MANIFEST)).toEqual(MANIFEST);
    const text = serializeBackupManifest(BackupManifest.parse(MANIFEST));
    expect(text.endsWith('\n')).toBe(true);
    expect(parseBackupManifestJson(text)).toEqual(MANIFEST);
  });

  it('[backup:invalid-manifest] an extra field, a missing field and a wrong type are refused', () => {
    const missing = Object.fromEntries(Object.entries(MANIFEST).filter(([field]) => field !== 'counts'));
    const invalid: unknown[] = [
      { ...MANIFEST, extra: true },
      { ...MANIFEST, postgres: { ...MANIFEST.postgres, host: 'db' } },
      { ...MANIFEST, lastMigration: { ...MANIFEST.lastMigration, name: '0001' } },
      missing,
      { ...MANIFEST, postgres: { serverVersion: '18.4' } },
      { ...MANIFEST, sizeBytes: '1234567' },
      { ...MANIFEST, sizeBytes: -1 },
      { ...MANIFEST, sizeBytes: 1.5 },
      { ...MANIFEST, formatVersion: 2 },
      { ...MANIFEST, kind: 'weekly' },
      { ...MANIFEST, createdAt: '2026-11-10T00:00:00-03:00' },
      { ...MANIFEST, createdAt: '10/11/2026' },
      { ...MANIFEST, fileName: 'backup.dump' },
      { ...MANIFEST, sha256: 'A'.repeat(64) },
      { ...MANIFEST, keyId: 'xyz' },
      { ...MANIFEST, lastMigration: { hash: 'b'.repeat(64), createdAt: '1793000000000' } },
      { ...MANIFEST, counts: { tasks: -1 } },
      { ...MANIFEST, counts: { tasks: '3' } },
      { ...MANIFEST, counts: [] },
      null,
      'manifesto',
    ];
    for (const value of invalid) {
      expect(() => parseBackupManifest(value), JSON.stringify(value)).toThrow(expect.objectContaining({ code: 'invalid_manifest' }));
    }
    for (const text of ['{', '', 'null', JSON.stringify({ ...MANIFEST, extra: 1 })]) {
      expect(() => parseBackupManifestJson(text)).toThrow(expect.objectContaining({ code: 'invalid_manifest' }));
    }
  });

  it('the backup error codes are the expected ones, without repetition', () => {
    expect(new Set(BACKUP_ERROR_CODES).size).toBe(BACKUP_ERROR_CODES.length);
    expect(BACKUP_ERROR_CODES).toEqual(
      expect.arrayContaining(['invalid_credentials', 'access_denied', 'rename_busy', 'wrong_key', 'tampered_file', 'master_key_unreadable']),
    );
  });
});

describe('names', () => {
  it('[backup:strict-name] reads only the pattern physalis-<kind>-<AAAAMMDDTHHMMSSZ>-<4 hex>.phsbk', () => {
    expect(parseBackupFileName('physalis-pre_migration-20261110T235959Z-00ff.phsbk')).toEqual({
      fileName: 'physalis-pre_migration-20261110T235959Z-00ff.phsbk',
      kind: 'pre_migration',
      createdAt: new Date('2026-11-10T23:59:59Z'),
      suffix: '00ff',
      manifestName: 'physalis-pre_migration-20261110T235959Z-00ff.json',
    });
    expect(parseBackupFileName('physalis-manual-20240229T000000Z-abcd.phsbk')?.kind).toBe('manual');
    for (const name of [
      'physalis-daily-20261110T030000Z-a1b2.json',
      'physalis-daily-20261110T030000Z-a1b2.phsbk.partial',
      'physalis-daily-20261110T030000Z-A1B2.phsbk',
      'physalis-daily-20261110T030000Z-a1b.phsbk',
      'physalis-daily-20261110T030000Z-a1b2c.phsbk',
      'physalis-weekly-20261110T030000Z-a1b2.phsbk',
      'Jamespace-daily-20261110T030000Z-a1b2.phsbk',
      'physalis-daily-20261110T030000-a1b2.phsbk',
      'physalis-daily-2026-11-10T030000Z-a1b2.phsbk',
      'physalis-daily-20261310T030000Z-a1b2.phsbk',
      'physalis-daily-20260231T030000Z-a1b2.phsbk',
      'physalis-daily-20261110T250000Z-a1b2.phsbk',
      'physalis-daily-20261110T036000Z-a1b2.phsbk',
      'folder/physalis-daily-20261110T030000Z-a1b2.phsbk',
      ' physalis-daily-20261110T030000Z-a1b2.phsbk',
      'physalis-daily-20261110T030000Z-a1b2.phsbk\n',
      '',
    ]) {
      expect(parseBackupFileName(name), name).toBeUndefined();
    }
  });

  it('builds the name of a new backup and the name of its manifest next to it', () => {
    const date = new Date('2026-11-10T03:04:05.678Z');
    expect(backupFileName('daily', date, 'beef')).toBe('physalis-daily-20261110T030405Z-beef.phsbk');
    const random = backupFileName('manual', date);
    expect(parseBackupFileName(random)).toMatchObject({ kind: 'manual', createdAt: new Date('2026-11-10T03:04:05Z') });
    expect(manifestNameOf(random)).toMatch(/^physalis-manual-20261110T030405Z-[0-9a-f]{4}\.json$/);
    expect(() => backupFileName('daily', date, 'BEEF')).toThrow(RangeError);
    expect(() => backupFileName('daily', new Date('+012026-01-01T00:00:00Z'), 'beef')).toThrow(RangeError);
  });
});

function name(kind: BackupKind, day: number, hour = 3, suffix = 'a1b2'): string {
  return `physalis-${kind}-202611${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}0000Z-${suffix}.phsbk`;
}

describe('retention', () => {
  it('[backup:retention-by-type] keeps 30 daily, 10 pre-migration and 10 manual, and deletes the rest, always with the manifest', () => {
    expect(DEFAULT_RETENTION).toEqual({ daily: 30, pre_migration: 10, manual: 10 });
    const daily = Array.from({ length: 33 }, (_, index) => name('daily', 1 + (index % 28), index < 28 ? 3 : 4));
    const preMigration = Array.from({ length: 12 }, (_, index) => name('pre_migration', index + 1));
    const manual = Array.from({ length: 10 }, (_, index) => name('manual', index + 1));
    const files = [...daily, ...preMigration, ...manual, ...daily.map(manifestNameOf), 'notes.txt', 'physalis-daily-x.phsbk'];
    const doomed = selectBackupsToDelete(files);

    const expectedDaily = [name('daily', 1), name('daily', 1, 4), name('daily', 2)];
    const expectedPre = [name('pre_migration', 2), name('pre_migration', 1)];
    const expected = [...expectedDaily, ...expectedPre].flatMap((file) => [file, manifestNameOf(file)]);
    expect([...doomed].sort()).toEqual([...expected].sort());
    expect(doomed).toContain(manifestNameOf(name('pre_migration', 1)));
    expect(doomed).not.toContain('notes.txt');

    expect(selectBackupsToDelete(files, { daily: 31, pre_migration: 11, manual: 2 })).toEqual(
      expect.arrayContaining([name('daily', 1), name('pre_migration', 1), name('manual', 1), manifestNameOf(name('manual', 8))]),
    );
    expect(selectBackupsToDelete(files, { daily: 31, pre_migration: 11, manual: 2 })).toHaveLength((2 + 1 + 8) * 2);
  });

  it('[backup:retention-never-deletes-newest] with a limit of 1, only the newest of each kind is left; names outside the pattern are never picked', () => {
    const files = [
      name('daily', 5),
      name('daily', 5, 3, 'ffff'),
      name('daily', 9),
      name('manual', 1),
      name('pre_migration', 2),
      name('pre_migration', 1),
      'physalis-daily-20991231T000000Z-a1b2.phsbk.partial',
      'physalis-daily-20991231T000000Z-a1b2.json',
      'PHYSALIS-daily-20991231T000000Z-a1b2.phsbk',
    ];
    const doomed = selectBackupsToDelete(files, { daily: 1, pre_migration: 1, manual: 1 });
    expect(doomed).not.toContain(name('daily', 9));
    expect(doomed).not.toContain(name('manual', 1));
    expect(doomed).not.toContain(name('pre_migration', 2));
    expect([...doomed].sort()).toEqual(
      [name('daily', 5), name('daily', 5, 3, 'ffff'), name('pre_migration', 1)].flatMap((file) => [file, manifestNameOf(file)]).sort(),
    );
    expect(selectBackupsToDelete([name('daily', 1), name('manual', 1), name('daily', 1)])).toEqual([]);
    expect(selectBackupsToDelete([name('daily', 1, 3, '0001'), name('daily', 1, 3, '0002')], { ...DEFAULT_RETENTION, daily: 1 })).toEqual([
      name('daily', 1, 3, '0001'),
      manifestNameOf(name('daily', 1, 3, '0001')),
    ]);
  });

  it('refuses a limit that would delete the newest', () => {
    for (const daily of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => selectBackupsToDelete([name('daily', 1)], { ...DEFAULT_RETENTION, daily })).toThrow(RangeError);
    }
  });
});
