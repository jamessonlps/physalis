import { catchPostgresError, openTestDb, waitFor, type TestDb } from '@physalis/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrateCommand } from './commands.ts';
import { DatabaseUrlError } from './database-url.ts';

let empty: TestDb;

beforeAll(async () => {
  empty = await openTestDb({ template: 'template0' });
});

afterAll(async () => {
  await empty.dispose();
});

async function connectionsToThisDatabase(): Promise<number> {
  const result = await empty.pool.query<{ total: string }>(
    'SELECT count(*) AS total FROM pg_stat_activity WHERE datname = current_database()',
  );
  return Number(result.rows[0]?.total);
}

describe('runMigrateCommand', () => {
  it('migrates the database in DATABASE_URL and releases the connection when it finishes', async () => {
    await empty.pool.query('SELECT 1');
    const before = await connectionsToThisDatabase();

    await runMigrateCommand({ DATABASE_URL: empty.connectionString });

    const tables = await empty.pool.query<{ total: string }>(
      `SELECT count(*) AS total FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'tasks'`,
    );
    expect(tables.rows[0]?.total).toBe('1');
    await waitFor(async () => (await connectionsToThisDatabase()) === before, {
      timeoutMs: 10_000,
      description: 'the command releases the connection it opened',
    });
  });

  it('running the command again changes nothing', async () => {
    await expect(runMigrateCommand({ DATABASE_URL: empty.connectionString })).resolves.toBeUndefined();
  });

  it('refuses to run without DATABASE_URL, without touching any database', async () => {
    await expect(runMigrateCommand({})).rejects.toThrow(DatabaseUrlError);
  });

  it('propagates the Postgres error when the database in the URL does not exist', async () => {
    const missing = empty.connectionString.replace(/\/[^/]+$/, '/database_that_does_not_exist');
    const error = await catchPostgresError(runMigrateCommand({ DATABASE_URL: missing }));
    expect(error.code).toBe('3D000');
    expect(error.message).toContain('database_that_does_not_exist');
  });
});
