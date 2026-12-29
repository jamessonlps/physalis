import { sql } from 'drizzle-orm';
import { check, foreignKey, index, jsonb, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { agentSessions } from './agents.ts';
import { createdAt, hex64, primaryId, trimmedText, workspaceId } from './columns.ts';
import { planKind, planState } from './enums.ts';
import { actors } from './identity.ts';
import { PLAN_MAX_OPERATIONS, PLAN_TTL_MINUTES } from './limits.ts';

export const mutationPlans = pgTable(
  'mutation_plans',
  {
    id: primaryId(),
    workspaceId: workspaceId(),
    sessionId: uuid('session_id').notNull(),
    agentActorId: uuid('agent_actor_id').notNull(),
    kind: planKind('kind').notNull(),
    title: text('title').notNull(),
    operations: jsonb('operations').notNull(),
    labels: jsonb('labels').notNull(),
    hash: text('hash').notNull(),
    state: planState('state').notNull().default('pending'),
    createdAt: createdAt(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    decidedByActorId: uuid('decided_by_actor_id'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    outcome: jsonb('outcome'),
  },
  (t) => [
    foreignKey({
      name: 'mutation_plans_session_fk',
      columns: [t.workspaceId, t.sessionId],
      foreignColumns: [agentSessions.workspaceId, agentSessions.id],
    }),
    foreignKey({
      name: 'mutation_plans_agent_fk',
      columns: [t.workspaceId, t.agentActorId],
      foreignColumns: [actors.workspaceId, actors.id],
    }),
    foreignKey({
      name: 'mutation_plans_decided_by_fk',
      columns: [t.workspaceId, t.decidedByActorId],
      foreignColumns: [actors.workspaceId, actors.id],
    }),
    unique('mutation_plans_workspace_id_unique').on(t.workspaceId, t.id),
    index('mutation_plans_state_idx').on(t.workspaceId, t.state, t.createdAt),
    index('mutation_plans_session_idx').on(t.workspaceId, t.sessionId),
    check('mutation_plans_title_check', trimmedText(t.title, 200)),
    check(
      'mutation_plans_operations_check',
      sql`jsonb_typeof(${t.operations}) = 'array' and jsonb_array_length(${t.operations}) between 1 and ${sql.raw(String(PLAN_MAX_OPERATIONS))}`,
    ),
    check('mutation_plans_labels_check', sql`jsonb_typeof(${t.labels}) = 'object'`),
    check('mutation_plans_outcome_check', sql`jsonb_typeof(${t.outcome}) = 'object'`),
    check('mutation_plans_hash_check', hex64(t.hash)),
    check(
      'mutation_plans_expiry_check',
      sql`${t.expiresAt} > ${t.createdAt} and ${t.expiresAt} <= ${t.createdAt} + interval '${sql.raw(String(PLAN_TTL_MINUTES))} minutes'`,
    ),
    check(
      'mutation_plans_state_check',
      sql`(${t.state} = 'pending') = (${t.decidedAt} is null)
        and (${t.state} = 'pending') = (${t.decidedByActorId} is null)
        and (${t.state} in ('applied', 'conflict', 'failed')) = (${t.outcome} is not null)`,
    ),
  ],
);
