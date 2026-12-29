import {
  CreateTaskResponse,
  TASK_REF_PREFIX,
  type AgentCreateTaskInput,
  type CreateTaskInput,
  type ExecutionContext,
  type ExecutionContextInput,
  type TaskOutput,
} from '@physalis/contracts';
import { activity, items, tasks, type Database } from '@physalis/db';
import { SPAN_NAMES } from '@physalis/telemetry';
import { z } from 'zod';
import type { CreateTaskAndReadResult, CreateTaskResult } from '../domain/results.ts';
import { CREATE_TASK_OPERATION, normalizeCreateTaskInput, type NormalizedCreateTask } from '../domain/create-task.ts';
import { formatTaskRef, SCOPE_OF_WRITE } from '../../../shared/domain/index.ts';
import { assertActorExists } from '../../../shared/persistence/index.ts';
import { assertParentAccepts } from './access.ts';
import { locateList, resolveStatus } from '../../hierarchy/index.ts';
import { executeIdempotentWrite, NO_EXISTING_TARGET } from '../../../shared/persistence/index.ts';
import type { PersonOrAgentModeWrite } from '../../../shared/persistence/index.ts';
import { findDuplicate, sourceColumns } from '../../../shared/persistence/index.ts';
import { applyTagIds, ensureTagIdsByName } from '../../task-content/index.ts';
import { searchVector } from '../../../shared/persistence/index.ts';
import { FEATURES } from '../../../shared/persistence/index.ts';
import { getTask } from './read-task.ts';
import { positionAtEnd } from './siblings.ts';
import { allocateRefNumber, lockListPositions, lockWorkspaceStructure } from '../../../shared/persistence/index.ts';
import { ITEM_ROW_COLUMNS, TASK_COLUMNS, toTaskOutput } from '../../../shared/persistence/index.ts';
import { enqueueIndexing, resolveIndexingQueue, type IndexingQueue, type IndexingSource } from '../../../shared/persistence/index.ts';
import type { Transaction } from '../../../shared/persistence/index.ts';

const InsertedItem = z.object({ id: z.uuid() });

export async function createTask(
  db: Database,
  context: ExecutionContextInput,
  input: AgentCreateTaskInput,
  idempotencyKey: string,
  now?: Date,
): Promise<CreateTaskResponse> {
  return (await createTaskOutcome(db, context, input, idempotencyKey, now)).response;
}

export async function createTaskOutcome(
  db: Database,
  context: ExecutionContextInput,
  input: AgentCreateTaskInput,
  idempotencyKey: string,
  now: Date = new Date(),
  indexingSource: IndexingSource | null = null,
): Promise<CreateTaskResult> {
  return executeIdempotentWrite(db, context, idempotencyKey, createTaskWrite(input, now, indexingSource, (inserted) => inserted.response));
}

export async function createTaskAndRead(
  db: Database,
  context: ExecutionContextInput,
  input: CreateTaskInput,
  idempotencyKey: string,
  now: Date = new Date(),
  indexingSource: IndexingSource | null = null,
): Promise<CreateTaskAndReadResult> {
  const outcome = await executeIdempotentWrite(db, context, idempotencyKey, createTaskWrite(input, now, indexingSource, (inserted) => inserted.task));
  if (!outcome.replayed) return { task: outcome.response, replayed: false };
  return { task: await getTask(db, context, outcome.response.id), replayed: true };
}

