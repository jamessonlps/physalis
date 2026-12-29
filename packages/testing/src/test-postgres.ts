import { randomUUID } from 'node:crypto';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { createTemplateDatabase } from './databases.ts';
import { POSTGRES_IMAGE, POSTGRES_INITDB_ARGS } from './postgres-image.ts';
import type { PrepareTemplate } from './prepare-template.ts';
import type { TestPostgresConnection } from './provided-context.ts';

const ADMIN_DATABASE = 'postgres';
const TEMPLATE_DATABASE = 'physalis_template';

export interface RunningTestPostgres {
  connection: TestPostgresConnection;
  stop: () => Promise<void>;
}

export async function startTestPostgres(options: {
  prepare: PrepareTemplate;
}): Promise<RunningTestPostgres> {
  const user = 'physalis_test';
  const password = randomUUID();
  const container = await new PostgreSqlContainer(POSTGRES_IMAGE)
    .withDatabase(ADMIN_DATABASE)
    .withUsername(user)
    .withPassword(password)
    .withEnvironment({ POSTGRES_INITDB_ARGS })
    .withCommand(['postgres', '-c', 'fsync=off', '-c', 'full_page_writes=off', '-c', 'max_connections=200'])
    .start();
  const connection: TestPostgresConnection = {
    host: container.getHost(),
    port: container.getPort(),
    user,
    password,
    adminDatabase: ADMIN_DATABASE,
    templateDatabase: TEMPLATE_DATABASE,
  };
  try {
    await createTemplateDatabase(connection, { prepare: options.prepare });
  } catch (error) {
    await container.stop();
    throw error;
  }
  return {
    connection,
    stop: async () => {
      await container.stop();
    },
  };
}
