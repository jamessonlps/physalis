import { createConnection } from '@physalis/db';
import { ALLOWED_ATTRIBUTES } from '@physalis/telemetry';
import { createCoreFixture, domainErrorOf, holdTableLock, openTestDb, queryRows, waitFor, type TestDb } from '@physalis/testing';
import { trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BackupOps } from '../domain/port.ts';
import { createBackupOps } from '../../../create-core.ts';
import { BACKUP_SNAPSHOT_STATEMENT_TIMEOUT_MS, readTableCounts } from './backup-snapshot.ts';
import { PersistenceError } from '../../../shared/persistence/index.ts';

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });

let testDb: TestDb;
let ops: BackupOps;

beforeAll(async () => {
  trace.setGlobalTracerProvider(provider);
  testDb = await openTestDb({ max: 5 });
  ops = createBackupOps(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
  await provider.shutdown();
  trace.disable();
});

async function countInSnapshot(snapshotId: string, table: string): Promise<number> {
  const client = new Client({ connectionString: testDb.connectionString });
  await client.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
    await client.query(`SET TRANSACTION SNAPSHOT '${snapshotId}'`);
    return Number((await client.query<{ n: string }>(`SELECT count(*) AS n FROM ${table}`)).rows[0]?.n);
  } finally {
    await client.end();
  }
}

