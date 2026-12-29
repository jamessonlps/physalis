import {
  AgentSessionId,
  ListId,
  notFound,
  PlanLabels,
  PlanId,
  PlanOutput,
  StatusId,
  TaskOutput,
  TaskRef,
  TASKS_IN_DIFFERENT_LISTS,
  validation,
  type ExecutionContext,
  type ExecutionContextInput,
  type PlanOperation,
  type PlanUpdateOperation,
  type ProposePlanInput,
  type ValidationIssue,
  type WorkspaceId,
} from '@physalis/contracts';
import { actors, fieldDefs, fieldOptions, folders, items, lists, mutationPlans, spaces, statuses, tags, tasks, type Database } from '@physalis/db';
import { SPAN_NAMES } from '@physalis/telemetry';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { TargetChain } from '../../../shared/domain/index.ts';
import { planArchiveTasks, TASK_ARCHIVED } from '../../tasks/index.ts';
import type { ProposePlanResult } from '../domain/results.ts';
import { DomainFailure, SCOPE_OF_WRITE } from '../../../shared/domain/index.ts';
import { planMoveTasks } from '../../tasks/index.ts';
import { joinListPath } from '../../hierarchy/index.ts';
import {
  planExpiresAt,
  planHash,
  planUpdateOperation,
  PROPOSE_PLAN_OPERATION,
  proposeRequestValue,
  sortOperations,
  normalizeProposePlanInput,
  repeatedTaskIssues,
  withResolvedTasks,
  type ResolvedProposePlan,
} from '../domain/plans.ts';
import { chainFrom, chargeAgentWriteChains, folderPathNames } from '../../../shared/persistence/index.ts';
import { assertRequestAccepted, stateOf } from '../../tasks/index.ts';
import { assertTaskLocatorsInScope, executeIdempotentWrite, prepareNothing, resolveTaskLocators, rootOnly } from '../../../shared/persistence/index.ts';
import { listStatuses, withGroups } from '../../tasks/index.ts';
import { PlanRow, readPlanRow, toPlanOutput } from './read-plans.ts';
import { FEATURES } from '../../../shared/persistence/index.ts';
import { fieldValuesOf, tagIdsOf } from '../../tasks/index.ts';
import { placedTasks, taskOrChildOf } from '../../tasks/index.ts';
import { ITEM_COLUMNS, TASK_COLUMNS, toTaskOutput } from '../../../shared/persistence/index.ts';
import type { Transaction } from '../../../shared/persistence/index.ts';

type Targets = ReadonlyMap<string, TaskOutput>;

async function readTargets(tx: Transaction, workspaceId: WorkspaceId, taskIds: readonly string[]): Promise<Map<string, TaskOutput>> {
  const rows = await tx
    .select({ ...ITEM_COLUMNS, ...TASK_COLUMNS })
    .from(items)
    .innerJoin(tasks, and(eq(tasks.workspaceId, items.workspaceId), eq(tasks.itemId, items.id)))
    .where(and(eq(items.workspaceId, workspaceId), isNull(items.deletedAt), inArray(items.id, [...taskIds])));
  return new Map(rows.map((row) => toTaskOutput(row)).map((task) => [task.id, task]));
}

const ListRow = z.object({ id: ListId, spaceId: z.uuid(), folderPath: z.array(z.uuid()).nullable(), archived: z.boolean() });
type ListRow = z.infer<typeof ListRow>;

async function readLists(tx: Transaction, workspaceId: WorkspaceId, listIds: readonly string[]): Promise<Map<string, ListRow>> {
  const rows = await tx
    .select({ id: lists.id, spaceId: lists.spaceId, folderPath: folders.pathIds, archived: sql<boolean>`${lists.archivedAt} is not null` })
    .from(lists)
    .leftJoin(folders, and(eq(folders.workspaceId, lists.workspaceId), eq(folders.id, lists.folderId)))
    .where(and(eq(lists.workspaceId, workspaceId), inArray(lists.id, [...new Set(listIds)])));
  return new Map(rows.map((row) => ListRow.parse(row)).map((row) => [row.id, row]));
}

function chainOf(list: ListRow | undefined): TargetChain {
  const found = ListRow.parse(list);
  return chainFrom(found.spaceId, found.folderPath, found.id);
}

interface Planned {
  readonly operations: PlanOperation[];
  readonly listIds: readonly string[];
  readonly statusIds: readonly string[];
  readonly actorIds: readonly string[];
  readonly tagIds: readonly string[];
  readonly fieldIds: readonly string[];
  readonly values: readonly unknown[];
}

