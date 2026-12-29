import { validation } from '@physalis/contracts';
import { createConnection, type Database } from '@physalis/db';
import { NO_SESSION, SPAN_NAMES, withSpan } from '@physalis/telemetry';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import type { BackupSnapshot, BackupSnapshotFile } from '../domain/results.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { checkOutClient } from '../../../shared/persistence/index.ts';
import { FEATURES } from '../../../shared/persistence/index.ts';
import { toPersistenceError } from '../../../shared/persistence/index.ts';

const SNAPSHOT_SPAN = { workspace_id: 'none', session_id: NO_SESSION, feature: FEATURES.backup } as const;

export const BACKUP_SNAPSHOT_STATEMENT_TIMEOUT_MS = 60_000;

const MAX_STATEMENT_TIMEOUT_MS = 2_147_483_647;

const ROLLBACK_TIMEOUT_MS = 5000;

const CANCEL_RETRY_MS = 250;

export interface BackupSnapshotOptions {
  readonly signal?: AbortSignal;
  readonly statementTimeoutMs?: number;
}

const COUNTED_SCHEMAS = ['public', 'drizzle'];

const SnapshotRow = z.object({ pid: z.number().int().positive(), snapshot_id: z.string().min(1), server_version: z.string().min(1), server_version_num: z.number().int().positive() });
const TableRow = z.object({ schema_name: z.string(), table_name: z.string() });
const CountRow = z.object({ count: z.coerce.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER) });
const FileRow = z.object({
  storage_key: z.string().min(1),
  size_bytes: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});
const MigrationRow = z.object({ hash: z.string().regex(/^[0-9a-f]{64}$/), created_at: z.coerce.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER) });

export async function withBackupSnapshot<T>(db: Database, fn: (snapshot: BackupSnapshot) => Promise<T>, options: BackupSnapshotOptions = {}): Promise<T> {
  const timeoutMs = options.statementTimeoutMs ?? BACKUP_SNAPSHOT_STATEMENT_TIMEOUT_MS;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_STATEMENT_TIMEOUT_MS) {
    throw new DomainFailure(validation([{ path: ['statementTimeoutMs'], code: 'invalid' }]));
  }
  return withSpan(SPAN_NAMES.backupSnapshotRun, SNAPSHOT_SPAN, async () => {
    options.signal?.throwIfAborted();
    const held = await checkOutClient(db.$client);
    try {
      const snapshot = await readSnapshot(db, held.client, timeoutMs, options.signal);
      return await fn(snapshot);
    } finally {
      await rollbackQuietly(held.client);
      held.release(true);
    }
  });
}

async function rollbackQuietly(client: PoolClient): Promise<void> {
  const config = { text: 'ROLLBACK', query_timeout: ROLLBACK_TIMEOUT_MS };
  try {
    await client.query(config);
  } catch {
    return;
  }
}

async function countTables(client: PoolClient, signal?: AbortSignal): Promise<Record<string, number>> {
  signal?.throwIfAborted();
  const tables = z
    .array(TableRow)
    .parse(
      (
        await client.query(
          `SELECT n.nspname AS schema_name, c.relname AS table_name
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE c.relkind IN ('r', 'p') AND NOT c.relispartition AND n.nspname = ANY($1::text[])
           ORDER BY n.nspname, c.relname`,
          [COUNTED_SCHEMAS],
        )
      ).rows,
    );
  const counts: Record<string, number> = {};
  for (const table of tables) {
    signal?.throwIfAborted();
    const name = `${client.escapeIdentifier(table.schema_name)}.${client.escapeIdentifier(table.table_name)}`;
    counts[`${table.schema_name}.${table.table_name}`] = CountRow.parse((await client.query(`SELECT count(*) AS count FROM ${name}`)).rows[0]).count;
  }
  return counts;
}

async function readFiles(client: PoolClient, signal?: AbortSignal): Promise<readonly BackupSnapshotFile[]> {
  signal?.throwIfAborted();
  const present = (await client.query<{ present: boolean }>(`SELECT to_regclass('public.files') IS NOT NULL AS present`)).rows[0];
  if (present?.present !== true) return [];
  const rows = (
    await client.query(`SELECT storage_key, size_bytes, sha256 FROM public.files WHERE state = 'available' ORDER BY storage_key COLLATE "C"`)
  ).rows;
  return z.array(FileRow).parse(rows).map((row) => ({ key: row.storage_key, sizeBytes: row.size_bytes, sha256: row.sha256 }));
}

export async function readTableCounts(databaseUrl: string, signal?: AbortSignal): Promise<Readonly<Record<string, number>>> {
  const connection = createConnection(databaseUrl, { max: 1 });
  try {
    const held = await checkOutClient(connection.pool);
    try {
      return await countTables(held.client, signal);
    } finally {
      held.release();
    }
  } catch (error) {
    signal?.throwIfAborted();
    throw toPersistenceError(error);
  } finally {
    await connection.close();
  }
}

function cancelOnAbort(pool: Pool, pid: number, signal: AbortSignal): () => void {
  let timer: NodeJS.Timeout | undefined;
  const cancel = (): void => {
    pool.query('SELECT pg_cancel_backend($1)', [pid]).catch(() => undefined);
  };
  const onAbort = (): void => {
    cancel();
    timer = setInterval(cancel, CANCEL_RETRY_MS);
  };
  signal.addEventListener('abort', onAbort, { once: true });
  return () => {
    signal.removeEventListener('abort', onAbort);
    clearInterval(timer);
  };
}

async function readSnapshot(db: Database, client: PoolClient, statementTimeoutMs: number, signal: AbortSignal | undefined): Promise<BackupSnapshot> {
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await client.query(`SELECT set_config('statement_timeout', $1, true)`, [String(statementTimeoutMs)]);
    const head = SnapshotRow.parse(
      (
        await client.query(
          `SELECT pg_backend_pid() AS pid, pg_export_snapshot() AS snapshot_id, current_setting('server_version') AS server_version, current_setting('server_version_num')::int AS server_version_num`,
        )
      ).rows[0],
    );
    const stopCancelling = signal === undefined ? () => undefined : cancelOnAbort(db.$client, head.pid, signal);
    try {
      const counts = await countTables(client, signal);
      signal?.throwIfAborted();
      const migration = (await client.query<Record<string, unknown>>('SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY created_at DESC LIMIT 1')).rows[0];
      if (migration === undefined) throw new DomainFailure(validation([{ path: ['lastMigration'], code: 'missing' }]));
      const last = MigrationRow.parse(migration);
      const files = await readFiles(client, signal);
      return {
        snapshotId: head.snapshot_id,
        serverVersion: head.server_version,
        serverVersionNum: head.server_version_num,
        counts,
        lastMigration: { hash: last.hash, createdAt: last.created_at },
        files,
      };
    } finally {
      stopCancelling();
    }
  } catch (error) {
    if (error instanceof DomainFailure) throw error;
    signal?.throwIfAborted();
    throw toPersistenceError(error);
  }
}
