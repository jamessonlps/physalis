import { createConnection, type Database } from '@physalis/db';
import { cloneDatabase } from './databases.ts';
import { prepareTemplate } from './prepare-template.ts';
import { startTestPostgres } from './test-postgres.ts';

export interface ThrowawayDatabase {
  readonly db: Database;
  readonly connectionString: string;
  readonly dispose: () => Promise<void>;
}

export async function startThrowawayDatabase(): Promise<ThrowawayDatabase> {
  const postgres = await startTestPostgres({ prepare: prepareTemplate });
  try {
    const clone = await cloneDatabase(postgres.connection);
    const connection = createConnection(clone.connectionString);
    let disposed = false;
    return {
      db: connection.db,
      connectionString: clone.connectionString,
      dispose: async () => {
        if (disposed) return;
        disposed = true;
        try {
          await connection.close();
          await clone.drop();
        } finally {
          await postgres.stop();
        }
      },
    };
  } catch (error) {
    await postgres.stop();
    throw error;
  }
}

export { createUserActor, createWorkspace } from './factories.ts';
export { createFakeEmbeddingPort, FAKE_CLOUD_SPACE, FAKE_PORT_DIMENSION } from './fake-embedding.ts';
export type { FakeEmbeddingOptions, FakeEmbeddingPort } from './fake-embedding.ts';
