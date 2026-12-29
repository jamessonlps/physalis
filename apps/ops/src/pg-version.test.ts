import { BackupError } from '@physalis/backup';
import { describe, expect, it } from 'vitest';
import { assertSameMajorVersion, pgDumpMajorVersion } from './pg-version.ts';

function thrown(work: () => unknown): Error {
  try {
    work();
  } catch (error) {
    if (error instanceof Error) return error;
  }
  throw new Error('should have thrown');
}

describe('pg_dump version', () => {
  it.each([
    ['pg_dump (PostgreSQL) 18.4', 18],
    ['pg_dump (PostgreSQL) 16.15 (Ubuntu 16.15-0ubuntu0.24.04.1)', 16],
    ['pg_dump (PostgreSQL) 9.6.24', 9],
    ['pg_dump (PostgreSQL) 19', 19],
  ])('reads the major version of "%s"', (output, major) => {
    expect(pgDumpMajorVersion(output)).toBe(major);
  });

  it('[ops:backup-pg-dump-version] an output that is not recognized is pg_dump_version_mismatch', () => {
    expect(thrown(() => pgDumpMajorVersion('command not found'))).toBeInstanceOf(BackupError);
    expect(thrown(() => pgDumpMajorVersion(''))).toMatchObject({ code: 'pg_dump_version_mismatch' });
  });

  it('[ops:backup-pg-dump-version] the major version must match the server: the smaller and the larger are refused, with both versions in the message', () => {
    expect(() => {
      assertSameMajorVersion('pg_dump (PostgreSQL) 18.4', 180_004);
    }).not.toThrow();
    expect(() => {
      assertSameMajorVersion('pg_dump (PostgreSQL) 18.0', 189_999);
    }).not.toThrow();
    for (const [dump, server] of [['16.15', 180_004], ['19.0', 180_004]] as const) {
      const error = thrown(() => {
        assertSameMajorVersion(`pg_dump (PostgreSQL) ${dump}`, server);
      });
      expect(error).toMatchObject({ code: 'pg_dump_version_mismatch' });
      expect(error.message).toContain(`pg_dump ${dump.slice(0, 2)}, server 18`);
    }
  });

  it('server 9.6 (old numbering) also compares by the major version', () => {
    expect(() => {
      assertSameMajorVersion('pg_dump (PostgreSQL) 9.6.24', 90_624);
    }).not.toThrow();
  });
});