function createTaskWrite<Fresh>(
  input: AgentCreateTaskInput,
  now: Date,
  indexingSource: IndexingSource | null,
  fresh: (inserted: InsertedTask) => Fresh,
): PersonOrAgentModeWrite<NormalizedCreateTask, CreateTaskResponse, Fresh, IndexingQueue | null> {
  return {
    access: 'person-or-agent',
    scopes: SCOPE_OF_WRITE.create_task,
    now,
    tokenTargets: NO_EXISTING_TARGET,
    span: SPAN_NAMES.taskCreate,
    feature: FEATURES.tasks,
    operation: CREATE_TASK_OPERATION,
    normalize: () => normalizeCreateTaskInput(input),
    hash: (task) => task,
    storedSchema: CreateTaskResponse,
    prepare: () => resolveIndexingQueue(indexingSource),
    run: async ({ tx, ctx, request: task, traceId, gate, prepared: indexing }) => {
      const agent = await gate.authorize();
      await lockWorkspaceStructure(tx, ctx.workspaceId);
      const chain = await locateList(tx, ctx.workspaceId, task.listId);
      if (task.source !== null) {
        const duplicate = await findDuplicate(tx, ctx, agent.write, task.source, 'task', chain);
        if (duplicate !== null) {
          return { replay: CreateTaskResponse.parse({ id: duplicate.id, ref: duplicate.ref, revision: duplicate.revision }) };
        }
      }
      await lockListPositions(tx, ctx.workspaceId, task.listId);
      const sessionId = await agent.charge(() => Promise.resolve(chain));
      const inserted = await insertTaskRow(tx, ctx, task, { traceId, sessionId, indexing });
      return { stored: inserted.response, fresh: fresh(inserted) };
    },
  };
}

export interface TaskInsertEffects {
  readonly traceId: string | null;
  readonly sessionId: string | null;
  readonly indexing: IndexingQueue | null;
}

interface InsertedTask {
  readonly response: CreateTaskResponse;
  readonly task: TaskOutput;
}

export async function insertTask(tx: Transaction, ctx: ExecutionContext, task: NormalizedCreateTask, effects: TaskInsertEffects): Promise<CreateTaskResponse> {
  return (await insertTaskRow(tx, ctx, task, effects)).response;
}

async function insertTaskRow(tx: Transaction, ctx: ExecutionContext, task: NormalizedCreateTask, effects: TaskInsertEffects): Promise<InsertedTask> {
  const { traceId, sessionId } = effects;
  const statusId = await resolveStatus(tx, ctx.workspaceId, task.listId, task.statusId);
  const parentTaskId = task.parentTaskId === null ? null : await assertParentAccepts(tx, ctx.workspaceId, task.listId, task.parentTaskId);
  if (task.assigneeActorId !== null) await assertActorExists(tx, ctx.workspaceId, task.assigneeActorId);
  const position = await positionAtEnd(tx, { workspaceId: ctx.workspaceId, listId: task.listId, parentTaskId });
  const ref = formatTaskRef(await allocateRefNumber(tx, ctx.workspaceId, TASK_REF_PREFIX));

  const [item] = await tx
    .insert(items)
    .values({ workspaceId: ctx.workspaceId, type: 'task', title: task.title, ref, revision: 1, authorActorId: ctx.actorId, ...sourceColumns(task.source) })
    .returning(ITEM_ROW_COLUMNS);
  const { id } = InsertedItem.parse(item);
  const [taskRow] = await tx
    .insert(tasks)
    .values({
      itemId: id,
      workspaceId: ctx.workspaceId,
      listId: task.listId,
      parentTaskId,
      descriptionMd: task.descriptionMd,
      statusId,
      taskType: task.taskType,
      priority: task.priority,
      startDate: task.startDate,
      dueDate: task.dueDate,
      assigneeActorId: task.assigneeActorId,
      estimateMinutes: task.estimateMinutes,
      position,
      tsv: searchVector(task.title, task.descriptionMd),
    })
    .returning(TASK_COLUMNS);
  const created = toTaskOutput({ ...item, ...taskRow, updatedByActorId: ctx.actorId });

  await tx.insert(activity).values({
    workspaceId: ctx.workspaceId,
    actorId: ctx.actorId,
    operation: CREATE_TASK_OPERATION,
    itemId: id,
    before: null,
    after: created,
    revision: created.revision,
    traceId,
    sessionId,
  });
  await applyTagIds(tx, ctx, id, await ensureTagIdsByName(tx, ctx, task.tags, { traceId, sessionId }));
  await enqueueIndexing(tx, effects.indexing, ctx.workspaceId, [id]);
  return { response: CreateTaskResponse.parse({ id: created.id, ref: created.ref, revision: created.revision }), task: created };
}
