import { MIGRATIONS_FOLDER } from '@physalis/db';
import { createWorkspace, extendMigrations, openTestDb, queryRows, type TestDb } from '@physalis/testing';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inspectDatabase, listPendingMigrations, migrateDatabase } from './migrate-database.ts';
import { PersistenceError } from '../../../shared/persistence/index.ts';

function readJournalTags(): string[] {
  const parsed: unknown = JSON.parse(readFileSync(join(MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8'));
  const entries = typeof parsed === 'object' && parsed !== null && 'entries' in parsed && Array.isArray(parsed.entries) ? parsed.entries : [];
  return entries.map((entry: unknown) => (typeof entry === 'object' && entry !== null && 'tag' in entry && typeof entry.tag === 'string' ? entry.tag : ''));
}

const JOURNAL = readJournalTags();

let head: TestDb;

beforeAll(async () => {
  head = await openTestDb();
});

afterAll(async () => {
  await head.dispose();
});

async function withEmptyDatabase<T>(work: (url: string) => Promise<T>): Promise<T> {
  const empty = await openTestDb({ template: 'template0' });
  try {
    return await work(empty.connectionString);
  } finally {
    await empty.dispose();
  }
}

async function withMigrationsDir(work: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'physalis-migrations-'));
  try {
    await work(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe('[core:migrate-database] migrations through the journal', () => {
  it('[core:migrate-database] the repository journal has the migrations in order', () => {
    expect(JOURNAL[0]).toBe('0000_initial_schema');
    expect([...JOURNAL].sort()).toEqual(JOURNAL);
  });

  it('[core:migrate-database] a database without the journal has all the migrations pending and is new', async () => {
    await withEmptyDatabase(async (url) => {
      expect(await listPendingMigrations(url)).toEqual(JOURNAL);
      expect(await inspectDatabase(url)).toEqual({ isNew: true, pending: JOURNAL });
    });
  });

  it('[core:migrate-database] an empty journal also leaves everything pending', async () => {
    await withEmptyDatabase(async (url) => {
      await queryRows(url, 'CREATE SCHEMA drizzle');
      await queryRows(url, 'CREATE TABLE drizzle.__drizzle_migrations (id serial primary key, hash text not null, created_at bigint)');

      expect(await listPendingMigrations(url)).toEqual(JOURNAL);
    });
  });

  it('[core:migrate-database] a database behind the journal has only the newer migrations pending and is not new', async () => {
    await withMigrationsDir(async (dir) => {
      const extra = await extendMigrations(dir);

      expect(await inspectDatabase(head.connectionString, extra.folder)).toEqual({ isNew: false, pending: [extra.tag] });
      expect(await listPendingMigrations(head.connectionString, extra.folder)).toEqual([extra.tag]);
    });
  });

  it('[core:migrate-database] a database at the end of the journal has no pending ones', async () => {
    expect(await inspectDatabase(head.connectionString)).toEqual({ isNew: false, pending: [] });
  });

  it('[core:migrate-database] migrating takes the database to the end of the journal, preserves the data, and repeating has no effect', async () => {
    const database = await openTestDb();
    try {
      await withMigrationsDir(async (dir) => {
        const extra = await extendMigrations(dir);
        const workspace = await createWorkspace(database.db, { name: 'Survives the migration' });

        await migrateDatabase(database.connectionString, extra.folder);
        await migrateDatabase(database.connectionString, extra.folder);

        expect(await listPendingMigrations(database.connectionString, extra.folder)).toEqual([]);
        expect(await queryRows(database.connectionString, `SELECT name FROM workspaces WHERE id = $1`, [workspace.id])).toEqual([{ name: 'Survives the migration' }]);
        expect(await queryRows(database.connectionString, `SELECT to_regclass('public.ops_extra_migration') IS NOT NULL AS found`)).toEqual([{ found: true }]);
      });
    } finally {
      await database.dispose();
    }
  });

  it('[core:migrate-database] an unreachable database comes out as PersistenceError, without the password from the URL', async () => {
    const url = 'postgres://user:secret-password@127.0.0.1:1/database';

    for (const call of [() => listPendingMigrations(url), () => inspectDatabase(url), () => migrateDatabase(url)]) {
      const error = await call().catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(PersistenceError);
      expect(String(error)).not.toContain('secret-password');
    }
  });
});