const NO_IDS = { listIds: [], statusIds: [], actorIds: [], tagIds: [], fieldIds: [], values: [] } as const;

function positionOf(request: ResolvedProposePlan): (taskId: string) => number {
  const indexes = new Map(request.taskIds.map((taskId, index): [string, number] => [taskId, index]));
  return (taskId) => z.int().parse(indexes.get(taskId));
}

function refuse(issues: readonly ValidationIssue[]): void {
  if (issues.length > 0) throw new DomainFailure(validation(issues));
}

function targetOf(targets: Targets, taskId: string): TaskOutput {
  return TaskOutput.parse(targets.get(taskId));
}

async function planArchive(tx: Transaction, ctx: ExecutionContext, request: ResolvedProposePlan, targets: Targets): Promise<Planned> {
  const rows = await placedTasks(tx, ctx.workspaceId, taskOrChildOf(request.taskIds, request.taskIds), false);
  const requested = request.taskIds.map((taskId) => ({ taskId, expectedRevision: targetOf(targets, taskId).revision }));
  const plan = planArchiveTasks({
    request: { tasks: requested },
    rows: rows.map((row) => ({ ...row, ref: TaskRef.parse(row.ref) })),
    indexOf: positionOf(request),
  });
  const inPlan = new Set<string>(request.taskIds);
  const operations = requested.map(({ taskId, expectedRevision }): PlanOperation => {
    const subtaskCount = plan.tasks.filter((task) => task.parentTaskId === taskId && !inPlan.has(task.id)).length;
    return { kind: 'archive', taskId, expectedRevision, subtaskCount };
  });
  return { ...NO_IDS, operations };
}

async function planMove(
  tx: Transaction,
  ctx: ExecutionContext,
  request: Extract<ResolvedProposePlan, { kind: 'move' }>,
  targets: Targets,
): Promise<Planned> {
  const position = positionOf(request);
  refuse(request.taskIds.flatMap((taskId) => (targetOf(targets, taskId).listId === request.toListId ? [{ path: ['taskIds', position(taskId)], code: 'same_list' }] : [])));
  const inPlan = new Set<string>(request.taskIds);
  const rootIds = request.taskIds.filter((taskId) => {
    const parent = targetOf(targets, taskId).parentTaskId;
    return parent === null || !inPlan.has(parent);
  });
  const rows = await withGroups(tx, ctx.workspaceId, await placedTasks(tx, ctx.workspaceId, taskOrChildOf(request.taskIds, rootIds), false));
  const destination = await listStatuses(tx, ctx.workspaceId, request.toListId);
  const withDefault = new Set(destination.filter((status) => status.isDefault).map((status) => status.group));
  if (rows.some((row) => (inPlan.has(row.id) || (!row.archived && !row.deleted)) && !withDefault.has(row.statusGroup))) {
    refuse([{ path: ['toListId'], code: 'status_mapping' }]);
  }
  const planned = planMoveTasks({
    request: {
      tasks: request.taskIds.map((taskId) => ({ taskId, expectedRevision: targetOf(targets, taskId).revision })),
      toListId: request.toListId,
      statusMap: null,
    },
    rows,
    lockedListOf: new Map(request.taskIds.map((taskId) => [taskId, targetOf(targets, taskId).listId])),
    destination,
  });
  const statusOf = new Map(planned.tasks.map((entry): [string, StatusId] => [entry.task.id, entry.statusId]));
  const operations = request.taskIds.map((taskId): PlanOperation => {
    const task = targetOf(targets, taskId);
    const subtaskCount = planned.tasks.filter((entry) => entry.rootTaskId === taskId && !entry.isRoot && entry.visible && !inPlan.has(entry.task.id)).length;
    return {
      kind: 'move',
      taskId: task.id,
      expectedRevision: task.revision,
      subtaskCount,
      fromListId: task.listId,
      toListId: request.toListId,
      fromStatusId: task.statusId,
      toStatusId: StatusId.parse(statusOf.get(taskId)),
    };
  });
  return {
    ...NO_IDS,
    operations,
    listIds: [...request.taskIds.map((taskId) => targetOf(targets, taskId).listId), request.toListId],
    statusIds: request.taskIds.flatMap((taskId) => [targetOf(targets, taskId).statusId, StatusId.parse(statusOf.get(taskId))]),
  };
}

