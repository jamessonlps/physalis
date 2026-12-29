import { openTestDb, waitFor, type TestDb } from '@physalis/testing';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createConnection } from './connection.ts';
import { workspaces } from './schema/index.ts';

let testDb: TestDb;

beforeAll(async () => {
  testDb = await openTestDb();
});

afterAll(async () => {
  await testDb.dispose();
});

describe('createConnection', () => {
  it('opens a pool that reads the database cloned by Drizzle, with the typed schema', async () => {
    const connection = createConnection(testDb.connectionString);
    try {
      const rows = await connection.db.select({ name: workspaces.name }).from(workspaces).orderBy(workspaces.name);
      expect(rows.map((row) => row.name)).toEqual(['Aurora Studio', 'Breeze Cooperative']);
    } finally {
      await connection.close();
    }
  });

  it('limits the number of pool connections to max', async () => {
    const connection = createConnection(testDb.connectionString, { max: 2 });
    try {
      const results = await Promise.all(
        Array.from({ length: 4 }, () => connection.pool.query<{ pid: number }>('SELECT pg_sleep(0.1), pg_backend_pid() AS pid')),
      );
      const pids = new Set(results.map((result) => result.rows[0]?.pid));
      expect(pids.size).toBe(2);
    } finally {
      await connection.close();
    }
  });

  it('close can be called again without an error and leaves the pool closed', async () => {
    const connection = createConnection(testDb.connectionString);
    await connection.db.execute(sql`SELECT 1`);
    await connection.close();
    await expect(connection.close()).resolves.toBeUndefined();
    await expect(connection.db.execute(sql`SELECT 1`)).rejects.toThrow();
  });

  it('calls onPoolError when the database drops an idle connection and the pool keeps serving queries', async () => {
    const errors: Error[] = [];
    const connection = createConnection(testDb.connectionString, {
      max: 1,
      onPoolError: (error) => errors.push(error),
    });
    try {
      const pidResult = await connection.pool.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      const pid = pidResult.rows[0]?.pid;
      await testDb.pool.query('SELECT pg_terminate_backend($1)', [pid]);
      await waitFor(() => errors.length > 0, { timeoutMs: 10_000, description: 'the pool reports the error of the idle connection' });
      const after = await connection.pool.query<{ ok: number }>('SELECT 1 AS ok');
      expect(after.rows[0]?.ok).toBe(1);
    } finally {
      await connection.close();
    }
  });

  it('without onPoolError, a dropped idle connection brings down neither the process nor the pool', async () => {
    const connection = createConnection(testDb.connectionString, { max: 1 });
    try {
      const pidResult = await connection.pool.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      const pid = pidResult.rows[0]?.pid;
      await testDb.pool.query('SELECT pg_terminate_backend($1)', [pid]);
      await waitFor(
        async () => {
          try {
            return (await connection.pool.query('SELECT 1')).rows.length === 1;
          } catch {
            return false;
          }
        },
        { timeoutMs: 10_000, description: 'the pool opens a new connection after the drop' },
      );
    } finally {
      await connection.close();
    }
  });
});