describe('[core:backup-snapshot] exported snapshot of the backup', () => {
  it('[core:backup-snapshot] counts every table of public and drizzle through the catalog, reads the last migration and the server version', async () => {
    const snapshot = await ops.withBackupSnapshot((inside) => Promise.resolve(inside));

    const catalog = await queryRows(
      testDb.connectionString,
      `SELECT n.nspname || '.' || c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE c.relkind IN ('r', 'p') AND n.nspname IN ('public', 'drizzle') ORDER BY 1`,
    );
    expect(Object.keys(snapshot.counts).sort()).toEqual(catalog.map((row) => row['name']));
    expect(Object.keys(snapshot.counts)).toContain('drizzle.__drizzle_migrations');
    expect(Object.keys(snapshot.counts)).toContain('public.backup_runs');
    expect(Object.keys(snapshot.counts).filter((name) => !name.startsWith('public.') && !name.startsWith('drizzle.'))).toEqual([]);
    for (const [name, count] of Object.entries(snapshot.counts)) {
      const [row] = await queryRows(testDb.connectionString, `SELECT count(*)::int AS n FROM ${name}`);
      expect(count, name).toBe(row?.['n']);
    }
    const [last] = await queryRows(testDb.connectionString, 'SELECT hash, created_at::text AS created_at FROM drizzle.__drizzle_migrations ORDER BY created_at DESC LIMIT 1');
    expect(snapshot.lastMigration).toEqual({ hash: last?.['hash'], createdAt: Number(last?.['created_at']) });
    expect(snapshot.serverVersion).toMatch(/^18\./);
    expect(snapshot.serverVersionNum).toBeGreaterThanOrEqual(180000);
    expect(snapshot.serverVersionNum).toBeLessThan(190000);
    expect(snapshot.snapshotId).toMatch(/^[0-9A-F]+-[0-9A-F]+-\d+$/);
  });

  it('[core:backup-snapshot] the exported snapshot sees the instant of the counts, not the writes that come after', async () => {
    const seen = await ops.withBackupSnapshot(async (snapshot) => {
      const before = snapshot.counts['public.workspaces'];
      await createCoreFixture(testDb.db, 'Written during the snapshot');
      return { before, inSnapshot: await countInSnapshot(snapshot.snapshotId, 'workspaces') };
    });

    const [live] = await queryRows(testDb.connectionString, 'SELECT count(*)::int AS n FROM workspaces');
    expect(seen.inSnapshot).toBe(seen.before);
    expect(live?.['n']).toBe((seen.before ?? 0) + 1);
  });

  it('[core:backup-snapshot] closes the transaction at the end: the snapshot stops being valid and no session stays open', async () => {
    const id = await ops.withBackupSnapshot((snapshot) => Promise.resolve(snapshot.snapshotId));

    await expect(countInSnapshot(id, 'workspaces')).rejects.toMatchObject({ code: '42704' });
    const open = await queryRows(testDb.connectionString, `SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND state LIKE 'idle in transaction%'`);
    expect(open).toEqual([]);
  });

  it('[core:backup-snapshot] the error of whoever calls comes up as it is and the transaction also closes', async () => {
    const failure = new Error('failed inside the snapshot');

    await expect(ops.withBackupSnapshot(() => Promise.reject(failure))).rejects.toBe(failure);

    const open = await queryRows(testDb.connectionString, `SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND state LIKE 'idle in transaction%'`);
    expect(open).toEqual([]);
  });

  it('[core:backup-snapshot] a session dropped in the middle does not bring down the process: whoever calls still receives what it returned', async () => {
    const value = await ops.withBackupSnapshot(async () => {
      await queryRows(
        testDb.connectionString,
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND state LIKE 'idle in transaction%' AND pid <> pg_backend_pid()`,
      );
      return 'returned';
    });

    expect(value).toBe('returned');
  });

  it('[core:backup-snapshot] a database without the migrations journal is refused with the SQLSTATE and nothing else', async () => {
    const empty = await openTestDb({ template: 'template0' });
    try {
      const error = await createBackupOps(empty.db).withBackupSnapshot(() => Promise.resolve()).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(PersistenceError);
      expect(error).toMatchObject({ code: '42P01' });
    } finally {
      await empty.dispose();
    }
  });

  it('[core:backup-snapshot] a journal with no migration at all is a validation error, not a manifest without the last migration', async () => {
    const empty = await openTestDb({ template: 'template0' });
    try {
      await empty.pool.query('CREATE SCHEMA drizzle');
      await empty.pool.query('CREATE TABLE drizzle.__drizzle_migrations (id serial primary key, hash text not null, created_at bigint)');
      const error = await domainErrorOf(createBackupOps(empty.db).withBackupSnapshot(() => Promise.resolve()));
      expect(error).toMatchObject({ kind: 'validation', issues: [{ path: ['lastMigration'], code: 'missing' }] });
    } finally {
      await empty.dispose();
    }
  });

  it('[core:backup-snapshot] with the database unreachable, only the connection SQLSTATE comes up', async () => {
    const unreachable = createConnection('postgres://user:secret-password@127.0.0.1:1/database', { max: 1, onPoolError: () => {} });
    try {
      const error = await createBackupOps(unreachable.db).withBackupSnapshot(() => Promise.resolve()).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(PersistenceError);
      expect(JSON.stringify(error) + String(error)).not.toContain('secret-password');
    } finally {
      await unreachable.close();
    }
  });

  it('[core:backup-snapshot] the span is born from the convention, with allowed attributes', async () => {
    exporter.reset();

    await ops.withBackupSnapshot(() => Promise.resolve());

    const [span] = exporter.getFinishedSpans();
    expect(span?.name).toBe('backup_snapshot.run');
    expect(span?.attributes).toMatchObject({ workspace_id: 'none', session_id: 'none', feature: 'backup' });
    for (const key of Object.keys(span?.attributes ?? {})) expect(ALLOWED_ATTRIBUTES.has(key), key).toBe(true);
  });
});

async function busySessions(): Promise<Record<string, unknown>[]> {
  return queryRows(
    testDb.connectionString,
    `SELECT pid, state FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND state IN ('active', 'idle in transaction', 'idle in transaction (aborted)')`,
  );
}

async function waitUntilBlockedOnLock(): Promise<void> {
  await waitFor(
    async () => {
      const blocked = await queryRows(testDb.connectionString, `SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`);
      return blocked.length > 0;
    },
    { timeoutMs: 10_000, description: 'the snapshot count waiting for the table lock' },
  );
}

describe('[core:snapshot-timeout] the snapshot has a deadline', () => {
  it('[core:snapshot-timeout] the default deadline is 60 s and the deadline value is validated before opening a connection', async () => {
    expect(BACKUP_SNAPSHOT_STATEMENT_TIMEOUT_MS).toBe(60_000);
    for (const statementTimeoutMs of [0, -1, 1.5, Number.NaN, 2_147_483_648]) {
      const error = await domainErrorOf(ops.withBackupSnapshot(() => Promise.resolve(), { statementTimeoutMs }));
      expect(error, String(statementTimeoutMs)).toMatchObject({ kind: 'validation', issues: [{ path: ['statementTimeoutMs'], code: 'invalid' }] });
    }
    await expect(ops.withBackupSnapshot(() => Promise.resolve('ok'), { statementTimeoutMs: 2_147_483_647 })).resolves.toBe('ok');
  });

  it('[core:snapshot-timeout] locked table and short deadline give 57014, and no session stays open or stuck', async () => {
    const lock = await holdTableLock(testDb.connectionString, 'public', 'workspaces');
    let ran = false;
    try {
      const started = Date.now();
      const error = await ops
        .withBackupSnapshot(
          () => {
            ran = true;
            return Promise.resolve();
          },
          { statementTimeoutMs: 300 },
        )
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(PersistenceError);
      expect(error).toMatchObject({ code: '57014' });
      expect(Date.now() - started).toBeLessThan(10_000);
      expect(ran).toBe(false);
    } finally {
      await lock.release();
    }
    expect(await busySessions()).toEqual([]);
    const counts = await ops.withBackupSnapshot((snapshot) => Promise.resolve(snapshot.counts));
    expect(Object.keys(counts)).toContain('public.workspaces');
  });

  it('[core:snapshot-timeout] the deadline applies only to the snapshot: what runs after it, on the same pool connection, goes back to the default', async () => {
    await ops.withBackupSnapshot(() => Promise.resolve(), { statementTimeoutMs: 1234 });

    const [row] = await queryRows(testDb.connectionString, `SELECT current_setting('statement_timeout') AS value`);
    expect(row?.['value']).toBe('0');
    const during = await ops.withBackupSnapshot(async () => {
      const [other] = await queryRows(testDb.connectionString, `SELECT current_setting('statement_timeout') AS value`);
      return other?.['value'];
    });
    expect(during).toBe('0');
  });
});

describe('[core:snapshot-cancelable] the snapshot can be cancelled', () => {
  it('[core:snapshot-cancelable] aborting with the count locked rejects in seconds, with the signal error, and releases the connection', async () => {
    const lock = await holdTableLock(testDb.connectionString, 'public', 'workspaces');
    const controller = new AbortController();
    const reason = new Error('canceled by the test');
    try {
      const running = ops.withBackupSnapshot(() => Promise.resolve(), { signal: controller.signal }).catch((caught: unknown) => caught);
      await waitUntilBlockedOnLock();
      const aborted = Date.now();
      controller.abort(reason);

      await expect(running).resolves.toBe(reason);
      expect(Date.now() - aborted).toBeLessThan(5000);
    } finally {
      await lock.release();
    }
    expect(await busySessions()).toEqual([]);
    await expect(ops.withBackupSnapshot((snapshot) => Promise.resolve(snapshot.snapshotId))).resolves.toMatch(/-/);
  });

  it('[core:snapshot-cancelable] the rejection only comes out after the transaction is undone: right after each rejection, no session stays in idle in transaction (aborted)', async () => {
    for (let round = 0; round < 5; round += 1) {
      const lock = await holdTableLock(testDb.connectionString, 'public', 'workspaces');
      const controller = new AbortController();
      const reason = new Error(`canceled in round ${String(round)}`);
      try {
        const running = ops.withBackupSnapshot(() => Promise.resolve(), { signal: controller.signal }).catch((caught: unknown) => caught);
        await waitUntilBlockedOnLock();
        controller.abort(reason);

        await expect(running).resolves.toBe(reason);
        const leftover = await queryRows(
          testDb.connectionString,
          `SELECT pid, state FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND state IN ('active', 'idle in transaction (aborted)')`,
        );
        expect(leftover, `round ${String(round)}`).toEqual([]);
      } finally {
        await lock.release();
      }
    }
  });

  it('[core:snapshot-cancelable] with the signal already aborted, it does not even open the connection; with it listening, the normal read leaves no listener or session', async () => {
    const aborted = AbortSignal.abort(new Error('already aborted'));
    await expect(ops.withBackupSnapshot(() => Promise.resolve('x'), { signal: aborted })).rejects.toThrow('already aborted');

    const controller = new AbortController();
    await expect(ops.withBackupSnapshot((snapshot) => Promise.resolve(snapshot.snapshotId), { signal: controller.signal })).resolves.toMatch(/-/);
    controller.abort();
    expect(await busySessions()).toEqual([]);
  });

  it('[core:snapshot-cancelable] if the cancel request fails, the error is the signal one as soon as the query ends', async () => {
    const own = await openTestDb({ max: 3 });
    const lock = await holdTableLock(own.connectionString, 'public', 'workspaces');
    const controller = new AbortController();
    const reason = new Error('canceled, but the request failed');
    try {
      const running = createBackupOps(own.db)
        .withBackupSnapshot(() => Promise.resolve(), { signal: controller.signal })
        .catch((caught: unknown) => caught);
      await waitFor(
        async () => (await queryRows(own.connectionString, `SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)).length > 0,
        { timeoutMs: 10_000, description: 'the count waiting for the lock' },
      );
      const ending = own.pool.end();
      controller.abort(reason);
      await lock.release();

      await expect(running).resolves.toBe(reason);
      await ending;
    } finally {
      await own.dispose().catch(() => undefined);
    }
  });

  it('[core:snapshot-cancelable] a restore count stops between one table and another when the signal aborts', async () => {
    const reason = new Error('restore canceled');
    await expect(readTableCounts(testDb.connectionString, AbortSignal.abort(reason))).rejects.toBe(reason);
    await expect(readTableCounts(testDb.connectionString, new AbortController().signal)).resolves.toHaveProperty(['public.workspaces']);
  });
});
