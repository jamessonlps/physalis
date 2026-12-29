import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createWorkspace } from './factories.ts';
import { catchPostgresError, expectPostgresRefusal, findPostgresError, PG_ERROR } from './postgres-errors.ts';
import { openTestDb, type TestDb } from './test-db.ts';

let testDb: TestDb;

beforeAll(async () => {
  testDb = await openTestDb();
});

afterAll(async () => {
  await testDb.dispose();
});

describe('Postgres errors in tests', () => {
  it('catchPostgresError returns the Postgres error that Drizzle wraps, with code and constraint', async () => {
    const error = await catchPostgresError(createWorkspace(testDb.db, { name: ' no trim' }));
    expect(error.code).toBe(PG_ERROR.checkViolation);
    expect(error.constraint).toBe('workspaces_name_check');
  });

  it('findPostgresError finds the error through the cause chain and ignores what is not from Postgres', () => {
    expect(findPostgresError(new Error('any'))).toBeUndefined();
    expect(findPostgresError('text')).toBeUndefined();
    expect(findPostgresError(new Error('external', { cause: new Error('internal') }))).toBeUndefined();
  });

  it('catchPostgresError fails when the operation goes through', async () => {
    await expect(catchPostgresError(testDb.db.execute(sql`SELECT 1`))).rejects.toThrow(/should have been refused/);
  });

  it('catchPostgresError passes along an error that did not come from Postgres', async () => {
    await expect(catchPostgresError(Promise.reject(new Error('network failure')))).rejects.toThrow('network failure');
  });

  it('expectPostgresRefusal checks the code and, if given, the constraint', async () => {
    await expectPostgresRefusal(createWorkspace(testDb.db, { name: '' }), { code: PG_ERROR.checkViolation });
    await expectPostgresRefusal(createWorkspace(testDb.db, { name: '' }), {
      code: PG_ERROR.checkViolation,
      constraint: 'workspaces_name_check',
    });
    await expect(
      expectPostgresRefusal(createWorkspace(testDb.db, { name: '' }), { code: PG_ERROR.uniqueViolation }),
    ).rejects.toThrow();
    await expect(
      expectPostgresRefusal(createWorkspace(testDb.db, { name: '' }), {
        code: PG_ERROR.checkViolation,
        constraint: 'another_constraint',
      }),
    ).rejects.toThrow();
  });
});
