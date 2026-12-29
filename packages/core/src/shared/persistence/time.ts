import { sql, type SQLWrapper } from 'drizzle-orm';

export const microseconds = (column: SQLWrapper) =>
  sql<string>`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
