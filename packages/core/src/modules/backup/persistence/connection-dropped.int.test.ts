import { createConnection, type DbConnection } from '@physalis/db';
import { openTestDb, queryRows, type TestDb } from '@physalis/testing';
import type { PoolClient } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createBackupOps } from '../../../create-core.ts';
import { checkOutClient } from '../../../shared/persistence/index.ts';
import { PersistenceError } from '../../../shared/persistence/index.ts';

let testDb: TestDb;
let own: DbConnection;
let clients: PoolClient[];
let uncaught: unknown[];

const recordUncaught = (error: unknown): void => {
  uncaught.push(error);
};

beforeAll(async () => {
  testDb = await openTestDb({ max: 2 });
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(() => {
  own = createConnection(testDb.connectionString, { max: 1 });
  clients = [];
  own.pool.on('connect', (client) => clients.push(client));
  uncaught = [];
  process.on('uncaughtException', recordUncaught);
});

afterEach(async () => {
  process.off('uncaughtException', recordUncaught);
  await own.close();
});

async function dropAndWait(client: PoolClient | undefined, pidQuery: string): Promise<void> {
  if (client === undefined) throw new Error('the pool did not open a client');
  const ended = new Promise<void>((resolve) => client.once('end', resolve));
  await testDb.pool.query(`SELECT pg_terminate_backend(pid) FROM (${pidQuery}) AS victims`);
  await ended;
}

const LOCK_HOLDER = `SELECT pid FROM pg_locks WHERE locktype = 'advisory' AND granted AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`;
const OPEN_TRANSACTION = `SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND state LIKE 'idle in transaction%' AND pid <> pg_backend_pid()`;

describe('[core:dropped-connection-no-stray-error] connection dropped with the backup lock', () => {
  it('[core:dropped-connection-no-stray-error] dropping the connection that holds the lock leaves no unhandled error and the result is the usual one', async () => {
    const result = await createBackupOps(own.db).withBackupLock(async () => {
      await dropAndWait(clients[0], LOCK_HOLDER);
      return 'work done';
    });

    expect(result).toEqual({ status: 'done', value: 'work done' });
    expect(uncaught).toEqual([]);
    expect(own.pool.totalCount).toBe(0);
    expect(await queryRows(testDb.connectionString, LOCK_HOLDER)).toEqual([]);
    expect(await createBackupOps(own.db).withBackupLock(() => Promise.resolve('again'))).toEqual({ status: 'done', value: 'again' });
    expect(clients).toHaveLength(2);
  });
});

describe('[core:snapshot-connection-dropped] connection dropped in the middle of the snapshot', () => {
  it('[core:snapshot-connection-dropped] dropping the snapshot connection leaves no unhandled error and whoever calls receives what it returned', async () => {
    const value = await createBackupOps(own.db).withBackupSnapshot(async () => {
      await dropAndWait(clients[0], OPEN_TRANSACTION);
      return 'returned';
    });

    expect(value).toBe('returned');
    expect(uncaught).toEqual([]);
    expect(own.pool.totalCount).toBe(0);
    expect(await createBackupOps(own.db).withBackupSnapshot((snapshot) => Promise.resolve(snapshot.snapshotId))).toMatch(/^[0-9A-F]+-[0-9A-F]+-\d+$/);
  });
});

describe('[core:dropped-connection-no-stray-error] checked-out client from the pool', () => {
  it('[core:dropped-connection-no-stray-error] the dropped client is marked with only the SQLSTATE and is discarded even with no request', async () => {
    const held = await checkOutClient(own.pool);
    expect(held.lost).toBe(false);
    expect(held.lostCode).toBeUndefined();

    await dropAndWait(held.client, `SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND state = 'idle'`);

    expect(held.lost).toBe(true);
    expect(held.lostCode).toBe('57P01');
    expect(uncaught).toEqual([]);
    held.release();
    expect(own.pool.totalCount).toBe(0);
  });

  it('[core:dropped-connection-no-stray-error] the listener leaves on release: checking out and returning again does not pile up listeners, and the healthy client goes back to the pool', async () => {
    const first = await checkOutClient(own.pool);
    first.release();
    const afterFirst = first.client.listenerCount('error');

    for (let round = 0; round < 3; round += 1) {
      const held = await checkOutClient(own.pool);
      expect(held.client).toBe(first.client);
      expect(held.lost).toBe(false);
      held.release();
    }

    expect(first.client.listenerCount('error')).toBe(afterFirst);
    expect(own.pool.totalCount).toBe(1);
    expect(clients).toHaveLength(1);
  });

  it('[core:dropped-connection-no-stray-error] without getting a client, the failure comes out as PersistenceError, without the driver message', async () => {
    const closed = createConnection(testDb.connectionString, { max: 1 });
    await closed.close();

    const failure = await checkOutClient(closed.pool).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(PersistenceError);
    expect(failure instanceof PersistenceError && failure.message).toBe('persistence failure');
  });
});
