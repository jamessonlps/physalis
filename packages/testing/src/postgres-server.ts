import { randomBytes, randomUUID } from 'node:crypto';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { Client } from 'pg';
import { connectionStringFor, quoteIdentifier } from './connection.ts';
import { POSTGRES_IMAGE, POSTGRES_INITDB_ARGS } from './postgres-image.ts';

const ADMIN_DATABASE = 'postgres';

export interface ServerDatabase {
  readonly name: string;
  readonly url: string;
  drop(): Promise<void>;
}

export interface RunningPostgresServer {
  readonly containerId: string;
  readonly host: string;
  readonly port: number;
  readonly user: string;
  readonly password: string;
  createDatabase(): Promise<ServerDatabase>;
  stop(): Promise<void>;
}

export async function startPostgresServer(): Promise<RunningPostgresServer> {
  const user = `physalis_${randomBytes(4).toString('hex')}`;
  const password = randomUUID();
  const container = await new PostgreSqlContainer(POSTGRES_IMAGE)
    .withDatabase(ADMIN_DATABASE)
    .withUsername(user)
    .withPassword(password)
    .withEnvironment({ POSTGRES_INITDB_ARGS: `--auth-host=scram-sha-256 ${POSTGRES_INITDB_ARGS}` })
    .withCommand(['postgres', '-c', 'fsync=off', '-c', 'full_page_writes=off', '-c', 'max_connections=100'])
    .start();
  const host = container.getHost();
  const port = container.getPort();
  const adminUrl = connectionStringFor({ host, port, user, password, adminDatabase: ADMIN_DATABASE, templateDatabase: ADMIN_DATABASE }, ADMIN_DATABASE);
  const withAdmin = async (work: (client: Client) => Promise<void>): Promise<void> => {
    const client = new Client({ connectionString: adminUrl });
    await client.connect();
    try {
      await work(client);
    } finally {
      await client.end();
    }
  };
  return {
    containerId: container.getId(),
    host,
    port,
    user,
    password,
    createDatabase: async () => {
      const name = `ops_${randomBytes(8).toString('hex')}`;
      await withAdmin(async (admin) => {
        await admin.query(`CREATE DATABASE ${quoteIdentifier(name)}`);
      });
      return {
        name,
        url: connectionStringFor({ host, port, user, password, adminDatabase: ADMIN_DATABASE, templateDatabase: ADMIN_DATABASE }, name),
        drop: () =>
          withAdmin(async (admin) => {
            await admin.query(`DROP DATABASE IF EXISTS ${quoteIdentifier(name)} WITH (FORCE)`);
          }),
      };
    },
    stop: async () => {
      await container.stop();
    },
  };
}
