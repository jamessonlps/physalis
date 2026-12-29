import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { afterAll, describe, expect, inject, it } from 'vitest';
import { connectionStringFor } from './connection.ts';
import { cloneDatabase, createTemplateDatabase, type TestDatabase } from './databases.ts';
import { createTestDatabase } from './test-database.ts';

async function withClient<T>(connectionString: string, work: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

async function tableExists(connectionString: string, table: string): Promise<boolean> {
  return withClient(connectionString, async (client) => {
    const result = await client.query<{ found: boolean }>(
      'SELECT to_regclass($1) IS NOT NULL AS found',
      [`public.${table}`],
    );
    return result.rows[0]?.found === true;
  });
}

async function databaseExists(name: string): Promise<boolean> {
  const connection = inject('testPostgres');
  return withClient(connectionStringFor(connection, connection.adminDatabase), async (client) => {
    const result = await client.query<{ found: boolean }>(
      'SELECT EXISTS (SELECT 1 FROM pg_database WHERE datname = $1) AS found',
      [name],
    );
    return result.rows[0]?.found === true;
  });
}

describe('database cloned per test file', () => {
  const created: TestDatabase[] = [];

  async function clone(): Promise<TestDatabase> {
    const database = await createTestDatabase();
    created.push(database);
    return database;
  }

  afterAll(async () => {
    await Promise.all(created.map((database) => database.drop()));
  });

  it('[testing:isolated-clone] what one clone writes does not appear in another clone or in the template', async () => {
    const first = await clone();
    const second = await clone();
    const connection = inject('testPostgres');

    await withClient(first.connectionString, async (client) => {
      await client.query('CREATE TABLE notes (body text NOT NULL)');
      await client.query("INSERT INTO notes (body) VALUES ('only in the first')");
    });

    const rowsInFirst = await withClient(first.connectionString, (client) =>
      client.query<{ body: string }>('SELECT body FROM notes'),
    );
    expect(rowsInFirst.rows).toEqual([{ body: 'only in the first' }]);
    expect(await tableExists(second.connectionString, 'notes')).toBe(false);
    expect(await tableExists(connectionStringFor(connection, connection.templateDatabase), 'notes')).toBe(
      false,
    );
  });

  it('each clone is a database with a unique name', async () => {
    const first = await clone();
    const second = await clone();

    expect(first.name).not.toBe(second.name);
    const names = await Promise.all(
      [first, second].map((database) =>
        withClient(database.connectionString, async (client) => {
          const result = await client.query<{ name: string }>('SELECT current_database() AS name');
          return result.rows[0]?.name;
        }),
      ),
    );
    expect(names).toEqual([first.name, second.name]);
  });

  it('clones created at the same time work, each in its own database', async () => {
    const clones = await Promise.all(Array.from({ length: 8 }, () => clone()));

    expect(new Set(clones.map((database) => database.name)).size).toBe(8);
    for (const database of clones) {
      expect(await databaseExists(database.name)).toBe(true);
    }
  });

  it('drop removes the clone, even with an open connection, and can be repeated', async () => {
    const database = await cloneDatabase(inject('testPostgres'));
    const open = new Client({ connectionString: database.connectionString });
    await open.connect();
    open.on('error', () => undefined);

    await database.drop();

    expect(await databaseExists(database.name)).toBe(false);
    await expect(database.drop()).resolves.toBeUndefined();
    await open.end().catch(() => undefined);
  });

  it('the template prepared by a pluggable function reaches every clone', async () => {
    const connection = inject('testPostgres');
    const templateName = `template_${randomUUID().replaceAll('-', '')}`;
    const prepared: string[] = [];

    await createTemplateDatabase(connection, {
      name: templateName,
      prepare: async (connectionString) => {
        prepared.push(connectionString);
        await withClient(connectionString, async (client) => {
          await client.query('CREATE TABLE migrated (id integer PRIMARY KEY)');
          await client.query('INSERT INTO migrated (id) VALUES (1)');
        });
      },
    });
    const database = await cloneDatabase(connection, { template: templateName });
    created.push(database);

    expect(prepared).toEqual([connectionStringFor(connection, templateName)]);
    const rows = await withClient(database.connectionString, (client) =>
      client.query<{ id: number }>('SELECT id FROM migrated'),
    );
    expect(rows.rows).toEqual([{ id: 1 }]);
  });

  it('fails with the Postgres error when the template does not exist', async () => {
    await expect(cloneDatabase(inject('testPostgres'), { template: 'does_not_exist' })).rejects.toThrow(
      /does_not_exist/,
    );
  });
});
