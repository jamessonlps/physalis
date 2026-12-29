import { sql } from 'drizzle-orm';
import { bigint, check, foreignKey, index, integer, jsonb, pgTable, text, unique, uuid } from 'drizzle-orm/pg-core';
import { embeddingSpaces } from './brain.ts';
import { chatRatings } from './chat.ts';
import { code, createdAt, hex32, hex64, primaryId, timestampTz, trimmedText, workspaceId } from './columns.ts';
import { evalRunKind, evalRunStatus, goldenCause, goldenReviewState } from './enums.ts';
import { actors, workspaces } from './identity.ts';
import { FEEDBACK_NOTE_MAX } from './limits.ts';

export const goldenReviewQueue = pgTable(
  'golden_review_queue',
  {
    id: primaryId(),
    workspaceId: workspaceId(),
    ratingId: uuid('rating_id').notNull(),
    cause: goldenCause('cause').notNull(),
    state: goldenReviewState('state').notNull().default('pending'),
    decidedByActorId: uuid('decided_by_actor_id'),
    decidedAt: timestampTz('decided_at'),
    note: text('note'),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'golden_review_queue_rating_fk',
      columns: [t.workspaceId, t.ratingId],
      foreignColumns: [chatRatings.workspaceId, chatRatings.id],
    }),
    foreignKey({
      name: 'golden_review_queue_decided_by_fk',
      columns: [t.workspaceId, t.decidedByActorId],
      foreignColumns: [actors.workspaceId, actors.id],
    }),
    unique('golden_review_queue_workspace_id_unique').on(t.workspaceId, t.id),
    unique('golden_review_queue_rating_unique').on(t.workspaceId, t.ratingId),
    index('golden_review_queue_state_idx').on(t.workspaceId, t.state, t.createdAt),
    check('golden_review_queue_decided_at_check', sql`${t.decidedAt} >= ${t.createdAt}`),
    check('golden_review_queue_note_check', trimmedText(t.note, FEEDBACK_NOTE_MAX)),
    check(
      'golden_review_queue_state_check',
      sql`(${t.state} = 'pending') = (${t.decidedAt} is null) and (${t.decidedAt} is null) = (${t.decidedByActorId} is null)`,
    ),
  ],
);

export const evalRuns = pgTable(
  'eval_runs',
  {
    id: primaryId(),
    workspaceId: workspaceId(),
    kind: evalRunKind('kind').notNull(),
    status: evalRunStatus('status').notNull().default('running'),
    brainVersion: text('brain_version').notNull(),
    datasetHash: text('dataset_hash').notNull(),
    embeddingSpaceId: uuid('embedding_space_id'),
    startedAt: timestampTz('started_at').notNull().defaultNow(),
    finishedAt: timestampTz('finished_at'),
    questions: integer('questions').notNull(),
    metrics: jsonb('metrics'),
    costMicros: bigint('cost_micros', { mode: 'number' }).notNull().default(0),
    latencyP95Ms: integer('latency_p95_ms'),
    traceId: text('trace_id'),
    errorCode: text('error_code'),
  },
  (t) => [
    foreignKey({ name: 'eval_runs_workspace_fk', columns: [t.workspaceId], foreignColumns: [workspaces.id] }),
    foreignKey({
      name: 'eval_runs_space_fk',
      columns: [t.workspaceId, t.embeddingSpaceId],
      foreignColumns: [embeddingSpaces.workspaceId, embeddingSpaces.id],
    }),
    unique('eval_runs_workspace_id_unique').on(t.workspaceId, t.id),
    index('eval_runs_kind_idx').on(t.workspaceId, t.kind, t.startedAt),
    check('eval_runs_brain_version_check', trimmedText(t.brainVersion, 200)),
    check('eval_runs_dataset_hash_check', hex64(t.datasetHash)),
    check('eval_runs_finished_check', sql`${t.finishedAt} >= ${t.startedAt}`),
    check('eval_runs_questions_check', sql`${t.questions} >= 0`),
    check('eval_runs_metrics_check', sql`jsonb_typeof(${t.metrics}) = 'object'`),
    check('eval_runs_cost_check', sql`${t.costMicros} >= 0`),
    check('eval_runs_latency_check', sql`${t.latencyP95Ms} >= 0`),
    check('eval_runs_trace_check', hex32(t.traceId)),
    check('eval_runs_error_code_check', code(t.errorCode)),
    check(
      'eval_runs_state_check',
      sql`(${t.status} = 'running') = (${t.finishedAt} is null)
        and (${t.status} <> 'completed' or ${t.metrics} is not null)
        and (${t.status} = 'failed') = (${t.errorCode} is not null)`,
    ),
  ],
);
