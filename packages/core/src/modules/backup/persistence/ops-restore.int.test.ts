import { openTestDb, queryRows, type TestDb } from '@physalis/testing';
import { randomBytes } from 'node:crypto';
import { Client, escapeIdentifier, escapeLiteral } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readTableCounts } from './backup-snapshot.ts';
import { isEmptyDatabase } from './migrate-database.ts';
import { createRestoreDatabase, databaseNameOf, databaseUrlFor, dropRestoreDatabase, listRestoreDatabases, recreateEmptyDatabase } from './ops-restore.ts';
import { PersistenceError } from '../../../shared/persistence/index.ts';

let testDb: TestDb;
const UNREACHABLE = 'postgres://nobody:test-secret@127.0.0.1:1/nothing';

beforeAll(async () => {
  testDb = await openTestDb();
});

afterAll(async () => {
  await testDb.dispose();
});

const newName = () => `physalis_restore_${randomBytes(6).toString('hex')}`;

describe('[core:restore-database] the restore database', () => {
  it('[core:restore-database] the per-table counts of a database, in the public and drizzle schemas, like the manifest one', async () => {
    const counts = await readTableCounts(testDb.connectionString);

    expect(Object.keys(counts)).toContain('public.tasks');
    expect(Object.keys(counts)).toContain('drizzle.__drizzle_migrations');
    expect(Object.keys(counts).every((table) => table.startsWith('public.') || table.startsWith('drizzle.'))).toBe(true);
    expect(counts['drizzle.__drizzle_migrations']).toBeGreaterThan(0);
  });

  it('[core:restore-database] the database that does not answer comes out as PersistenceError, without the URL', async () => {
    for (const work of [readTableCounts(UNREACHABLE), isEmptyDatabase(UNREACHABLE)]) {
      const error = await work.catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(PersistenceError);
      expect(String(error)).not.toContain('test-secret');
    }
  });

  it('[core:restore-database] the temporary database is born empty (from template0), is the recovery empty one and disappears when dropped', async () => {
    const name = newName();
    const url = await createRestoreDatabase(testDb.connectionString, name);
    try {
      expect(databaseNameOf(url)).toBe(name);
      expect(url).toBe(databaseUrlFor(testDb.connectionString, name));
      expect(await isEmptyDatabase(url)).toBe(true);
      expect(await isEmptyDatabase(testDb.connectionString)).toBe(false);
      expect(await readTableCounts(url)).toEqual({});
      expect(await listRestoreDatabases(testDb.connectionString)).toContain(name);

      const again = await createRestoreDatabase(testDb.connectionString, name).catch((caught: unknown) => caught);
      expect(again).toMatchObject({ name: 'PersistenceError', code: '42P04' });
    } finally {
      await dropRestoreDatabase(testDb.connectionString, name);
    }
    expect(await listRestoreDatabases(testDb.connectionString)).not.toContain(name);
    await dropRestoreDatabase(testDb.connectionString, name);
  });

  it('[core:restore-database] the URL of another database on the same server keeps the user, password, host and port, with the name encoded', () => {
    const main = 'postgres://us%C3%A9r:p%40ss@db.internal:5433/physalis?sslmode=disable';

    expect(databaseNameOf(main)).toBe('physalis');
    expect(databaseUrlFor(main, 'my database')).toBe('postgres://us%C3%A9r:p%40ss@db.internal:5433/my%20database?sslmode=disable');
    expect(databaseNameOf(databaseUrlFor(main, 'my database'))).toBe('my database');
  });
});

async function databaseOid(name: string): Promise<string | undefined> {
  const [row] = await queryRows(testDb.connectionString, 'SELECT oid::text AS oid FROM pg_database WHERE datname = $1', [name]);
  return typeof row?.['oid'] === 'string' ? row['oid'] : undefined;
}

async function tableNames(url: string): Promise<unknown[]> {
  return (await queryRows(url, `SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`)).map((row) => row['tablename']);
}

