import {
  AGENT_TASK_REMINDERS_MAX,
  AgentReminder,
  CreateReminderResponse,
  forbidden,
  DeleteReminderResponse,
  IanaTimeZone,
  ListRemindersOutput,
  notFound,
  RetryReminderResponse,
  StatusGroup,
  validation,
  type ExecutionContext,
  type ExecutionContextInput,
  type Reminder,
  type ReminderTrigger,
  type TaskOutput,
  type WorkspaceId,
} from '@physalis/contracts';
import { activity, actors, items, reminders, statuses, users, type Database } from '@physalis/db';
import { SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { LockStrength } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import { parseContext } from '../../../shared/domain/index.ts';
import type { CreateReminderResult, DeleteReminderResult, RetryReminderResult } from '../domain/results.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import {
  ADD_REMINDER_OPERATION,
  assertReminderSchedulable,
  CREATE_REMINDER_OPERATION,
  DELETE_REMINDER_OPERATION,
  effectiveFireAt,
  normalizeCreateReminderInput,
  parseReminderId,
  RETRY_REMINDER_OPERATION,
} from '../domain/reminder.ts';
import { parseTaskLocator } from '../../../shared/domain/index.ts';
import { assertActorInWorkspace, assertUserActor } from '../../../shared/persistence/index.ts';
import { personWrite } from '../../../shared/persistence/index.ts';
import { REMINDER_COLUMNS, toReminder, triggerColumns, triggerOf } from './reminder-row.ts';
import { refreshReminderTimes } from './reminder-times.ts';
import { FEATURES, spanAttributes } from '../../../shared/persistence/index.ts';
import { findTask } from '../../../shared/persistence/index.ts';
import { assertTaskInReadScope, readTokenScope } from '../../../shared/persistence/index.ts';
import { inTransaction, type Transaction } from '../../../shared/persistence/index.ts';

const AuthorRow = z.object({ timeZone: IanaTimeZone });
const PersonRow = z.object({ actorId: z.uuid(), timeZone: IanaTimeZone });
const GroupRow = z.object({ group: StatusGroup });

async function authorTimeZone(tx: Transaction, ctx: ExecutionContext): Promise<string> {
  const [row] = await tx
    .select({ timeZone: users.timezone })
    .from(actors)
    .innerJoin(users, eq(users.id, actors.userId))
    .where(and(eq(actors.workspaceId, ctx.workspaceId), eq(actors.id, ctx.actorId)));
  return AuthorRow.parse(row).timeZone;
}

export interface ReminderOwner {
  readonly actorId: string;
  readonly timeZone: string;
}

export async function personReminderOwner(tx: Transaction, workspaceId: WorkspaceId, userId: string): Promise<ReminderOwner> {
  const [row] = await tx
    .select({ actorId: actors.id, timeZone: users.timezone })
    .from(actors)
    .innerJoin(users, eq(users.id, actors.userId))
    .where(and(eq(actors.workspaceId, workspaceId), eq(actors.userId, userId)));
  if (row === undefined) throw new DomainFailure(forbidden());
  return PersonRow.parse(row);
}

export async function scheduleReminder(tx: Transaction, ctx: ExecutionContext, task: TaskOutput, trigger: ReminderTrigger, owner: ReminderOwner, now: Date): Promise<Reminder> {
  assertReminderSchedulable(trigger, task.dueDate, owner.timeZone, now);
  const fireAt = effectiveFireAt(trigger, { dueDate: task.dueDate, statusGroup: await statusGroupOf(tx, task), archived: false, deleted: false }, owner.timeZone);
  const [row] = await tx
    .insert(reminders)
    .values({ workspaceId: ctx.workspaceId, itemId: task.id, authorActorId: owner.actorId, ...triggerColumns(trigger), fireAt, createdAt: now, updatedAt: now })
    .returning(REMINDER_COLUMNS);
  return toReminder(row);
}

export async function lockTaskReminder(tx: Transaction, workspaceId: WorkspaceId, taskId: string, reminderId: string): Promise<Reminder | undefined> {
  const [row] = await tx
    .select(REMINDER_COLUMNS)
    .from(reminders)
    .where(and(eq(reminders.workspaceId, workspaceId), eq(reminders.itemId, taskId), eq(reminders.id, reminderId), isNull(reminders.deletedAt)))
    .for('update');
  return row === undefined ? undefined : toReminder(row);
}

