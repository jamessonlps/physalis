import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { holdLock } from './hold-lock.ts';
import { openTestDb, type TestDb } from './test-db.ts';

let testDb: TestDb;

beforeAll(async () => {
  testDb = await openTestDb({ template: 'template0' });
});

afterAll(async () => {
  await testDb.dispose();
});

async function tryLock(key: number): Promise<boolean> {
  return testDb.db.transaction(async (tx) => {
    const result = await tx.execute<{ locked: boolean }>(sql`select pg_try_advisory_xact_lock(${key}) as locked`);
    return result.rows[0]?.locked === true;
  });
}

describe('lock held by another connection', () => {
  it('the lock stays held until release(), and another connection only gets it afterwards', async () => {
    const held = await holdLock(testDb.db, (tx) => tx.execute(sql`select pg_advisory_xact_lock(${7001})`));

    expect(await tryLock(7001)).toBe(false);
    await held.release();
    expect(await tryLock(7001)).toBe(true);
  });

  it('if taking the lock fails, holdLock rejects with the error instead of waiting forever', async () => {
    await expect(holdLock(testDb.db, () => Promise.reject(new Error('lock refused')))).rejects.toThrow('lock refused');
  });
});
