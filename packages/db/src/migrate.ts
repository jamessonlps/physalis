import { join } from 'node:path';
import { migrate as applyMigrations } from 'drizzle-orm/node-postgres/migrator';
import type { DbConnection } from './connection.ts';

export const MIGRATIONS_FOLDER = join(import.meta.dirname, '..', 'drizzle');

export async function migrate(connection: DbConnection): Promise<void> {
  await applyMigrations(connection.db, { migrationsFolder: MIGRATIONS_FOLDER });
}
