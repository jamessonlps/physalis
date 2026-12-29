import { createConnection, type ConnectionOptions, type DbConnection } from '@physalis/db';
import type { CloneOptions } from './databases.ts';
import { createTestDatabase } from './test-database.ts';

export interface TestDb extends DbConnection {
  connectionString: string;
  dispose: () => Promise<void>;
}

export async function openTestDb(options: CloneOptions & ConnectionOptions = {}): Promise<TestDb> {
  const { template, ...connectionOptions } = options;
  const database = await createTestDatabase(template === undefined ? {} : { template });
  const connection = createConnection(database.connectionString, connectionOptions);
  return {
    ...connection,
    connectionString: database.connectionString,
    dispose: async () => {
      await connection.close();
      await database.drop();
    },
  };
}