async function planBulk(
  tx: Transaction,
  ctx: ExecutionContext,
  request: Extract<ResolvedProposePlan, { kind: 'bulk_update' }>,
  targets: Targets,
): Promise<Planned> {
  const listIds = [...new Set(request.taskIds.map((taskId) => targetOf(targets, taskId).listId))];
  if (listIds.length > 1) refuse([{ path: ['taskIds'], code: TASKS_IN_DIFFERENT_LISTS }]);
  const listId = ListId.parse(listIds[0]);
  const requested = request.taskIds.map((taskId) => ({ taskId, expectedRevision: targetOf(targets, taskId).revision }));
  const fieldWrites = await assertRequestAccepted(tx, ctx.workspaceId, listId, { tasks: requested, changes: request.changes });
  const tagIds = await tagIdsOf(tx, ctx.workspaceId, request.taskIds);
  const values = await fieldValuesOf(
    tx,
    ctx.workspaceId,
    request.taskIds,
    fieldWrites.map((write) => write.fieldId),
  );
  const issues: ValidationIssue[] = [];
  const operations: PlanUpdateOperation[] = [];
  request.taskIds.forEach((taskId, index) => {
    const task = targetOf(targets, taskId);
    const planned = planUpdateOperation(stateOf(task, listId, tagIds, values), request.changes, fieldWrites);
    if (planned.kind === 'refused') issues.push({ path: ['taskIds', index], code: planned.code });
    else operations.push({ kind: 'update', taskId: task.id, expectedRevision: task.revision, changes: planned.changes, before: planned.before });
  });
  refuse(issues);
  const before = operations.map((operation) => operation.before);
  const changes = operations.map((operation) => operation.changes);
  const sides = [...changes, ...before];
  return {
    operations,
    listIds: [],
    statusIds: sides.flatMap((side) => (side.statusId === undefined ? [] : [side.statusId])),
    actorIds: sides.flatMap((side) => (side.assigneeActorId === undefined || side.assigneeActorId === null ? [] : [side.assigneeActorId])),
    tagIds: [...changes.flatMap((side) => [...(side.addTagIds ?? []), ...(side.removeTagIds ?? [])]), ...before.flatMap((side) => side.tagIds ?? [])],
    fieldIds: changes.flatMap((side) => (side.fields ?? []).map((field) => field.fieldId)),
    values: [...changes.flatMap((side) => (side.fields ?? []).map((field) => field.value)), ...before.flatMap((side) => Object.values(side.fields ?? {}))],
  };
}

const NameRow = z.object({ id: z.uuid(), name: z.string() });

async function namesOf(ids: readonly string[], query: (ids: string[]) => Promise<unknown[]>): Promise<Record<string, string>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return {};
  const rows = (await query(unique)).map((row) => NameRow.parse(row));
  return Object.fromEntries(rows.map((row) => [row.id, row.name]));
}

const PathRow = z.object({ id: z.uuid(), space: z.string(), folders: z.array(z.string()), list: z.string() });

async function readLabels(tx: Transaction, workspaceId: WorkspaceId, targets: Targets, planned: Planned): Promise<PlanLabels> {
  const ws = workspaceId;
  const pathRows = await namesOf(planned.listIds, async (ids) => {
    const rows = await tx
      .select({ id: lists.id, space: spaces.name, folders: folderPathNames(folders.pathIds), list: lists.name })
      .from(lists)
      .innerJoin(spaces, and(eq(spaces.workspaceId, lists.workspaceId), eq(spaces.id, lists.spaceId)))
      .leftJoin(folders, and(eq(folders.workspaceId, lists.workspaceId), eq(folders.id, lists.folderId)))
      .where(and(eq(lists.workspaceId, ws), inArray(lists.id, ids)));
    return rows.map((row) => PathRow.parse(row)).map((row) => ({ id: row.id, name: joinListPath(row.space, row.folders, row.list) }));
  });
  const optionIds = planned.values.flatMap((value) => {
    const parsed = z.uuid().safeParse(value);
    return parsed.success ? [parsed.data] : [];
  });
  return PlanLabels.parse({
    tasks: Object.fromEntries(
      planned.operations.map((operation) => {
        const task = targetOf(targets, operation.taskId);
        return [task.id, { ref: task.ref, title: task.title }];
      }),
    ),
    lists: pathRows,
    statuses: await namesOf(planned.statusIds, (ids) =>
      tx
        .select({ id: statuses.id, name: statuses.name })
        .from(statuses)
        .where(and(eq(statuses.workspaceId, ws), inArray(statuses.id, ids))),
    ),
    actors: await namesOf(planned.actorIds, (ids) =>
      tx
        .select({ id: actors.id, name: actors.name })
        .from(actors)
        .where(and(eq(actors.workspaceId, ws), inArray(actors.id, ids))),
    ),
    tags: await namesOf(planned.tagIds, (ids) =>
      tx
        .select({ id: tags.id, name: tags.name })
        .from(tags)
        .where(and(eq(tags.workspaceId, ws), inArray(tags.id, ids))),
    ),
    fields: await namesOf(planned.fieldIds, (ids) =>
      tx
        .select({ id: fieldDefs.id, name: fieldDefs.name })
        .from(fieldDefs)
        .where(and(eq(fieldDefs.workspaceId, ws), inArray(fieldDefs.id, ids))),
    ),
    options: await namesOf(planned.fieldIds.length === 0 ? [] : optionIds, (ids) =>
      tx
        .select({ id: fieldOptions.id, name: fieldOptions.label })
        .from(fieldOptions)
        .where(and(eq(fieldOptions.workspaceId, ws), inArray(fieldOptions.fieldId, [...planned.fieldIds]), inArray(fieldOptions.id, ids))),
    ),
  });
}

