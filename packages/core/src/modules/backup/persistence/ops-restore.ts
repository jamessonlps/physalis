import { UserId, validation, WorkspaceId, TaskRef } from '@physalis/contracts';
import { authSessions, createConnection, files, items, tasks, workspaceMembers, type DbConnection } from '@physalis/db';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { escapeIdentifier } from 'pg';
import { z } from 'zod';
import { generateSessionToken, hashSessionToken } from '../../identity/index.ts';
import { DomainFailure, parseOrFail } from '../../../shared/domain/index.ts';
import {
  assertRecreatableDatabaseName,
  assertRestoreDatabaseName,
  OPERATOR_SESSION_MAX_TTL_MINUTES,
  RESTORE_DATABASE_PREFIX,
} from '../domain/restore-database.ts';
import { toPersistenceError } from '../../../shared/persistence/index.ts';

const MAINTENANCE_DATABASE = 'postgres';

export interface RestoreConnection {
  readonly url: string;
  readonly mainDatabase: string;
}

export function databaseNameOf(databaseUrl: string): string {
  return decodeURIComponent(new URL(databaseUrl).pathname.slice(1));
}

export function databaseUrlFor(databaseUrl: string, database: string): string {
  const url = new URL(databaseUrl);
  url.pathname = `/${encodeURIComponent(database)}`;
  return url.toString();
}

async function withConnection<T>(databaseUrl: string, work: (connection: DbConnection) => Promise<T>): Promise<T> {
  const connection = createConnection(databaseUrl, { max: 1 });
  try {
    return await work(connection);
  } catch (error) {
    if (error instanceof DomainFailure) throw error;
    throw toPersistenceError(error);
  } finally {
    await connection.close();
  }
}

async function onMaintenance<T>(mainDatabaseUrl: string, work: (connection: DbConnection, mainDatabase: string) => Promise<T>): Promise<T> {
  const mainDatabase = databaseNameOf(mainDatabaseUrl);
  if (mainDatabase === MAINTENANCE_DATABASE) throw new DomainFailure(validation([{ path: ['mainDatabase'], code: 'main_database_is_maintenance' }]));
  return withConnection(databaseUrlFor(mainDatabaseUrl, MAINTENANCE_DATABASE), (connection) => work(connection, mainDatabase));
}

export async function createRestoreDatabase(mainDatabaseUrl: string, name: string): Promise<string> {
  return onMaintenance(mainDatabaseUrl, async (connection, mainDatabase) => {
    const safe = assertRestoreDatabaseName(name, mainDatabase);
    await connection.pool.query(`CREATE DATABASE ${escapeIdentifier(safe)} TEMPLATE template0`);
    return databaseUrlFor(mainDatabaseUrl, safe);
  });
}

export async function dropRestoreDatabase(mainDatabaseUrl: string, name: string): Promise<void> {
  await onMaintenance(mainDatabaseUrl, async (connection, mainDatabase) => {
    const safe = assertRestoreDatabaseName(name, mainDatabase);
    await connection.pool.query(`DROP DATABASE IF EXISTS ${escapeIdentifier(safe)} WITH (FORCE)`);
  });
}

const CanCreateDatabases = z.object({ allowed: z.boolean() });

export async function recreateEmptyDatabase(mainDatabaseUrl: string): Promise<boolean> {
  return onMaintenance(mainDatabaseUrl, async (connection, mainDatabase) => {
    const name = escapeIdentifier(assertRecreatableDatabaseName(mainDatabase));
    const { allowed } = CanCreateDatabases.parse(
      (await connection.pool.query('SELECT (rolsuper OR rolcreatedb) AS allowed FROM pg_roles WHERE rolname = current_user')).rows[0],
    );
    if (!allowed) return false;
    await connection.pool.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await connection.pool.query(`CREATE DATABASE ${name} TEMPLATE template0`);
    return true;
  });
}

const DatabaseRows = z.array(z.object({ datname: z.string() }));

