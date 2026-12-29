import './zod-runtime.ts';
import { z } from 'zod';
import { BulkChanges } from './bulk.ts';
import { Cursor } from './cursor.ts';
import { FieldValue } from './field-values.ts';
import { ActorId, AgentSessionId, FieldId, FieldOptionId, ListId, StatusId, TagId, TaskId, TaskIdOrRef, TaskRef } from './ids.ts';
import { IsoDateTime, REVISION_MAX, TaskChanges } from './tasks.ts';

export const PlanId = z.uuid().brand<'PlanId'>();
export type PlanId = z.infer<typeof PlanId>;

export const PLAN_TASKS_MAX = 100;
export const PLAN_TITLE_MAX = 200;
export const PLAN_TTL_MINUTES = 15;
export const PLANS_PAGE_LIMIT_MAX = 50;

export const PLAN_NO_EFFECT = 'plan_no_effect';

export const PLAN_KINDS = ['move', 'archive', 'bulk_update'] as const;
export const PlanKind = z.enum(PLAN_KINDS);
export type PlanKind = z.infer<typeof PlanKind>;

export const PLAN_STATES = ['pending', 'applied', 'rejected', 'expired', 'conflict', 'failed'] as const;
export const PlanState = z.enum(PLAN_STATES);
export type PlanState = z.infer<typeof PlanState>;

export const PlanTitle = z.string().trim().min(1).max(PLAN_TITLE_MAX);

const PlanTaskIds = z.array(TaskIdOrRef).min(1).max(PLAN_TASKS_MAX);
const Revision = z.int().min(1).max(REVISION_MAX);
const Count = z.int().min(0);

export const ProposePlanInput = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('archive'), title: PlanTitle, taskIds: PlanTaskIds }),
  z.strictObject({ kind: z.literal('move'), title: PlanTitle, taskIds: PlanTaskIds, toListId: ListId }),
  z.strictObject({ kind: z.literal('bulk_update'), title: PlanTitle, taskIds: PlanTaskIds, changes: BulkChanges }),
]);
export type ProposePlanInput = z.input<typeof ProposePlanInput>;
export type ParsedProposePlanInput = z.output<typeof ProposePlanInput>;

export const PlanTaskBefore = TaskChanges.omit({ title: true, descriptionMd: true }).extend({
  tagIds: z.array(TagId).optional(),
  fields: z.record(FieldId, FieldValue.nullable()).optional(),
});
export type PlanTaskBefore = z.infer<typeof PlanTaskBefore>;

export const PlanArchiveOperation = z.object({ kind: z.literal('archive'), taskId: TaskId, expectedRevision: Revision, subtaskCount: Count });
export const PlanMoveOperation = z.object({
  kind: z.literal('move'),
  taskId: TaskId,
  expectedRevision: Revision,
  subtaskCount: Count,
  fromListId: ListId,
  toListId: ListId,
  fromStatusId: StatusId,
  toStatusId: StatusId,
});
export const PlanUpdateOperation = z.object({
  kind: z.literal('update'),
  taskId: TaskId,
  expectedRevision: Revision,
  changes: BulkChanges,
  before: PlanTaskBefore,
});
export type PlanArchiveOperation = z.infer<typeof PlanArchiveOperation>;
export type PlanMoveOperation = z.infer<typeof PlanMoveOperation>;
export type PlanUpdateOperation = z.infer<typeof PlanUpdateOperation>;

export const PlanOperation = z.discriminatedUnion('kind', [PlanArchiveOperation, PlanMoveOperation, PlanUpdateOperation]);
export type PlanOperation = z.infer<typeof PlanOperation>;

export const PlanLabels = z.object({
  tasks: z.record(TaskId, z.object({ ref: TaskRef, title: z.string() })),
  lists: z.record(ListId, z.string()),
  statuses: z.record(StatusId, z.string()),
  actors: z.record(ActorId, z.string()),
  tags: z.record(TagId, z.string()),
  fields: z.record(FieldId, z.string()),
  options: z.record(FieldOptionId, z.string()),
});
export type PlanLabels = z.infer<typeof PlanLabels>;

export const PlanConflictTask = z.object({
  taskId: TaskId,
  expectedRevision: Revision,
  currentRevision: Revision.nullable(),
  archived: z.boolean(),
  actorId: ActorId.nullable(),
  at: IsoDateTime.nullable(),
});
export type PlanConflictTask = z.infer<typeof PlanConflictTask>;

export const PlanOutcome = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('applied'), operations: Count, tasks: Count, spawnedRefs: z.array(TaskRef) }),
  z.object({ kind: z.literal('conflict'), tasks: z.array(PlanConflictTask).min(1) }),
  z.object({ kind: z.literal('failed'), code: z.string().min(1) }),
]);
export type PlanOutcome = z.infer<typeof PlanOutcome>;

export const PlanOutput = z.object({
  id: PlanId,
  title: z.string(),
  kind: PlanKind,
  session: z.object({ id: AgentSessionId, name: z.string() }),
  agentActorId: ActorId,
  createdAt: IsoDateTime,
  expiresAt: IsoDateTime,
  state: PlanState,
  hash: z.string().regex(/^[0-9a-f]{64}$/),
  operations: z.array(PlanOperation).min(1).max(PLAN_TASKS_MAX),
  labels: PlanLabels,
  decidedByActorId: ActorId.nullable(),
  decidedAt: IsoDateTime.nullable(),
  outcome: PlanOutcome.nullable(),
});
export type PlanOutput = z.infer<typeof PlanOutput>;

export const ListPlansInput = z.object({
  state: PlanState.optional(),
  cursor: Cursor.nullish(),
  limit: z.int().min(1).max(PLANS_PAGE_LIMIT_MAX).default(PLANS_PAGE_LIMIT_MAX),
});
export type ListPlansInput = z.input<typeof ListPlansInput>;
export type ParsedListPlansInput = z.output<typeof ListPlansInput>;

export const ListPlansOutput = z.object({
  items: z.array(PlanOutput),
  nextCursor: z.string().nullable(),
  pendingCount: Count,
});
export type ListPlansOutput = z.infer<typeof ListPlansOutput>;

export const PlanDecisionResponse = z.object({ plan: PlanOutput, changed: z.boolean() });
export type PlanDecisionResponse = z.infer<typeof PlanDecisionResponse>;
