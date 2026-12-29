import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema/index.ts';

export type Database = NodePgDatabase<typeof schema> & { readonly $client: Pool };

export interface ConnectionOptions {
  max?: number;
  onPoolError?: (error: Error) => void;
}

export interface DbConnection {
  pool: Pool;
  db: Database;
  close: () => Promise<void>;
}

export function createConnection(connectionString: string, options: ConnectionOptions = {}): DbConnection {
  const { max, onPoolError } = options;
  const pool = new Pool({ connectionString, ...(max === undefined ? {} : { max }) });
  pool.on('error', (error) => {
    onPoolError?.(error);
  });
  let closing: Promise<void> | undefined;
  return {
    pool,
    db: drizzle(pool, { schema }),
    close: () => (closing ??= pool.end()),
  };
}