export async function listRestoreDatabases(mainDatabaseUrl: string): Promise<readonly string[]> {
  return onMaintenance(mainDatabaseUrl, async (connection, mainDatabase) => {
    const result = await connection.pool.query(
      'SELECT datname FROM pg_database WHERE EXISTS (SELECT 1 FROM unnest($1::text[]) AS prefix WHERE starts_with(datname, prefix)) ORDER BY datname',
      [[RESTORE_DATABASE_PREFIX]],
    );
    return DatabaseRows.parse(result.rows)
      .map((row) => row.datname)
      .filter((name) => {
        try {
          assertRestoreDatabaseName(name, mainDatabase);
          return true;
        } catch {
          return false;
        }
      });
  });
}

const CurrentDatabase = z.object({ name: z.string() });

async function assertOnRestoreDatabase(connection: DbConnection, mainDatabase: string): Promise<void> {
  const { name } = CurrentDatabase.parse((await connection.pool.query('SELECT current_database() AS name')).rows[0]);
  assertRestoreDatabaseName(name, mainDatabase);
}

const OperatorSessionInput = z.strictObject({
  userId: UserId,
  ttlMinutes: z.int().min(1).max(OPERATOR_SESSION_MAX_TTL_MINUTES),
});

export interface CreateOperatorSessionInput {
  readonly connection: RestoreConnection;
  readonly userId: string;
  readonly ttlMinutes: number;
  readonly now: Date;
}

export async function createOperatorSession(input: CreateOperatorSessionInput): Promise<{ readonly token: string; readonly expiresAt: Date }> {
  const { userId, ttlMinutes } = parseOrFail(OperatorSessionInput, { userId: input.userId, ttlMinutes: input.ttlMinutes });
  return withConnection(input.connection.url, async (connection) => {
    await assertOnRestoreDatabase(connection, input.connection.mainDatabase);
    const token = generateSessionToken();
    const expiresAt = new Date(input.now.getTime() + ttlMinutes * 60 * 1000);
    await connection.db.insert(authSessions).values({ userId, tokenHash: hashSessionToken(token), createdAt: input.now, expiresAt });
    return { token, expiresAt };
  });
}

export interface RestoreDrillTargets {
  readonly userIds: readonly string[];
  readonly tasks: readonly { readonly workspaceId: string; readonly ref: string }[];
}

const TargetUsers = z.array(z.object({ userId: UserId }));
const TargetTasks = z.array(z.object({ workspaceId: WorkspaceId, ref: TaskRef }));

export async function readRestoreDrillTargets(restore: RestoreConnection): Promise<RestoreDrillTargets> {
  return withConnection(restore.url, async (connection) => {
    await assertOnRestoreDatabase(connection, restore.mainDatabase);
    const users = await connection.db
      .selectDistinct({ userId: workspaceMembers.userId })
      .from(workspaceMembers)
      .orderBy(asc(workspaceMembers.userId));
    const rows = await connection.db
      .select({ workspaceId: items.workspaceId, ref: items.ref })
      .from(items)
      .innerJoin(tasks, and(eq(tasks.workspaceId, items.workspaceId), eq(tasks.itemId, items.id)))
      .where(isNull(items.deletedAt))
      .orderBy(asc(items.workspaceId), asc(items.ref));
    return { userIds: TargetUsers.parse(users).map((row) => row.userId), tasks: TargetTasks.parse(rows) };
  });
}

export interface FileDigest {
  readonly sizeBytes: number;
  readonly sha256: string;
}

const FileDigestRows = z.array(
  z.object({
    storageKey: z.string().min(1),
    sizeBytes: z.int().positive().max(Number.MAX_SAFE_INTEGER),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
  }),
);

export async function readFileDigests(databaseUrl: string): Promise<ReadonlyMap<string, FileDigest>> {
  return withConnection(databaseUrl, async (connection) => {
    const rows = await connection.db
      .select({ storageKey: files.storageKey, sizeBytes: files.sizeBytes, sha256: files.sha256 })
      .from(files)
      .where(eq(files.state, 'available'))
      .orderBy(asc(files.storageKey));
    return new Map(FileDigestRows.parse(rows).map((row) => [row.storageKey, { sizeBytes: row.sizeBytes, sha256: row.sha256 }]));
  });
}
