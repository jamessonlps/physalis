import {
  Checklist,
  ChecklistId,
  CreateChecklistResponse,
  DeleteChecklistResponse,
  ListChecklistsOutput,
  notFound,
  RenameChecklistResponse,
  validation,
  type CreateChecklistInput,
  type ExecutionContext,
  type ExecutionContextInput,
  type RenameChecklistInput,
  TaskId,
  type WorkspaceId,
} from '@physalis/contracts';
import { activity, checklistItems, checklists, items, type Database } from '@physalis/db';
import { SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, asc, count, eq, inArray, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import {
  CREATE_CHECKLIST_OPERATION,
  DELETE_CHECKLIST_OPERATION,
  normalizeCreateChecklistInput,
  normalizeDeleteChecklistInput,
  normalizeRenameChecklistInput,
  RENAME_CHECKLIST_OPERATION,
} from '../domain/checklists.ts';
import { parseContext } from '../../../shared/domain/index.ts';
import type { ChecklistResult, DeleteChecklistResult } from '../domain/results.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { parseTaskLocator } from '../../../shared/domain/index.ts';
import { assertActorInWorkspace } from '../../../shared/persistence/index.ts';
import { personWrite } from '../../../shared/persistence/index.ts';
import { FEATURES, spanAttributes } from '../../../shared/persistence/index.ts';
import { findTask } from '../../../shared/persistence/index.ts';
import { inTransaction, type Transaction } from '../../../shared/persistence/index.ts';

const ChecklistRow = z.object({ id: z.uuid(), title: z.string() });
const ItemRow = z.object({ id: z.uuid(), checklistId: z.uuid(), text: z.string(), done: z.boolean() });

export async function readChecklistsWhere(tx: Transaction, workspaceId: WorkspaceId, condition: SQL): Promise<Checklist[]> {
  const rows = (
    await tx
      .select({ id: checklists.id, title: checklists.title })
      .from(checklists)
      .where(and(eq(checklists.workspaceId, workspaceId), condition))
      .orderBy(asc(checklists.createdAt), asc(checklists.id))
  ).map((row) => ChecklistRow.parse(row));
  if (rows.length === 0) return [];
  const itemRows = (
    await tx
      .select({ id: checklistItems.id, checklistId: checklistItems.checklistId, text: checklistItems.text, done: checklistItems.done })
      .from(checklistItems)
      .where(
        and(
          eq(checklistItems.workspaceId, workspaceId),
          inArray(
            checklistItems.checklistId,
            rows.map((row) => row.id),
          ),
        ),
      )
      .orderBy(asc(checklistItems.position), asc(checklistItems.id))
  ).map((row) => ItemRow.parse(row));
  return rows.map((row) =>
    Checklist.parse({
      id: row.id,
      title: row.title,
      items: itemRows.filter((item) => item.checklistId === row.id).map(({ id, text, done }) => ({ id, text, done })),
    }),
  );
}

export async function readChecklist(tx: Transaction, workspaceId: WorkspaceId, checklistId: ChecklistId): Promise<Checklist> {
  const [found] = await readChecklistsWhere(tx, workspaceId, eq(checklists.id, checklistId));
  return Checklist.parse(found);
}

async function lockWritableTask(tx: Transaction, workspaceId: WorkspaceId, taskId: TaskId, missing: 'task' | 'checklist') {
  const task = await findTask(tx, workspaceId, eq(items.id, taskId), 'no key update');
  if (task === undefined) throw new DomainFailure(notFound(missing));
  if (task.archivedAt !== null) throw new DomainFailure(validation([{ path: ['taskId'], code: 'task_archived' }]));
  return task;
}

const CHECKLIST_FIELDS = { id: checklists.id, itemId: checklists.itemId, title: checklists.title };
const LockedChecklist = z.object({ id: ChecklistId, itemId: TaskId, title: z.string() });

export async function lockChecklist(
  tx: Transaction,
  ctx: ExecutionContext,
  checklistId: ChecklistId,
): Promise<{ taskId: TaskId; title: string }> {
  const [found] = await tx
    .select(CHECKLIST_FIELDS)
    .from(checklists)
    .where(and(eq(checklists.workspaceId, ctx.workspaceId), eq(checklists.id, checklistId)));
  if (found === undefined) throw new DomainFailure(notFound('checklist'));
  const taskId = LockedChecklist.parse(found).itemId;
  const task = await lockWritableTask(tx, ctx.workspaceId, taskId, 'checklist');
  const [current] = await tx
    .select(CHECKLIST_FIELDS)
    .from(checklists)
    .where(and(eq(checklists.workspaceId, ctx.workspaceId), eq(checklists.id, checklistId)));
  if (current === undefined) throw new DomainFailure(notFound('checklist'));
  return { taskId: task.id, title: LockedChecklist.parse(current).title };
}

export function checklistActivity(
  ctx: ExecutionContext,
  traceId: string | null,
  taskId: TaskId,
  operation: string,
  shape: { readonly before: Readonly<Record<string, unknown>> | null; readonly after: Readonly<Record<string, unknown>> | null },
) {
  return { workspaceId: ctx.workspaceId, actorId: ctx.actorId, operation, itemId: taskId, before: shape.before, after: shape.after, revision: null, traceId, sessionId: null };
}

export async function listChecklists(db: Database, context: ExecutionContextInput, idOrRef: string): Promise<ListChecklistsOutput> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.checklistList, spanAttributes(ctx, FEATURES.checklists), async () => {
    const locator = parseTaskLocator(idOrRef);
    return inTransaction(db, async (tx) => {
      await assertActorInWorkspace(tx, ctx);
      const task = await findTask(tx, ctx.workspaceId, locator.by === 'id' ? eq(items.id, locator.id) : eq(items.ref, locator.ref));
      if (task === undefined || task.archivedAt !== null) throw new DomainFailure(notFound('task'));
      return ListChecklistsOutput.parse({ taskId: task.id, items: await readChecklistsWhere(tx, ctx.workspaceId, eq(checklists.itemId, task.id)) });
    });
  });
}