export async function markReminderRemoved(tx: Transaction, workspaceId: WorkspaceId, reminderId: string, now: Date): Promise<void> {
  await tx
    .update(reminders)
    .set({ deletedAt: now, updatedAt: now })
    .where(and(eq(reminders.workspaceId, workspaceId), eq(reminders.id, reminderId)));
}

const TouchedRow = z.object({ id: z.uuid(), taskId: z.uuid(), state: z.string(), removed: z.boolean(), timeZone: IanaTimeZone });

export interface TouchedReminder {
  readonly id: string;
  readonly taskId: string;
  readonly trigger: ReminderTrigger;
  readonly state: string;
  readonly removed: boolean;
  readonly timeZone: string;
}

export async function readTouchedReminders(tx: Transaction, workspaceId: WorkspaceId, ids: readonly string[], lock: boolean): Promise<TouchedReminder[]> {
  const query = tx
    .select({ ...REMINDER_COLUMNS, removed: sql<boolean>`${reminders.deletedAt} is not null`, timeZone: users.timezone })
    .from(reminders)
    .innerJoin(actors, and(eq(actors.workspaceId, reminders.workspaceId), eq(actors.id, reminders.authorActorId)))
    .innerJoin(users, eq(users.id, actors.userId))
    .where(and(eq(reminders.workspaceId, workspaceId), inArray(reminders.id, [...ids])))
    .orderBy(asc(reminders.id));
  const rows = lock ? await query.for('update', { of: reminders }) : await query;
  return rows.map((row) => ({ ...TouchedRow.parse(row), trigger: triggerOf(row) }));
}

export async function restoreRemovedReminder(tx: Transaction, workspaceId: WorkspaceId, reminder: Pick<TouchedReminder, 'id' | 'taskId'>): Promise<void> {
  await tx
    .update(reminders)
    .set({ deletedAt: null, updatedAt: sql`now()` })
    .where(and(eq(reminders.workspaceId, workspaceId), eq(reminders.id, reminder.id)));
  await refreshReminderTimes(tx, workspaceId, [reminder.taskId]);
}

export function agentReminder(reminder: Reminder): AgentReminder {
  return AgentReminder.parse({ id: reminder.id, trigger: reminder.trigger, fireAt: reminder.fireAt, state: reminder.state });
}

export async function listTaskReminderSummaries(db: Database, context: ExecutionContextInput, idOrRef: string): Promise<AgentReminder[]> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.reminderList, spanAttributes(ctx, FEATURES.reminders), async () =>
    inTransaction(db, async (tx) => {
      await assertActorInWorkspace(tx, ctx);
      const scope = await readTokenScope(tx, ctx);
      const task = await locateTask(tx, ctx, idOrRef);
      if (task.archivedAt !== null) throw new DomainFailure(notFound('task'));
      await assertTaskInReadScope(tx, ctx.workspaceId, scope, task.id);
      const rows = await tx
        .select(REMINDER_COLUMNS)
        .from(reminders)
        .where(and(eq(reminders.workspaceId, ctx.workspaceId), eq(reminders.itemId, task.id), isNull(reminders.deletedAt)))
        .orderBy(asc(reminders.createdAt), asc(reminders.id))
        .limit(AGENT_TASK_REMINDERS_MAX);
      return rows.map((row) => agentReminder(toReminder(row)));
    }),
  );
}

async function locateTask(tx: Transaction, ctx: ExecutionContext, idOrRef: string, lock?: LockStrength): Promise<TaskOutput> {
  const locator = parseTaskLocator(idOrRef);
  const task = await findTask(tx, ctx.workspaceId, locator.by === 'id' ? eq(items.id, locator.id) : eq(items.ref, locator.ref), lock);
  if (task === undefined) throw new DomainFailure(notFound('task'));
  return task;
}

async function statusGroupOf(tx: Transaction, task: TaskOutput): Promise<StatusGroup> {
  const [row] = await tx
    .select({ group: statuses.group })
    .from(statuses)
    .where(and(eq(statuses.workspaceId, task.workspaceId), eq(statuses.id, task.statusId)));
  return GroupRow.parse(row).group;
}

