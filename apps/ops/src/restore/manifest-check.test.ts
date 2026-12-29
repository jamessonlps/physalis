import { BackupError } from '@physalis/backup';
import type { BackupManifest } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { assertManifestDescribes } from './manifest-check.ts';

const FILE = 'physalis-daily-20261110T020000Z-ab12.phsbk';
const MANIFEST: BackupManifest = {
  formatVersion: 1,
  kind: 'daily',
  createdAt: '2026-11-10T02:00:00.000Z',
  fileName: FILE,
  sizeBytes: 4096,
  sha256: 'a'.repeat(64),
  keyId: 'abcdef01',
  postgres: { serverVersion: '18.1', pgDumpVersion: 'pg_dump (PostgreSQL) 18.1' },
  lastMigration: { hash: 'b'.repeat(64), createdAt: 1 },
  counts: { 'public.tasks': 1 },
};

const codeOf = (work: () => void) => {
  try {
    work();
    return 'no error';
  } catch (error) {
    return error instanceof BackupError ? error.code : 'other error';
  }
};

describe('manifest check', () => {
  it('[ops:restore-counts] the manifest of the file, with the same size and the same sha256: checks out', () => {
    expect(codeOf(() => {
      assertManifestDescribes(MANIFEST, FILE, { sizeBytes: 4096, sha256: 'a'.repeat(64) });
    })).toBe('no error');
  });

  it('[ops:restore-counts] manifest of another file, different sha256 or size: refuses with the code', () => {
    expect(codeOf(() => {
      assertManifestDescribes(MANIFEST, 'physalis-daily-20261111T020000Z-ab12.phsbk', { sizeBytes: 4096, sha256: 'a'.repeat(64) });
    })).toBe('invalid_manifest');
    expect(codeOf(() => {
      assertManifestDescribes(MANIFEST, FILE, { sizeBytes: 4096, sha256: 'c'.repeat(64) });
    })).toBe('checksum_mismatch');
    expect(codeOf(() => {
      assertManifestDescribes(MANIFEST, FILE, { sizeBytes: 4095, sha256: 'a'.repeat(64) });
    })).toBe('invalid_manifest');
  });
});
