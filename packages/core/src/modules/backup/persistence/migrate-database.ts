import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createConnection, MIGRATIONS_FOLDER, type DbConnection } from '@physalis/db';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { z } from 'zod';
import type { DatabaseMigrationState } from '../domain/results.ts';
import { toPersistenceError } from '../../../shared/persistence/index.ts';

const Journal = z.object({ entries: z.array(z.object({ tag: z.string().min(1), when: z.number().int() })) });

async function withConnection<T>(databaseUrl: string, work: (connection: DbConnection) => Promise<T>): Promise<T> {
  const connection = createConnection(databaseUrl, { max: 1 });
  try {
    return await work(connection);
  } catch (error) {
    throw toPersistenceError(error);
  } finally {
    await connection.close();
  }
}

async function repositoryMigrations(migrationsFolder: string): Promise<readonly { readonly tag: string; readonly when: number }[]> {
  return Journal.parse(JSON.parse(await readFile(join(migrationsFolder, 'meta', '_journal.json'), 'utf8'))).entries;
}

async function scalar(connection: DbConnection, query: string): Promise<unknown> {
  return (await connection.pool.query<Record<string, unknown>>(query)).rows[0]?.['value'];
}

async function lastAppliedAt(connection: DbConnection): Promise<number | null> {
  if ((await scalar(connection, `SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS value`)) !== true) return null;
  const last = await scalar(connection, 'SELECT created_at::text AS value FROM drizzle.__drizzle_migrations ORDER BY created_at DESC LIMIT 1');
  return last === undefined ? null : z.coerce.number().int().parse(last);
}

export async function listPendingMigrations(databaseUrl: string, migrationsFolder: string = MIGRATIONS_FOLDER): Promise<readonly string[]> {
  return withConnection(databaseUrl, (connection) => pendingMigrations(connection, migrationsFolder));
}

async function pendingMigrations(connection: DbConnection, migrationsFolder: string): Promise<readonly string[]> {
  const applied = await lastAppliedAt(connection);
  const entries = await repositoryMigrations(migrationsFolder);
  return entries.filter((entry) => applied === null || entry.when > applied).map((entry) => entry.tag);
}

export async function inspectDatabase(databaseUrl: string, migrationsFolder: string = MIGRATIONS_FOLDER): Promise<DatabaseMigrationState> {
  return withConnection(databaseUrl, async (connection) => ({
    isNew: (await scalar(connection, `SELECT count(*) = 0 AS value FROM pg_tables WHERE schemaname = 'public'`)) === true,
    pending: await pendingMigrations(connection, migrationsFolder),
  }));
}

export async function isEmptyDatabase(databaseUrl: string): Promise<boolean> {
  return withConnection(
    databaseUrl,
    async (connection) => (await scalar(connection, `SELECT count(*) = 0 AS value FROM pg_tables WHERE schemaname IN ('public', 'drizzle')`)) === true,
  );
}

export async function migrateDatabase(databaseUrl: string, migrationsFolder: string = MIGRATIONS_FOLDER): Promise<void> {
  await withConnection(databaseUrl, (connection) => migrate(connection.db, { migrationsFolder }));
}
