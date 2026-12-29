import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase } from './test-database.ts';
import type { TestDatabase } from './databases.ts';
import { waitFor, WaitForTimeoutError } from './wait-for.ts';

describe('waiting for a condition', () => {
  let database: TestDatabase;
  let reader: Client;
  let writer: Client;

  beforeAll(async () => {
    database = await createTestDatabase();
    reader = new Client({ connectionString: database.connectionString });
    writer = new Client({ connectionString: database.connectionString });
    await Promise.all([reader.connect(), writer.connect()]);
    await writer.query('CREATE TABLE jobs (id integer PRIMARY KEY)');
  });

  afterAll(async () => {
    await Promise.all([reader.end(), writer.end()]);
    await database.drop();
  });

  it('[testing:wait-for] resolves when another connection commits the expected row', async () => {
    const commit = (async () => {
      await writer.query('BEGIN');
      await writer.query('INSERT INTO jobs (id) VALUES (1)');
      await writer.query('COMMIT');
    })();

    await waitFor(
      async () => {
        const result = await reader.query<{ total: string }>('SELECT count(*) AS total FROM jobs');
        return result.rows[0]?.total === '1';
      },
      { timeoutMs: 5_000, intervalMs: 10, description: 'the job row to be committed' },
    );

    await commit;
    const rows = await reader.query<{ id: number }>('SELECT id FROM jobs');
    expect(rows.rows).toEqual([{ id: 1 }]);
  });

  it('[testing:wait-for] fails at the limit with the message of what it was waiting for', async () => {
    const outcome = waitFor(
      async () => {
        const result = await reader.query<{ total: string }>('SELECT count(*) AS total FROM jobs WHERE id = 99');
        return result.rows[0]?.total === '1';
      },
      { timeoutMs: 150, intervalMs: 10, description: 'job 99 to appear' },
    );

    await expect(outcome).rejects.toThrow('Timed out (150 ms) waiting for: job 99 to appear');
    await expect(outcome).rejects.toBeInstanceOf(WaitForTimeoutError);
  });

  it('checks the condition again at every interval until it holds', async () => {
    let checks = 0;

    await waitFor(
      () => {
        checks += 1;
        return checks === 3;
      },
      { timeoutMs: 5_000, intervalMs: 1 },
    );

    expect(checks).toBe(3);
  });

  it('accepts a condition that already holds on the first check, without waiting for the interval', async () => {
    const started = performance.now();

    await waitFor(() => true, { timeoutMs: 1_000, intervalMs: 500 });

    expect(performance.now() - started).toBeLessThan(400);
  });

  it('uses a default message when no description is given', async () => {
    await expect(waitFor(() => false, { timeoutMs: 20, intervalMs: 5 })).rejects.toThrow(
      'Timed out (20 ms) waiting for: the condition to become true',
    );
  });

  it('propagates the error thrown by the condition, without waiting for the limit', async () => {
    const outcome = waitFor(
      () => {
        throw new Error('query broke');
      },
      { timeoutMs: 10_000 },
    );

    await expect(outcome).rejects.toThrow('query broke');
  });

  it('does not go past the limit because of the interval', async () => {
    const started = performance.now();

    await expect(waitFor(() => false, { timeoutMs: 100, intervalMs: 5_000 })).rejects.toBeInstanceOf(
      WaitForTimeoutError,
    );

    expect(performance.now() - started).toBeLessThan(1_000);
  });
});