export function createChecklistOutcome(
  db: Database,
  context: ExecutionContextInput,
  taskId: string,
  input: CreateChecklistInput,
  idempotencyKey: string,
): Promise<ChecklistResult> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.checklistCreate,
      operation: CREATE_CHECKLIST_OPERATION,
      normalize: () => normalizeCreateChecklistInput(taskId, input),
      responseSchema: CreateChecklistResponse,
      run: async (tx, ctx, request, traceId) => {
        const task = await lockWritableTask(tx, ctx.workspaceId, request.taskId, 'task');
        const [inserted] = await tx
          .insert(checklists)
          .values({ workspaceId: ctx.workspaceId, itemId: task.id, title: request.title })
          .returning({ id: checklists.id });
        const checklistId = ChecklistId.parse(inserted?.id);
        await tx
          .insert(activity)
          .values(checklistActivity(ctx, traceId, task.id, CREATE_CHECKLIST_OPERATION, { before: null, after: { checklistId, title: request.title } }));
        return await readChecklist(tx, ctx.workspaceId, checklistId);
      },
    },
    FEATURES.checklists,
  );
}

export function renameChecklistOutcome(
  db: Database,
  context: ExecutionContextInput,
  checklistId: string,
  input: RenameChecklistInput,
  idempotencyKey: string,
): Promise<ChecklistResult> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.checklistRename,
      operation: RENAME_CHECKLIST_OPERATION,
      normalize: () => normalizeRenameChecklistInput(checklistId, input),
      responseSchema: RenameChecklistResponse,
      run: async (tx, ctx, request, traceId) => {
        const current = await lockChecklist(tx, ctx, request.checklistId);
        if (current.title !== request.title) {
          await tx
            .update(checklists)
            .set({ title: request.title })
            .where(and(eq(checklists.workspaceId, ctx.workspaceId), eq(checklists.id, request.checklistId)));
          await tx.insert(activity).values(
            checklistActivity(ctx, traceId, current.taskId, RENAME_CHECKLIST_OPERATION, {
              before: { checklistId: request.checklistId, title: current.title },
              after: { checklistId: request.checklistId, title: request.title },
            }),
          );
        }
        return await readChecklist(tx, ctx.workspaceId, request.checklistId);
      },
    },
    FEATURES.checklists,
  );
}

export function deleteChecklistOutcome(
  db: Database,
  context: ExecutionContextInput,
  checklistId: string,
  idempotencyKey: string,
): Promise<DeleteChecklistResult> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.checklistDelete,
      operation: DELETE_CHECKLIST_OPERATION,
      normalize: () => normalizeDeleteChecklistInput(checklistId),
      responseSchema: DeleteChecklistResponse,
      run: async (tx, ctx, request, traceId) => {
        const current = await lockChecklist(tx, ctx, request.checklistId);
        const [counted] = await tx
          .select({ total: count() })
          .from(checklistItems)
          .where(and(eq(checklistItems.workspaceId, ctx.workspaceId), eq(checklistItems.checklistId, request.checklistId)));
        await tx.delete(checklists).where(and(eq(checklists.workspaceId, ctx.workspaceId), eq(checklists.id, request.checklistId)));
        await tx.insert(activity).values(
          checklistActivity(ctx, traceId, current.taskId, DELETE_CHECKLIST_OPERATION, {
            before: { checklistId: request.checklistId, title: current.title, items: z.number().parse(counted?.total) },
            after: null,
          }),
        );
        return DeleteChecklistResponse.parse({ id: request.checklistId });
      },
    },
    FEATURES.checklists,
  );
}
