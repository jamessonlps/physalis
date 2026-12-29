import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  ATTACHMENT_MAX_BYTES,
  BACKUP_ERROR_CODES,
  BACKUP_OBJECTS_MAX,
  BackupDestinationView,
  BackupFolderListing,
  BackupFolderPath,
  BackupManifest,
  UpdateBackupDestinationInput,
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
  counts: { tasks: 120 },
};

function entry(sizeBytes = 10): { key: string; sizeBytes: number } {
  return { key: `${randomUUID()}/${randomUUID()}`, sizeBytes };
}

function sorted(count: number): { key: string; sizeBytes: number }[] {
  return Array.from({ length: count }, () => entry()).sort((a, b) => (a.key < b.key ? -1 : 1));
}

function orderedPair(): [{ key: string; sizeBytes: number }, { key: string; sizeBytes: number }] {
  const [first, second] = [entry(), entry()].sort((a, b) => (a.key < b.key ? -1 : 1));
  return [first ?? entry(), second ?? entry()];
}

describe('backup manifest', () => {
  it('[contracts:manifest-with-objects] accepts objects and the old manifest without the field', () => {
    expect(BackupManifest.safeParse(MANIFEST).success).toBe(true);
    expect(BackupManifest.parse(MANIFEST)).not.toHaveProperty('objects');
    expect(BackupManifest.parse({ ...MANIFEST, objects: [] }).objects).toEqual([]);
    const objects = [...sorted(2), entry(ATTACHMENT_MAX_BYTES)].sort((a, b) => (a.key < b.key ? -1 : 1));
    expect(BackupManifest.parse({ ...MANIFEST, objects }).objects).toEqual(objects);
  });

  it('[contracts:manifest-with-objects] refuses a repeated key, sha256 on the item, an extra field and a key outside the format', () => {
    const [first, second] = orderedPair();
    const good = [first, second];
    const cases: Record<string, unknown> = {
      'repeated key': [first, first],
      'out of order': [second, first],
      'sha256 no item': [{ ...first, sha256: 'c'.repeat(64) }],
      'one more field': [{ ...first, name: 'a.pdf' }],
      'key without file': [{ ...first, key: randomUUID() }],
      'key with uppercase': [{ ...first, key: first.key.toUpperCase() }],
      'key with path': [{ ...first, key: `../${first.key}` }],
      'zero size': [{ ...first, sizeBytes: 0 }],
      'size above the limit': [{ ...first, sizeBytes: ATTACHMENT_MAX_BYTES + 1 }],
      'fractional size': [{ ...first, sizeBytes: 1.5 }],
      'not a list': { [first.key]: 1 },
    };
    expect(BackupManifest.safeParse({ ...MANIFEST, objects: good }).success).toBe(true);
    for (const [label, objects] of Object.entries(cases)) {
      expect(BackupManifest.safeParse({ ...MANIFEST, objects }).success, label).toBe(false);
    }
    const duplicate = BackupManifest.safeParse({ ...MANIFEST, objects: [first, first] });
    expect(duplicate.success ? [] : duplicate.error.issues.map((issue) => issue.message)).toEqual(['duplicate key']);
    const unordered = BackupManifest.safeParse({ ...MANIFEST, objects: [second, first] });
    expect(unordered.success ? [] : unordered.error.issues.map((issue) => issue.message)).toEqual(['out of order']);
  });

  it('the index goes up to the cap and above it the manifest is refused', () => {
    const base = Array.from({ length: BACKUP_OBJECTS_MAX }, (_, index) => ({
      key: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}/00000000-0000-4000-8000-000000000000`,
      sizeBytes: 1,
    }));
    expect(BackupManifest.safeParse({ ...MANIFEST, objects: base }).success).toBe(true);
    const extra = { key: '00000000-0000-4000-8000-999999999999/00000000-0000-4000-8000-000000000000', sizeBytes: 1 };
    expect(BackupManifest.safeParse({ ...MANIFEST, objects: [...base, extra] }).success).toBe(false);
  });

  it('the attachments storage code is a backup code', () => {
    expect(BACKUP_ERROR_CODES).toContain('objects_storage_unavailable');
  });
});

describe('[contracts:backup-folder] the backup folder path', () => {
  it('[contracts:backup-folder] accepts the empty path (the root), one segment, segments with space and accents, and exactly 200 characters', () => {
    for (const path of ['', 'a', 'a/b', 'Physalis backups/2026', 'café/ç', 'x'.repeat(200), '.hidden/inside']) {
      expect(BackupFolderPath.safeParse(path), path).toEqual({ success: true, data: path });
    }
  });

  it('[contracts:backup-folder] refuses .., ., a slash at the start or at the end, a double slash, \\, \\0, control characters and more than 200 characters', () => {
    for (const path of ['..', 'a/..', '../a', 'a/../b', '.', 'a/./b', '/a', '/', 'a/', 'a//b', 'a\\b', '\\a', 'a\u0000b', 'a\nb', 'x'.repeat(201)]) {
      expect(BackupFolderPath.safeParse(path).success, JSON.stringify(path)).toBe(false);
    }
  });

  it('[contracts:backup-folder] normalizes to NFC before checking the size', () => {
    const decomposed = 'e\u0301'.repeat(100);
    expect(decomposed.length).toBe(200);
    expect(BackupFolderPath.parse(decomposed)).toBe('é'.repeat(100));
    expect(BackupFolderPath.safeParse('e\u0301'.repeat(101)).success).toBe(true);
    expect(BackupFolderPath.safeParse(`${'e\u0301'.repeat(100)}${'x'.repeat(101)}`).success).toBe(false);
  });

  it('[contracts:backup-folder] the folder PUT accepts the old body, without path, as the root; the invalid path points at the path field', () => {
    expect(UpdateBackupDestinationInput.parse({ kind: 'folder' })).toEqual({ kind: 'folder', path: '' });
    expect(UpdateBackupDestinationInput.parse({ kind: 'folder', path: 'a/b' })).toEqual({ kind: 'folder', path: 'a/b' });
    const refused = UpdateBackupDestinationInput.safeParse({ kind: 'folder', path: '../outside' });
    expect(refused.success).toBe(false);
    expect(refused.error?.issues.map((issue) => issue.path)).toEqual([['path']]);
  });

  it('[contracts:backup-folder] the folder view requires path and rootLabel (null without a mounted root); the listing caps the entries', () => {
    expect(BackupDestinationView.safeParse({ kind: 'folder', path: '', rootLabel: null }).success).toBe(true);
    expect(BackupDestinationView.safeParse({ kind: 'folder', path: 'a', rootLabel: '/Users/me/Physalis/backups' }).success).toBe(true);
    expect(BackupDestinationView.safeParse({ kind: 'folder' }).success).toBe(false);
    expect(BackupDestinationView.safeParse({ kind: 'folder', path: '/a', rootLabel: null }).success).toBe(false);
    const entries = Array.from({ length: 501 }, (_, index) => ({ name: `p${String(index)}`, path: `p${String(index)}` }));
    expect(BackupFolderListing.safeParse({ path: '', parent: null, entries: entries.slice(0, 500), truncated: true }).success).toBe(true);
    expect(BackupFolderListing.safeParse({ path: '', parent: null, entries, truncated: true }).success).toBe(false);
  });
});
