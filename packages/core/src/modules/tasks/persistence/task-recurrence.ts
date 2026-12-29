import {
  IanaTimeZone,
  notFound,
  SetTaskRecurrenceResponse,
  StoredRecurrence,
  TaskRecurrenceOutput,
  validation,
  type ExecutionContext,
  type ExecutionContextInput,
  type Recurrence,
  type SetTaskRecurrenceInput,
  type TaskOutput,
  type WorkspaceId,
} from '@physalis/contracts';
import { activity, items, tasks, users, workspaceMembers, type Database } from '@physalis/db';
import { SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, asc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { parseContext } from '../../../shared/domain/index.ts';
import type { SetTaskRecurrenceResult } from '../domain/results.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import {
  normalizeSetTaskRecurrenceInput,
  publicRecurrence,
  sameRecurrence,
  SET_RECURRENCE_OPERATION,
  SET_TASK_RECURRENCE_OPERATION,
  toStoredRecurrence,
} from '../domain/recurrence.ts';
import { localDate } from '../../../shared/domain/index.ts';
import { parseTaskLocator } from '../../../shared/domain/index.ts';
import { assertActorInWorkspace } from '../../../shared/persistence/index.ts';
import { personWrite } from '../../../shared/persistence/index.ts';
import { FEATURES, spanAttributes } from '../../../shared/persistence/index.ts';
import { findTask } from '../../../shared/persistence/index.ts';
import { assertTaskInReadScope, readTokenScope } from '../../../shared/persistence/index.ts';
import { inTransaction, type Transaction } from '../../../shared/persistence/index.ts';

const OwnerZone = z.object({ timeZone: IanaTimeZone });

export async function ownerTimeZone(tx: Transaction, workspaceId: WorkspaceId): Promise<string> {
  const owner = tx
    .select({ timeZone: users.timezone })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.role, 'owner')))
    .orderBy(asc(workspaceMembers.createdAt), asc(workspaceMembers.userId))
    .limit(1);
  const [row] = await tx.select({ timeZone: sql<string>`coalesce((${owner}), 'UTC')` }).from(sql`(select 1) as one`);
  return OwnerZone.parse(row).timeZone;
}

const RecurrenceRow = z.object({
  stored: StoredRecurrence.nullable(),
  spawnedTaskId: z.uuid().nullable(),
});

export type RecurrenceState = z.infer<typeof RecurrenceRow>;

export async function readRecurrenceState(tx: Transaction, workspaceId: WorkspaceId, taskId: string): Promise<RecurrenceState> {
  const [row] = await tx
    .select({ stored: tasks.recurrence, spawnedTaskId: tasks.recurrenceSpawnedTaskId })
    .from(tasks)
    .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.itemId, taskId)));
  return RecurrenceRow.parse(row);
}

export async function getTaskRecurrence(db: Database, context: ExecutionContextInput, idOrRef: string): Promise<TaskRecurrenceOutput> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.taskRecurrenceGet, spanAttributes(ctx, FEATURES.recurrence), async () => {
    const locator = parseTaskLocator(idOrRef);
    return inTransaction(db, async (tx) => {
      await assertActorInWorkspace(tx, ctx);
      const scope = await readTokenScope(tx, ctx);
      const task = await findTask(tx, ctx.workspaceId, locator.by === 'id' ? eq(items.id, locator.id) : eq(items.ref, locator.ref));
      if (task === undefined || task.archivedAt !== null) throw new DomainFailure(notFound('task'));
      await assertTaskInReadScope(tx, ctx.workspaceId, scope, task.id);
      const state = await readRecurrenceState(tx, ctx.workspaceId, task.id);
      return TaskRecurrenceOutput.parse({ taskId: task.id, recurrence: publicRecurrence(state.stored) });
    });
  });
}

export interface RecurrenceOrigin {
  readonly traceId: string | null;
  readonly sessionId: string | null;
  readonly compensatedActivityId?: string;
}

export async function writeRecurrence(
  tx: Transaction,
  ctx: ExecutionContext,
  task: Pick<TaskOutput, 'id' | 'dueDate'>,
  recurrence: Recurrence | null,
  now: Date,
  origin: RecurrenceOrigin,
): Promise<Recurrence | null> {
  const state = await readRecurrenceState(tx, ctx.workspaceId, task.id);
  const before = publicRecurrence(state.stored);
  const stored = toStoredRecurrence(recurrence, task.dueDate, localDate(now, await ownerTimeZone(tx, ctx.workspaceId)));
  const ruleChanged = !sameRecurrence(before, recurrence);
  if (ruleChanged || (state.stored?.anchorDay ?? null) !== (stored?.anchorDay ?? null)) {
    await tx
      .update(tasks)
      .set({ recurrence: stored })
      .where(and(eq(tasks.workspaceId, ctx.workspaceId), eq(tasks.itemId, task.id)));
  }
  if (ruleChanged) {
    await tx.insert(activity).values({
      workspaceId: ctx.workspaceId,
      actorId: ctx.actorId,
      operation: SET_RECURRENCE_OPERATION,
      itemId: task.id,
      before,
      after: recurrence,
      revision: null,
      traceId: origin.traceId,
      sessionId: origin.sessionId,
      compensatedActivityId: origin.compensatedActivityId ?? null,
    });
  }
  return before;
}

export function setTaskRecurrenceOutcome(
  db: Database,
  context: ExecutionContextInput,
  taskId: string,
  input: SetTaskRecurrenceInput,
  idempotencyKey: string,
  now: Date = new Date(),
): Promise<SetTaskRecurrenceResult> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.taskRecurrenceSet,
      operation: SET_TASK_RECURRENCE_OPERATION,
      normalize: () => normalizeSetTaskRecurrenceInput(taskId, input),
      responseSchema: SetTaskRecurrenceResponse,
      run: async (tx, ctx, request, traceId) => {
        const task = await findTask(tx, ctx.workspaceId, eq(items.id, request.taskId), 'no key update');
        if (task === undefined) throw new DomainFailure(notFound('task'));
        if (task.archivedAt !== null) throw new DomainFailure(validation([{ path: ['taskId'], code: 'task_archived' }]));

        await writeRecurrence(tx, ctx, task, request.recurrence, now, { traceId, sessionId: null });
        return SetTaskRecurrenceResponse.parse({ taskId: task.id, recurrence: request.recurrence });
      },
    },
    FEATURES.recurrence,
  );
}
