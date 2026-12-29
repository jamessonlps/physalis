import { randomUUID } from 'node:crypto';
import { cp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createConnection, migrate, MIGRATIONS_FOLDER, type DbConnection } from '@physalis/db';
import { Client } from 'pg';
import { createCoreFixture } from './core-fixtures.ts';
import { createSpace } from './factories.ts';
import { createTaskViaCore } from './task-factory.ts';

async function withClient<T>(databaseUrl: string, work: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

export async function migrateToLatest(connection: DbConnection): Promise<void> {
  await migrate(connection);
}

export async function queryRows(databaseUrl: string, text: string, values: unknown[] = []): Promise<Record<string, unknown>[]> {
  return withClient(databaseUrl, async (client) => (await client.query<Record<string, unknown>>(text, values)).rows);
}

export interface SeededData {
  readonly workspaceId: string;
  readonly ctx: { readonly workspaceId: string; readonly actorId: string };
}

export async function seedWorkspace(databaseUrl: string, tasks: number): Promise<SeededData> {
  const connection = createConnection(databaseUrl, { max: 2 });
  try {
    const fixture = await createCoreFixture(connection.db, 'Workspace of the backup');
    for (let index = 1; index <= tasks; index += 1) {
      await createTaskViaCore(connection.db, { workspaceId: fixture.workspaceId, actorId: fixture.actorId, listId: fixture.listId, title: `Task ${String(index)} of the backup` });
    }
    return { workspaceId: fixture.workspaceId, ctx: fixture.ctx };
  } finally {
    await connection.close();
  }
}

export interface RunningWriter {
  stop(): Promise<number>;
}

export async function startWriter(databaseUrl: string, workspaceId: string): Promise<RunningWriter> {
  const connection = createConnection(databaseUrl, { max: 1 });
  const state = { stopping: false };
  let written = 0;
  let markWriting = () => {};
  const writing = new Promise<void>((resolve) => {
    markWriting = resolve;
  });
  const loop = (async () => {
    while (!state.stopping) {
      await createSpace(connection.db, { workspaceId });
      written += 1;
      markWriting();
    }
  })();
  await Promise.race([writing, loop]);
  return {
    stop: async () => {
      state.stopping = true;
      await loop;
      await connection.close();
      return written;
    },
  };
}

export interface HeldTableLock {
  release(): Promise<void>;
}

export async function createUncountedTable(databaseUrl: string, schema: string, table: string): Promise<void> {
  await withClient(databaseUrl, async (client) => {
    const name = `${client.escapeIdentifier(schema)}.${client.escapeIdentifier(table)}`;
    await client.query(`CREATE SCHEMA ${client.escapeIdentifier(schema)}`);
    await client.query(`CREATE TABLE ${name} (id integer PRIMARY KEY)`);
  });
}

export async function holdTableLock(databaseUrl: string, schema: string, table: string): Promise<HeldTableLock> {
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  await client.query('BEGIN');
  await client.query(`LOCK TABLE ${client.escapeIdentifier(schema)}.${client.escapeIdentifier(table)} IN ACCESS EXCLUSIVE MODE`);
  return {
    release: async () => {
      await client.query('ROLLBACK');
      await client.end();
    },
  };
}

interface JournalEntry {
  idx: number;
  version: string;
  when: number;
  tag: string;
  breakpoints: boolean;
}

function asJournal(raw: unknown): { entries: JournalEntry[] } & Record<string, unknown> {
  if (typeof raw !== 'object' || raw === null || !('entries' in raw) || !Array.isArray(raw.entries)) throw new Error('invalid journal');
  return { ...raw, entries: raw.entries.map((entry: unknown) => asEntry(entry)) };
}

function asEntry(entry: unknown): JournalEntry {
  if (typeof entry !== 'object' || entry === null) throw new Error('invalid journal entry');
  const idx: unknown = Reflect.get(entry, 'idx');
  const version: unknown = Reflect.get(entry, 'version');
  const when: unknown = Reflect.get(entry, 'when');
  const tag: unknown = Reflect.get(entry, 'tag');
  const breakpoints: unknown = Reflect.get(entry, 'breakpoints');
  if (typeof idx !== 'number' || typeof version !== 'string' || typeof when !== 'number' || typeof tag !== 'string' || typeof breakpoints !== 'boolean') throw new Error('invalid journal entry');
  return { idx, version, when, tag, breakpoints };
}

export interface ExtendedMigrations {
  readonly folder: string;
  readonly tag: string;
}

export async function extendMigrations(
  parentDir: string,
  sql = 'CREATE TABLE "ops_extra_migration" ("id" integer PRIMARY KEY NOT NULL);\n',
): Promise<ExtendedMigrations> {
  const folder = join(parentDir, `migrations-${randomUUID()}`);
  await cp(MIGRATIONS_FOLDER, folder, { recursive: true });
  const journalPath = join(folder, 'meta', '_journal.json');
  const raw: unknown = JSON.parse(await readFile(journalPath, 'utf8'));
  const journal = asJournal(raw);
  const last = journal.entries.at(-1);
  const tag = '9999_ops_test';
  journal.entries.push({ idx: (last?.idx ?? -1) + 1, version: '7', when: (last?.when ?? 0) + 60_000, tag, breakpoints: true });
  await writeFile(journalPath, JSON.stringify(journal, null, 2));
  await writeFile(join(folder, `${tag}.sql`), sql);
  return { folder, tag };
}

export async function backupRunRowsFor(databaseUrl: string): Promise<Record<string, unknown>[]> {
  return queryRows(databaseUrl, 'SELECT * FROM backup_runs ORDER BY started_at, id');
}
