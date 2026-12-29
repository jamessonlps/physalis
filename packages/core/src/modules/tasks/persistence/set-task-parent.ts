import {
  conflict,
  notFound,
  SetTaskParentResponse,
  validation,
  type ExecutionContext,
  type ExecutionContextInput,
  type SetTaskParentInput,
  type TaskId,
  type WorkspaceId,
} from '@physalis/contracts';
import { activity, tasks, type Database } from '@physalis/db';
import { SPAN_NAMES } from '@physalis/telemetry';
import { and, eq } from 'drizzle-orm';
import type { SetTaskParentResult } from '../domain/results.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { assertParentChange, normalizeSetTaskParentInput, SET_TASK_PARENT_OPERATION, type NormalizedSetTaskParent } from '../domain/set-task-parent.ts';
import { executeIdempotentWrite } from '../../../shared/persistence/index.ts';
import { positionAtEnd } from './siblings.ts';
import { FEATURES } from '../../../shared/persistence/index.ts';
import { lockListPositions, lockWorkspaceStructure } from '../../../shared/persistence/index.ts';
import { applyPlaces, placedTasks, taskIdIn, type PlacedRow } from './task-places.ts';
import type { Transaction } from '../../../shared/persistence/index.ts';
import { resolveIndexingQueue, type IndexingQueue, type IndexingSource } from '../../../shared/persistence/index.ts';

function visible(task: PlacedRow | undefined, archived: ReparentOrigin['archived']): PlacedRow {
  if (task === undefined || task.deleted) throw new DomainFailure(notFound('task'));
  if (task.archived) throw new DomainFailure(archived === 'task_archived' ? validation([{ path: ['taskId'], code: 'task_archived' }]) : notFound('task'));
  return task;
}

async function hasSubtasks(tx: Transaction, workspaceId: WorkspaceId, taskId: TaskId): Promise<boolean> {
  const rows = await tx
    .select({ id: tasks.itemId })
    .from(tasks)
    .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.parentTaskId, taskId)))
    .limit(1);
  return rows.length > 0;
}

export interface ReparentOrigin {
  readonly traceId: string | null;
  readonly archived: 'not_found' | 'task_archived';
  readonly authorize: (task: PlacedRow) => Promise<string | null>;
}

export async function reparentTask(
  tx: Transaction,
  ctx: ExecutionContext,
  request: NormalizedSetTaskParent,
  origin: ReparentOrigin,
  indexing: IndexingQueue | null,
): Promise<SetTaskParentResponse> {
  await lockWorkspaceStructure(tx, ctx.workspaceId);
  const ids = request.parentTaskId === null ? [request.taskId] : [request.taskId, request.parentTaskId];
  const located = visible((await placedTasks(tx, ctx.workspaceId, taskIdIn([request.taskId]), false))[0], origin.archived);
  await lockListPositions(tx, ctx.workspaceId, located.listId);
  const locked = await placedTasks(tx, ctx.workspaceId, taskIdIn(ids), true);
  const task = visible(locked.find((row) => row.id === request.taskId), origin.archived);
  if (task.revision !== request.expectedRevision) throw new DomainFailure(conflict('revision'));
  const sessionId = await origin.authorize(task);
  const parent = locked.find((row) => row.id === request.parentTaskId && !row.deleted);
  assertParentChange({ request, task, parent, hasSubtasks: await hasSubtasks(tx, ctx.workspaceId, task.id) });

  const position = await positionAtEnd(tx, { workspaceId: ctx.workspaceId, listId: task.listId, parentTaskId: request.parentTaskId });
  const revisions = await applyPlaces(tx, ctx.workspaceId, [{ ...task, parentTaskId: request.parentTaskId, position }], indexing);
  const revision = revisions.get(task.id);
  await tx.insert(activity).values({
    workspaceId: ctx.workspaceId,
    actorId: ctx.actorId,
    operation: SET_TASK_PARENT_OPERATION,
    itemId: task.id,
    before: { parentTaskId: task.parentTaskId, position: task.position },
    after: { parentTaskId: request.parentTaskId, position },
    revision,
    traceId: origin.traceId,
    sessionId,
  });
  return SetTaskParentResponse.parse({ id: task.id, ref: task.ref, parentTaskId: request.parentTaskId, revision });
}

export async function setTaskParentOutcome(
  db: Database,
  context: ExecutionContextInput,
  input: SetTaskParentInput,
  idempotencyKey: string,
  indexingSource: IndexingSource | null = null,
): Promise<SetTaskParentResult> {
  return executeIdempotentWrite(db, context, idempotencyKey, {
    access: 'person',
    span: SPAN_NAMES.taskSetParent,
    feature: FEATURES.tasks,
    operation: SET_TASK_PARENT_OPERATION,
    normalize: () => normalizeSetTaskParentInput(input),
    hash: (request) => request,
    storedSchema: SetTaskParentResponse,
    prepare: () => resolveIndexingQueue(indexingSource),
    run: async ({ tx, ctx, request, traceId, prepared: indexing }) => {
      const response = await reparentTask(tx, ctx, request, { traceId, archived: 'not_found', authorize: () => Promise.resolve(null) }, indexing);
      return { stored: response, fresh: response };
    },
  });
}
