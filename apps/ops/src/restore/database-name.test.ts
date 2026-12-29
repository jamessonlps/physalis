import { assertRestoreDatabaseName, DomainFailure, restoreDatabaseRefusal, RESTORE_DATABASE_PATTERN } from '@physalis/core';
import { describe, expect, it } from 'vitest';
import { newRestoreDatabaseName } from './database-name.ts';

const MAIN = 'physalis';

function refusalCodeOf(name: string, main: string = MAIN): string | undefined {
  try {
    assertRestoreDatabaseName(name, main);
    return undefined;
  } catch (error) {
    if (!(error instanceof DomainFailure) || error.error.kind !== 'validation') return 'other error';
    expect(error.message).not.toContain(name);
    return error.error.issues.map((issue) => issue.code).join(',');
  }
}

describe('[ops:temporary-database-name] the temporary database guard', () => {
  it('[ops:temporary-database-name] accepts the pattern with 8 to 16 characters [a-z0-9] and returns the name itself', () => {
    for (const name of ['physalis_restore_abcdefgh', 'physalis_restore_0123456789abcdef', 'physalis_restore_a1b2c3d4e5']) {
      expect(restoreDatabaseRefusal(name, MAIN)).toBeNull();
      expect(assertRestoreDatabaseName(name, MAIN)).toBe(name);
    }
  });

  it('[ops:temporary-database-name] refuses outside the pattern: short, long, uppercase, another prefix', () => {
    for (const name of ['physalis_restore_abcdefg', 'physalis_restore_0123456789abcdef0', 'physalis_restore_ABCDEFGH', 'physalis_restore_', 'restoration_abcdefgh', 'physalis']) {
      expect(restoreDatabaseRefusal(name, 'other_main'), name).toBe('restore_database_name_invalid');
    }
  });

  it('[ops:temporary-database-name] refuses names with quotes, semicolons, spaces and line breaks, even starting with the pattern', () => {
    for (const name of [
      'physalis_restore_abcdefgh"; DROP DATABASE physalis; --',
      'physalis_restore_abc"defgh',
      "physalis_restore_abc'defgh",
      'physalis_restore_abcd;efgh',
      'physalis_restore_abcd efgh',
      'physalis_restore_abcdefgh ',
      'physalis_restore_abcdefgh\n',
    ]) {
      expect(restoreDatabaseRefusal(name, MAIN), name).toBe('restore_database_name_invalid');
      expect(refusalCodeOf(name)).toBe('restore_database_name_invalid');
    }
  });

  it('[ops:temporary-database-name] refuses the main database, even when its name matches the pattern', () => {
    const mainThatLooksTemporary = 'physalis_restore_abcdefgh';

    expect(restoreDatabaseRefusal(MAIN, MAIN)).toBe('restore_database_is_main');
    expect(restoreDatabaseRefusal(mainThatLooksTemporary, mainThatLooksTemporary)).toBe('restore_database_is_main');
    expect(refusalCodeOf(mainThatLooksTemporary, mainThatLooksTemporary)).toBe('restore_database_is_main');
  });

  it('[ops:temporary-database-name] refuses the server databases: postgres, template0 and template1', () => {
    for (const name of ['postgres', 'template0', 'template1']) {
      expect(restoreDatabaseRefusal(name, MAIN)).toBe('restore_database_reserved');
      expect(refusalCodeOf(name)).toBe('restore_database_reserved');
    }
  });

  it('[ops:temporary-database-name] the new name comes from crypto.randomBytes, matches the pattern and changes on each call', () => {
    const names = new Set(Array.from({ length: 20 }, () => newRestoreDatabaseName(MAIN)));

    expect(names.size).toBe(20);
    for (const name of names) expect(name).toMatch(RESTORE_DATABASE_PATTERN);
    expect(newRestoreDatabaseName(MAIN, (size) => Buffer.alloc(size, 0xab))).toBe('physalis_restore_abababababab');
  });

  it('[ops:temporary-database-name] the new name also goes through the guard: equal to the main one, it is refused', () => {
    expect(() => newRestoreDatabaseName('physalis_restore_000000000000', (size) => Buffer.alloc(size, 0))).toThrow();
  });
});
