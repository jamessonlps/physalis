import { sql } from 'drizzle-orm';
import { bigint, check, date, foreignKey, index, integer, pgTable, primaryKey, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { code, createdAt, hex32, primaryId, trimmedText, timestampTz, workspaceId } from './columns.ts';
import { aiUsageState } from './enums.ts';
import { actors, workspaces } from './identity.ts';

export const aiBudgets = pgTable(
  'ai_budgets',
  {
    workspaceId: workspaceId(),
    provider: text('provider').notNull(),
    day: date('day', { mode: 'string' }).notNull(),
    limitMicros: bigint('limit_micros', { mode: 'number' }).notNull(),
    reservedMicros: bigint('reserved_micros', { mode: 'number' }).notNull().default(0),
    spentMicros: bigint('spent_micros', { mode: 'number' }).notNull().default(0),
    maxInFlight: integer('max_in_flight').notNull(),
    inFlight: integer('in_flight').notNull().default(0),
    calls: integer('calls').notNull().default(0),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: 'ai_budgets_pk', columns: [t.workspaceId, t.provider, t.day] }),
    foreignKey({ name: 'ai_budgets_workspace_fk', columns: [t.workspaceId], foreignColumns: [workspaces.id] }),
    check('ai_budgets_provider_check', code(t.provider)),
    check('ai_budgets_values_check', sql`${t.limitMicros} >= 0 and ${t.reservedMicros} >= 0 and ${t.spentMicros} >= 0 and ${t.calls} >= 0`),
    check('ai_budgets_amounts_check', sql`${t.reservedMicros} + ${t.spentMicros} <= ${t.limitMicros}`),
    check('ai_budgets_max_in_flight_check', sql`${t.maxInFlight} >= 1`),
    check('ai_budgets_in_flight_check', sql`${t.inFlight} between 0 and ${t.maxInFlight}`),
  ],
);

export const aiUsage = pgTable(
  'ai_usage',
  {
    id: primaryId(),
    workspaceId: workspaceId(),
    provider: text('provider').notNull(),
    day: date('day', { mode: 'string' }).notNull(),
    feature: text('feature').notNull(),
    model: text('model').notNull(),
    actorId: uuid('actor_id'),
    state: aiUsageState('state').notNull().default('reserved'),
    reservedMicros: bigint('reserved_micros', { mode: 'number' }).notNull(),
    costMicros: bigint('cost_micros', { mode: 'number' }),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
    createdAt: createdAt(),
    expiresAt: timestampTz('expires_at').notNull(),
    settledAt: timestampTz('settled_at'),
    errorCode: text('error_code'),
    traceId: text('trace_id'),
  },
  (t) => [
    foreignKey({
      name: 'ai_usage_budget_fk',
      columns: [t.workspaceId, t.provider, t.day],
      foreignColumns: [aiBudgets.workspaceId, aiBudgets.provider, aiBudgets.day],
    }),
    foreignKey({
      name: 'ai_usage_actor_fk',
      columns: [t.workspaceId, t.actorId],
      foreignColumns: [actors.workspaceId, actors.id],
    }),
    unique('ai_usage_workspace_id_unique').on(t.workspaceId, t.id),
    index('ai_usage_budget_idx').on(t.workspaceId, t.provider, t.day),
    index('ai_usage_reserved_expiry_idx')
      .on(t.expiresAt)
      .where(sql`${t.state} = 'reserved'`),
    index('ai_usage_feature_idx').on(t.workspaceId, t.feature, t.createdAt),
    check('ai_usage_provider_check', code(t.provider)),
    check('ai_usage_feature_check', code(t.feature)),
    check('ai_usage_model_check', trimmedText(t.model, 200)),
    check(
      'ai_usage_amounts_check',
      sql`${t.reservedMicros} >= 0 and ${t.costMicros} >= 0 and ${t.inputTokens} >= 0 and ${t.outputTokens} >= 0`,
    ),
    check('ai_usage_expiry_check', sql`${t.expiresAt} > ${t.createdAt}`),
    check('ai_usage_error_code_check', code(t.errorCode)),
    check('ai_usage_trace_check', hex32(t.traceId)),
    check(
      'ai_usage_state_check',
      sql`(${t.state} = 'reserved' and ${t.settledAt} is null and ${t.costMicros} is null and ${t.inputTokens} is null and ${t.outputTokens} is null and ${t.errorCode} is null)
        or (${t.state} = 'settled' and ${t.settledAt} is not null and ${t.costMicros} is not null)
        or (${t.state} = 'released' and ${t.settledAt} is not null and ${t.costMicros} is null)`,
    ),
  ],
);
