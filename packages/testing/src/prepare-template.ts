import { installQueueSchema } from '@physalis/core';
import { createConnection, migrate } from '@physalis/db';
import { seedSynthetic } from './seed-synthetic.ts';
import { TEST_USER_PASSWORD } from './test-credentials.ts';

export type PrepareTemplate = (connectionString: string) => Promise<void>;

export const prepareTemplate: PrepareTemplate = async (connectionString) => {
  const connection = createConnection(connectionString, { max: 1 });
  try {
    await migrate(connection);
    await installQueueSchema(connectionString);
    await seedSynthetic(connection, { userPassword: TEST_USER_PASSWORD });
  } finally {
    await connection.close();
  }
};