const InsertedPlan = z.object({ id: z.uuid() });

export async function proposePlanOutcome(
  db: Database,
  context: ExecutionContextInput,
  input: ProposePlanInput,
  idempotencyKey: string,
  now: Date = new Date(),
): Promise<ProposePlanResult> {
  return executeIdempotentWrite(db, context, idempotencyKey, {
    access: 'agent',
    scopes: SCOPE_OF_WRITE.propose_plan,
    now,
    tokenTargets: (tx, ctx, request, scope) => assertTaskLocatorsInScope(tx, ctx.workspaceId, rootOnly(scope), request.taskIds),
    span: SPAN_NAMES.planPropose,
    feature: FEATURES.plans,
    operation: PROPOSE_PLAN_OPERATION,
    normalize: () => normalizeProposePlanInput(input),
    hash: proposeRequestValue,
    storedSchema: PlanOutput,
    prepare: prepareNothing,
    run: async ({ tx, ctx, request: proposed, gate, recordActivity }) => {
      const agent = await gate.authorize();
      const taskIds = await resolveTaskLocators(tx, ctx.workspaceId, proposed.taskIds);
      refuse(repeatedTaskIssues(taskIds));
      const request = withResolvedTasks(proposed, taskIds);
      const targets = await readTargets(tx, ctx.workspaceId, request.taskIds);
      if (targets.size !== request.taskIds.length) throw new DomainFailure(notFound('task'));
      const taskLists = request.taskIds.map((taskId) => targetOf(targets, taskId).listId);
      const listRows = await readLists(tx, ctx.workspaceId, request.kind === 'move' ? [...taskLists, request.toListId] : taskLists);
      if (request.kind === 'move') {
        const destination = listRows.get(request.toListId);
        if (destination === undefined || destination.archived) throw new DomainFailure(notFound('list'));
      }
      const chains = [...new Set(request.kind === 'move' ? [...taskLists, request.toListId] : taskLists)].map((listId) => chainOf(listRows.get(listId)));
      const sessionId = AgentSessionId.parse(await chargeAgentWriteChains(tx, agent.write, () => Promise.resolve(chains)));

      refuse(request.taskIds.flatMap((taskId, index) => (targetOf(targets, taskId).archivedAt === null ? [] : [{ path: ['taskIds', index], code: TASK_ARCHIVED }])));
      const planned =
        request.kind === 'archive'
          ? await planArchive(tx, ctx, request, targets)
          : request.kind === 'move'
            ? await planMove(tx, ctx, request, targets)
            : await planBulk(tx, ctx, request, targets);
      const labels = await readLabels(tx, ctx.workspaceId, targets, planned);
      const operations = sortOperations(planned.operations);
      const hash = planHash({ kind: request.kind, title: request.title, operations, labels });
      const [inserted] = await tx
        .insert(mutationPlans)
        .values({
          workspaceId: ctx.workspaceId,
          sessionId,
          agentActorId: ctx.actorId,
          kind: request.kind,
          title: request.title,
          operations,
          labels,
          hash,
          state: 'pending',
          createdAt: now,
          expiresAt: planExpiresAt(now),
        })
        .returning({ id: mutationPlans.id });
      const planId = InsertedPlan.parse(inserted).id;
      await recordActivity({
        operation: PROPOSE_PLAN_OPERATION,
        itemId: null,
        before: null,
        after: { planId, kind: request.kind, operations },
        revision: null,
        sessionId,
      });
      const row = await readPlanRow(tx, ctx.workspaceId, PlanId.parse(planId), false);
      const response = toPlanOutput(PlanRow.parse(row), now);
      return { stored: response, fresh: response };
    },
  });
}
