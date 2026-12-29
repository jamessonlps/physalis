import { createConnection } from './connection.ts';
import { readDatabaseUrl } from './database-url.ts';
import { migrate } from './migrate.ts';

export async function runMigrateCommand(env: Readonly<Record<string, string | undefined>>): Promise<void> {
  const connection = createConnection(readDatabaseUrl(env));
  try {
    await migrate(connection);
  } finally {
    await connection.close();
  }
}
