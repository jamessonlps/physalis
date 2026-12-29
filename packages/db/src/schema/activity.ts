import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { agentSessions } from './agents.ts';
import { createdAt, primaryId, workspaceId } from './columns.ts';
import { items } from './items.ts';
import { actors, workspaces } from './identity.ts';

export const activity = pgTable(
  'activity',
  {
    id: primaryId(),
    workspaceId: workspaceId(),
    actorId: uuid('actor_id').notNull(),
    operation: text('operation').notNull(),
    itemId: uuid('item_id'),
    before: jsonb('before'),
    after: jsonb('after'),
    revision: integer('revision'),
    compensatedActivityId: uuid('compensated_activity_id'),
    traceId: text('trace_id'),
    sessionId: uuid('session_id'),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({ name: 'activity_workspace_fk', columns: [t.workspaceId], foreignColumns: [workspaces.id] }),
    foreignKey({
      name: 'activity_session_fk',
      columns: [t.workspaceId, t.sessionId],
      foreignColumns: [agentSessions.workspaceId, agentSessions.id],
    }),
    foreignKey({
      name: 'activity_actor_fk',
      columns: [t.workspaceId, t.actorId],
      foreignColumns: [actors.workspaceId, actors.id],
    }),
    foreignKey({
      name: 'activity_item_fk',
      columns: [t.workspaceId, t.itemId],
      foreignColumns: [items.workspaceId, items.id],
    }),
    unique('activity_workspace_id_unique').on(t.workspaceId, t.id),
    foreignKey({
      name: 'activity_compensated_fk',
      columns: [t.workspaceId, t.compensatedActivityId],
      foreignColumns: [t.workspaceId, t.id],
    }),
    uniqueIndex('activity_compensated_unique_idx')
      .on(t.workspaceId, t.compensatedActivityId)
      .where(sql`${t.compensatedActivityId} is not null`),
    index('activity_item_idx').on(t.workspaceId, t.itemId, t.createdAt),
    index('activity_session_idx').on(t.workspaceId, t.sessionId),
    check('activity_operation_check', sql`char_length(${t.operation}) > 0`),
    check('activity_revision_check', sql`${t.revision} >= 1`),
    check('activity_trace_id_check', sql`${t.traceId} ~ '^[0-9a-f]{32}$'`),
  ],
);

export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    workspaceId: workspaceId(),
    actorId: uuid('actor_id').notNull(),
    operation: text('operation').notNull(),
    key: text('key').notNull(),
    requestHash: text('request_hash').notNull(),
    response: jsonb('response').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({
      name: 'idempotency_keys_pkey',
      columns: [t.workspaceId, t.actorId, t.operation, t.key],
    }),
    foreignKey({
      name: 'idempotency_keys_actor_fk',
      columns: [t.workspaceId, t.actorId],
      foreignColumns: [actors.workspaceId, actors.id],
    }),
    check('idempotency_keys_operation_check', sql`char_length(${t.operation}) > 0`),
    check('idempotency_keys_key_check', sql`char_length(${t.key}) > 0`),
    check('idempotency_keys_request_hash_check', sql`char_length(${t.requestHash}) > 0`),
  ],
);

export const refCounters = pgTable(
  'ref_counters',
  {
    workspaceId: workspaceId(),
    prefix: text('prefix').notNull(),
    nextNumber: bigint('next_number', { mode: 'number' }).notNull().default(1),
  },
  (t) => [
    primaryKey({ name: 'ref_counters_pkey', columns: [t.workspaceId, t.prefix] }),
    foreignKey({ name: 'ref_counters_workspace_fk', columns: [t.workspaceId], foreignColumns: [workspaces.id] }),
    check('ref_counters_prefix_check', sql`${t.prefix} ~ '^[A-Z][A-Z0-9]*$'`),
    check('ref_counters_next_number_check', sql`${t.nextNumber} >= 1`),
  ],
);
