import type { TestPostgresConnection } from './provided-context.ts';

export function quoteIdentifier(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

export function connectionStringFor(connection: TestPostgresConnection, database: string): string {
  const user = encodeURIComponent(connection.user);
  const password = encodeURIComponent(connection.password);
  return `postgres://${user}:${password}@${connection.host}:${String(connection.port)}/${encodeURIComponent(database)}`;
}
