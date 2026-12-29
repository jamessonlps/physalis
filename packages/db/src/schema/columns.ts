import { sql, type SQL } from 'drizzle-orm';
import { customType, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';

export { DESCRIPTION_MAX_LENGTH, TITLE_MAX_LENGTH } from '@physalis/contracts';

export const primaryId = () => uuid('id').primaryKey().default(sql`uuidv7()`);

export const workspaceId = () => uuid('workspace_id').notNull();

export const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => 'bytea',
});

export const timestampTz = (name: string) => timestamp(name, { withTimezone: true });

export const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

export const tsvector = customType<{ data: string }>({
  dataType: () => 'tsvector',
});

export const vector = customType<{ data: number[]; driverData: string }>({
  dataType: () => 'vector',
  toDriver: (value) => `[${value.join(',')}]`,
  fromDriver: (value) => value.slice(1, -1).split(',').map(Number),
});

export function trimmedText(column: AnyPgColumn, max: number): SQL {
  return sql`char_length(${column}) between 1 and ${sql.raw(String(max))} and ${column} !~ '^\\s|\\s$'`;
}

export function hex64(column: AnyPgColumn): SQL {
  return sql`${column} ~ '^[0-9a-f]{64}$'`;
}

export function hex32(column: AnyPgColumn): SQL {
  return sql`${column} ~ '^[0-9a-f]{32}$'`;
}

export function code(column: AnyPgColumn): SQL {
  return sql`${column} ~ '^[a-z][a-z0-9_]*$'`;
}

export function pos(column: AnyPgColumn): SQL {
  return sql`char_length(${column}) > 0`;
}