describe('[core:recreate-database] recreate the empty main database', () => {
  it('[core:recreate-database-empty] the database comes back empty, with the same name, after having tables', async () => {
    const name = newName();
    const url = await createRestoreDatabase(testDb.connectionString, name);
    try {
      await queryRows(url, 'CREATE TABLE data (id integer PRIMARY KEY)');
      await queryRows(url, 'INSERT INTO data VALUES (1), (2)');
      expect(await isEmptyDatabase(url)).toBe(false);
      const before = await databaseOid(name);

      await expect(recreateEmptyDatabase(url)).resolves.toBe(true);

      const after = await databaseOid(name);
      expect(before).toBeDefined();
      expect(after).toBeDefined();
      expect(after).not.toBe(before);
      expect(await isEmptyDatabase(url)).toBe(true);
      expect(await tableNames(url)).toEqual([]);
      await expect(recreateEmptyDatabase(url)).resolves.toBe(true);
    } finally {
      await dropRestoreDatabase(testDb.connectionString, name);
    }
  });

  it('[core:recreate-database-empty] drops the open connections to the database (FORCE) and creates the database even if it has disappeared', async () => {
    const name = newName();
    const url = await createRestoreDatabase(testDb.connectionString, name);
    const held = new Client({ connectionString: url });
    held.on('error', () => undefined);
    try {
      await held.connect();
      await expect(recreateEmptyDatabase(url)).resolves.toBe(true);
      await expect(held.query('SELECT 1')).rejects.toThrow();

      await dropRestoreDatabase(testDb.connectionString, name);
      expect(await databaseOid(name)).toBeUndefined();
      await expect(recreateEmptyDatabase(url)).resolves.toBe(true);
      expect(await isEmptyDatabase(url)).toBe(true);
    } finally {
      held.end().catch(() => undefined);
      await dropRestoreDatabase(testDb.connectionString, name);
    }
  });

  it('[core:recreate-database-no-permission] a role without CREATEDB returns false and the database keeps its tables', async () => {
    const name = newName();
    const role = `role_${randomBytes(6).toString('hex')}`;
    const password = randomBytes(18).toString('base64url');
    const url = await createRestoreDatabase(testDb.connectionString, name);
    try {
      await queryRows(url, 'CREATE TABLE data (id integer PRIMARY KEY)');
      await queryRows(testDb.connectionString, `CREATE ROLE ${escapeIdentifier(role)} NOSUPERUSER NOCREATEDB LOGIN PASSWORD ${escapeLiteral(password)}`);
      const restricted = new URL(url);
      restricted.username = role;
      restricted.password = password;
      const before = await databaseOid(name);

      await expect(recreateEmptyDatabase(restricted.toString())).resolves.toBe(false);

      expect(await databaseOid(name)).toBe(before);
      expect(await tableNames(url)).toEqual(['data']);
    } finally {
      await dropRestoreDatabase(testDb.connectionString, name);
      await queryRows(testDb.connectionString, `DROP ROLE IF EXISTS ${escapeIdentifier(role)}`);
    }
  });

  it('[core:recreate-database-empty] refuses the maintenance database, the server databases and the one that does not answer, without dropping anything', async () => {
    const maintenance = await recreateEmptyDatabase(databaseUrlFor(testDb.connectionString, 'postgres')).catch((caught: unknown) => caught);
    expect(maintenance).toMatchObject({
      name: 'DomainFailure',
      error: { kind: 'validation', issues: [{ path: ['mainDatabase'], code: 'main_database_is_maintenance' }] },
    });
    for (const reserved of ['template0', 'template1']) {
      const refused = await recreateEmptyDatabase(databaseUrlFor(testDb.connectionString, reserved)).catch((caught: unknown) => caught);
      expect(refused).toMatchObject({ name: 'DomainFailure', error: { issues: [{ path: ['database'], code: 'recreate_database_name_invalid' }] } });
      expect(await databaseOid(reserved)).toBeDefined();
    }
    const unreachable = await recreateEmptyDatabase(UNREACHABLE).catch((caught: unknown) => caught);
    expect(unreachable).toBeInstanceOf(PersistenceError);
    expect(String(unreachable)).not.toContain('test-secret');
  });
});