async function lockReminder(tx: Transaction, ctx: ExecutionContext, reminderId: string) {
  const [row] = await tx
    .select(REMINDER_COLUMNS)
    .from(reminders)
    .innerJoin(items, and(eq(items.workspaceId, reminders.workspaceId), eq(items.id, reminders.itemId), isNull(items.deletedAt)))
    .where(and(eq(reminders.workspaceId, ctx.workspaceId), eq(reminders.id, reminderId), isNull(reminders.deletedAt)))
    .for('update', { of: reminders });
  if (row === undefined) throw new DomainFailure(notFound('reminder'));
  return toReminder(row);
}

export async function listReminders(db: Database, context: ExecutionContextInput, idOrRef: string): Promise<ListRemindersOutput> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.reminderList, spanAttributes(ctx, FEATURES.reminders), async () =>
    inTransaction(db, async (tx) => {
      await assertUserActor(tx, ctx);
      const task = await locateTask(tx, ctx, idOrRef);
      if (task.archivedAt !== null) throw new DomainFailure(notFound('task'));
      const rows = await tx
        .select(REMINDER_COLUMNS)
        .from(reminders)
        .where(and(eq(reminders.workspaceId, ctx.workspaceId), eq(reminders.itemId, task.id), isNull(reminders.deletedAt)))
        .orderBy(asc(reminders.createdAt), asc(reminders.id));
      return ListRemindersOutput.parse({ items: rows.map(toReminder) });
    }),
  );
}

export function createReminderOutcome(
  db: Database,
  context: ExecutionContextInput,
  idOrRef: string,
  input: unknown,
  idempotencyKey: string,
  now: Date,
): Promise<CreateReminderResult> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.reminderCreate,
      operation: CREATE_REMINDER_OPERATION,
      normalize: () => normalizeCreateReminderInput(idOrRef, input),
      responseSchema: CreateReminderResponse,
      run: async (tx, ctx, request, traceId) => {
        const task = await locateTask(tx, ctx, request.task, 'share');
        if (task.archivedAt !== null) throw new DomainFailure(validation([{ path: ['taskId'], code: 'task_archived' }]));
        const reminder = await scheduleReminder(tx, ctx, task, request.trigger, { actorId: ctx.actorId, timeZone: await authorTimeZone(tx, ctx) }, now);
        await tx.insert(activity).values({
          workspaceId: ctx.workspaceId,
          actorId: ctx.actorId,
          operation: ADD_REMINDER_OPERATION,
          itemId: task.id,
          before: null,
          after: request.trigger,
          revision: null,
          traceId,
          sessionId: null,
        });
        return reminder;
      },
    },
    FEATURES.reminders,
  );
}

export function deleteReminderOutcome(
  db: Database,
  context: ExecutionContextInput,
  reminderId: string,
  idempotencyKey: string,
  now: Date,
): Promise<DeleteReminderResult> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.reminderDelete,
      operation: DELETE_REMINDER_OPERATION,
      normalize: () => ({ reminderId: parseReminderId(reminderId) }),
      responseSchema: DeleteReminderResponse,
      run: async (tx, ctx, request) => {
        const current = await lockReminder(tx, ctx, request.reminderId);
        await markReminderRemoved(tx, ctx.workspaceId, current.id, now);
        return DeleteReminderResponse.parse({ id: current.id });
      },
    },
    FEATURES.reminders,
  );
}

export function retryReminderOutcome(
  db: Database,
  context: ExecutionContextInput,
  reminderId: string,
  idempotencyKey: string,
  now: Date,
): Promise<RetryReminderResult> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.reminderRetry,
      operation: RETRY_REMINDER_OPERATION,
      normalize: () => ({ reminderId: parseReminderId(reminderId) }),
      responseSchema: RetryReminderResponse,
      run: async (tx, ctx, request) => {
        const current = await lockReminder(tx, ctx, request.reminderId);
        if (current.state !== 'failed') throw new DomainFailure(validation([{ path: ['reminderId'], code: 'not_failed' }]));
        const [row] = await tx
          .update(reminders)
          .set({ state: 'scheduled', fireAt: now, sentAt: null, errorCode: null, attempts: 0, updatedAt: sql`now()` })
          .where(and(eq(reminders.workspaceId, ctx.workspaceId), eq(reminders.id, current.id)))
          .returning(REMINDER_COLUMNS);
        return toReminder(row);
      },
    },
    FEATURES.reminders,
  );
}
