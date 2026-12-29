import { createConnection, type DbConnection } from '@physalis/db';
import { openTestDb, type TestDb } from '@physalis/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BackupOps } from '../domain/port.ts';
import { BACKUP_LOCK_KEY } from './backup-ops.ts';
import { createBackupOps, openBackupOps } from '../../../create-core.ts';
import { PersistenceError } from '../../../shared/persistence/index.ts';

let testDb: TestDb;
let first: BackupOps;
let second: DbConnection;
let secondOps: BackupOps;

beforeAll(async () => {
  testDb = await openTestDb({ max: 1 });
  first = createBackupOps(testDb.db);
  second = createConnection(testDb.connectionString, { max: 3 });
  secondOps = createBackupOps(second.db);
});

afterAll(async () => {
  await second.close();
  await testDb.dispose();
});

function gate() {
  let open = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

async function advisoryLocks(): Promise<{ classid: string; objid: string; pid: number }[]> {
  const result = await second.pool.query<{ classid: string; objid: string; pid: number }>(
    `SELECT classid::bigint AS classid, objid::bigint AS objid, pid FROM pg_locks
     WHERE locktype = 'advisory' AND granted AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
  );
  return result.rows;
}

describe('[core:backup-lock] backup advisory lock', () => {
  it('[core:backup-lock] the second process, on another connection, gets busy right away while the first holds the lock', async () => {
    const held = gate();
    const entered = gate();
    const holder = first.withBackupLock(async () => {
      entered.open();
      await held.opened;
      return 'first';
    });
    await entered.opened;

    const loser = await secondOps.withBackupLock(() => Promise.resolve('second'));
    const sameProcess = await secondOps.withBackupLock(() => Promise.resolve('again on the second'));

    expect(loser).toEqual({ status: 'busy' });
    expect(sameProcess).toEqual({ status: 'busy' });
    held.open();
    expect(await holder).toEqual({ status: 'done', value: 'first' });
  });

  it('[core:backup-lock] the lock key is the documented one and it exists only while the function runs', async () => {
    const seen: { classid: string; objid: string }[][] = [];

    await first.withBackupLock(async () => {
      seen.push(await advisoryLocks());
    });

    const key = BigInt(BACKUP_LOCK_KEY);
    expect(BACKUP_LOCK_KEY).toBe('319225348683');
    expect(seen[0]).toHaveLength(1);
    expect(seen[0]?.map((lock) => BigInt(lock.classid) * 2n ** 32n + BigInt(lock.objid))).toEqual([key]);
    expect(await advisoryLocks()).toEqual([]);
  });

  it('[core:backup-lock] the lock is released at the end, and the next one gets it; the dedicated connection goes back to the pool', async () => {
    const one = await first.withBackupLock(() => Promise.resolve(1));
    const two = await first.withBackupLock(() => Promise.resolve(2));
    const other = await secondOps.withBackupLock(() => Promise.resolve(3));

    expect([one, two, other]).toEqual([
      { status: 'done', value: 1 },
      { status: 'done', value: 2 },
      { status: 'done', value: 3 },
    ]);
    expect(testDb.pool.idleCount).toBe(1);
    expect(testDb.pool.waitingCount).toBe(0);
  });

  it('[core:backup-lock] when the function throws, its error comes out as it is, the lock is released and the next one gets it', async () => {
    const failure = new Error('the pg_dump went down');

    await expect(
      first.withBackupLock(() => {
        throw failure;
      }),
    ).rejects.toBe(failure);
    await expect(first.withBackupLock(() => Promise.reject(failure))).rejects.toBe(failure);

    expect(await advisoryLocks()).toEqual([]);
    expect(await secondOps.withBackupLock(() => Promise.resolve('after the failure'))).toEqual({ status: 'done', value: 'after the failure' });
    expect(await first.withBackupLock(() => Promise.resolve('the pool stays intact'))).toEqual({ status: 'done', value: 'the pool stays intact' });
  });

  it('[core:backup-lock] if the connection drops while holding the lock, the work already done is returned, the connection is discarded and the lock is released', async () => {
    const result = await first.withBackupLock(async () => {
      const [lock] = await advisoryLocks();
      await second.pool.query('SELECT pg_terminate_backend($1)', [lock?.pid]);
      return 'work done';
    });

    expect(result).toEqual({ status: 'done', value: 'work done' });
    expect(await advisoryLocks()).toEqual([]);
    expect(await first.withBackupLock(() => Promise.resolve('again'))).toEqual({ status: 'done', value: 'again' });
  });

  it('[core:backup-lock] without getting a connection, the failure comes out as PersistenceError, without the driver message', async () => {
    const closed = createConnection(testDb.connectionString, { max: 1 });
    await closed.close();

    const failure = await createBackupOps(closed.db)
      .withBackupLock(() => Promise.resolve('never'))
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(PersistenceError);
    expect(failure instanceof PersistenceError && failure.message).toBe('persistence failure');
  });

  it('[core:backup-lock] openBackupOps opens its own connection, takes the lock and closes the pool, however many times close() is called', async () => {
    const opened = openBackupOps(testDb.connectionString, { max: 1 });

    expect(await opened.ops.withBackupLock(() => Promise.resolve('open'))).toEqual({ status: 'done', value: 'open' });
    await opened.close();
    await opened.close();

    const afterClose = await opened.ops.withBackupLock(() => Promise.resolve('never')).catch((error: unknown) => error);
    expect(afterClose).toBeInstanceOf(PersistenceError);
  });
});
