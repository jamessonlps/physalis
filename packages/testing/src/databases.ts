import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { connectionStringFor, quoteIdentifier } from './connection.ts';
import type { PrepareTemplate } from './prepare-template.ts';
import type { TestPostgresConnection } from './provided-context.ts';

const CLONE_LOCK_KEY = 7_419_203;

async function withAdminClient<T>(
  connection: TestPostgresConnection,
  work: (client: Client) => Promise<T>,
): Promise<T> {
  const client = new Client({
    connectionString: connectionStringFor(connection, connection.adminDatabase),
  });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

export interface CreateTemplateOptions {
  name?: string;
  prepare: PrepareTemplate;
}

export async function createTemplateDatabase(
  connection: TestPostgresConnection,
  options: CreateTemplateOptions,
): Promise<string> {
  const name = options.name ?? connection.templateDatabase;
  await withAdminClient(connection, async (admin) => {
    await admin.query(`CREATE DATABASE ${quoteIdentifier(name)}`);
  });
  await options.prepare(connectionStringFor(connection, name));
  return name;
}

export interface TestDatabase {
  name: string;
  connectionString: string;
  drop: () => Promise<void>;
}

export interface CloneOptions {
  template?: string;
}

export async function cloneDatabase(
  connection: TestPostgresConnection,
  options: CloneOptions = {},
): Promise<TestDatabase> {
  const template = options.template ?? connection.templateDatabase;
  const name = `test_${randomUUID().replaceAll('-', '')}`;
  await withAdminClient(connection, async (admin) => {
    await admin.query('SELECT pg_advisory_lock($1)', [CLONE_LOCK_KEY]);
    await admin.query(`CREATE DATABASE ${quoteIdentifier(name)} TEMPLATE ${quoteIdentifier(template)}`);
  });
  return {
    name,
    connectionString: connectionStringFor(connection, name),
    drop: async () => {
      await withAdminClient(connection, async (admin) => {
        await admin.query(`DROP DATABASE IF EXISTS ${quoteIdentifier(name)} WITH (FORCE)`);
      });
    },
  };
}
