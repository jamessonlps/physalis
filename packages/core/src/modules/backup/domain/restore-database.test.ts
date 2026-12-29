import { describe, expect, it } from 'vitest';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { assertRecreatableDatabaseName, assertRestoreDatabaseName, recreatableDatabaseRefusal, restoreDatabaseRefusal } from './restore-database.ts';

describe('guard of the recreatable database', () => {
  it('[core:recoverable-database-name] refuses postgres, template0, template1 and empty, and accepts a common name', () => {
    for (const name of ['postgres', 'template0', 'template1', '']) {
      expect(recreatableDatabaseRefusal(name), name).toBe('recreate_database_name_invalid');
      expect(() => assertRecreatableDatabaseName(name), name).toThrow(DomainFailure);
    }
    for (const name of ['physalis', 'my database', 'Jamespace_Uso', 'physalis_restore_0123456789ab', 'postgres2']) {
      expect(recreatableDatabaseRefusal(name), name).toBeNull();
      expect(assertRecreatableDatabaseName(name)).toBe(name);
    }
  });

  it('[core:recoverable-database-name] the refusal is a validation error with the code and without the database name', () => {
    expect(() => assertRecreatableDatabaseName('template1')).toThrow(
      expect.objectContaining({ error: { kind: 'validation', issues: [{ path: ['database'], code: 'recreate_database_name_invalid' }] } }),
    );
  });

  it('[core:recoverable-database-name] the temporary database guard keeps the opposite semantics: it refuses the common name and accepts the temporary one', () => {
    expect(restoreDatabaseRefusal('physalis', 'other')).toBe('restore_database_name_invalid');
    expect(restoreDatabaseRefusal('physalis_restore_0123456789ab', 'physalis')).toBeNull();
    expect(assertRestoreDatabaseName('physalis_restore_0123456789ab', 'physalis')).toBe('physalis_restore_0123456789ab');
    expect(restoreDatabaseRefusal('physalis', 'physalis')).toBe('restore_database_is_main');
    expect(restoreDatabaseRefusal('postgres', 'physalis')).toBe('restore_database_reserved');
  });
});
