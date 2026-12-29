import {
  AddChecklistItemResponse,
  ChecklistItemId,
  DeleteChecklistItemResponse,
  notFound,
  ReorderChecklistItemsResponse,
  UpdateChecklistItemResponse,
  type AddChecklistItemInput,
  type ChecklistId,
  type ExecutionContext,
  type ExecutionContextInput,
  type ReorderChecklistItemsInput,
  type UpdateChecklistItemInput,
} from '@physalis/contracts';
import { activity, checklistItems, type Database } from '@physalis/db';
import { SPAN_NAMES } from '@physalis/telemetry';
import { and, asc, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import {
  ADD_CHECKLIST_ITEM_OPERATION,
  DELETE_CHECKLIST_ITEM_OPERATION,
  freshItemPositions,
  isExactPermutation,
  isSameOrder,
  normalizeAddChecklistItemInput,
  normalizeDeleteChecklistItemInput,
  normalizeReorderChecklistItemsInput,
  normalizeUpdateChecklistItemInput,
  orderMismatch,
  REORDER_CHECKLIST_ITEMS_OPERATION,
  UPDATE_CHECKLIST_ITEM_OPERATION,
} from '../domain/checklists.ts';
import type { ChecklistResult } from '../domain/results.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { positionAfter } from '../../../shared/domain/index.ts';
import { checklistActivity, lockChecklist, readChecklist } from './checklists.ts';
import { personWrite } from '../../../shared/persistence/index.ts';
import { FEATURES } from '../../../shared/persistence/index.ts';
import type { Transaction } from '../../../shared/persistence/index.ts';

const ItemRow = z.object({ id: ChecklistItemId, text: z.string(), done: z.boolean() });
const PositionRow = z.object({ position: z.string() });

async function readItem(tx: Transaction, ctx: ExecutionContext, checklistId: ChecklistId, itemId: ChecklistItemId) {
  const [row] = await tx
    .select({ id: checklistItems.id, text: checklistItems.text, done: checklistItems.done })
    .from(checklistItems)
    .where(
      and(
        eq(checklistItems.workspaceId, ctx.workspaceId),
        eq(checklistItems.checklistId, checklistId),
        eq(checklistItems.id, itemId),
      ),
    );
  if (row === undefined) throw new DomainFailure(notFound('checklist_item'));
  return ItemRow.parse(row);
}

export function addChecklistItemOutcome(
  db: Database,
  context: ExecutionContextInput,
  checklistId: string,
  input: AddChecklistItemInput,
  idempotencyKey: string,
): Promise<ChecklistResult> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.checklistItemAdd,
      operation: ADD_CHECKLIST_ITEM_OPERATION,
      normalize: () => normalizeAddChecklistItemInput(checklistId, input),
      responseSchema: AddChecklistItemResponse,
      run: async (tx, ctx, request, traceId) => {
        const checklist = await lockChecklist(tx, ctx, request.checklistId);
        const [last] = await tx
          .select({ position: checklistItems.position })
          .from(checklistItems)
          .where(and(eq(checklistItems.workspaceId, ctx.workspaceId), eq(checklistItems.checklistId, request.checklistId)))
          .orderBy(desc(checklistItems.position), desc(checklistItems.id))
          .limit(1);
        await tx.insert(checklistItems).values({
          workspaceId: ctx.workspaceId,
          checklistId: request.checklistId,
          text: request.text,
          position: positionAfter(last === undefined ? null : PositionRow.parse(last).position),
        });
        await tx.insert(activity).values(
          checklistActivity(ctx, traceId, checklist.taskId, ADD_CHECKLIST_ITEM_OPERATION, {
            before: null,
            after: { checklistId: request.checklistId, title: checklist.title, text: request.text },
          }),
        );
        return await readChecklist(tx, ctx.workspaceId, request.checklistId);
      },
    },
    FEATURES.checklists,
  );
}

export function updateChecklistItemOutcome(
  db: Database,
  context: ExecutionContextInput,
  checklistId: string,
  itemId: string,
  input: UpdateChecklistItemInput,
  idempotencyKey: string,
): Promise<ChecklistResult> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.checklistItemUpdate,
      operation: UPDATE_CHECKLIST_ITEM_OPERATION,
      normalize: () => normalizeUpdateChecklistItemInput(checklistId, itemId, input),
      responseSchema: UpdateChecklistItemResponse,
      run: async (tx, ctx, request, traceId) => {
        const checklist = await lockChecklist(tx, ctx, request.checklistId);
        const current = await readItem(tx, ctx, request.checklistId, request.itemId);
        const text = request.text ?? current.text;
        const done = request.done ?? current.done;
        if (text !== current.text || done !== current.done) {
          await tx
            .update(checklistItems)
            .set({ text, done })
            .where(and(eq(checklistItems.workspaceId, ctx.workspaceId), eq(checklistItems.id, request.itemId)));
          await tx.insert(activity).values(
            checklistActivity(ctx, traceId, checklist.taskId, UPDATE_CHECKLIST_ITEM_OPERATION, {
              before: { checklistId: request.checklistId, title: checklist.title, text: current.text, done: current.done },
              after: { checklistId: request.checklistId, title: checklist.title, text, done },
            }),
          );
        }
        return await readChecklist(tx, ctx.workspaceId, request.checklistId);
      },
    },
    FEATURES.checklists,
  );
}

export function deleteChecklistItemOutcome(
  db: Database,
  context: ExecutionContextInput,
  checklistId: string,
  itemId: string,
  idempotencyKey: string,
): Promise<ChecklistResult> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.checklistItemDelete,
      operation: DELETE_CHECKLIST_ITEM_OPERATION,
      normalize: () => normalizeDeleteChecklistItemInput(checklistId, itemId),
      responseSchema: DeleteChecklistItemResponse,
      run: async (tx, ctx, request, traceId) => {
        const checklist = await lockChecklist(tx, ctx, request.checklistId);
        const current = await readItem(tx, ctx, request.checklistId, request.itemId);
        await tx
          .delete(checklistItems)
          .where(and(eq(checklistItems.workspaceId, ctx.workspaceId), eq(checklistItems.id, request.itemId)));
        await tx.insert(activity).values(
          checklistActivity(ctx, traceId, checklist.taskId, DELETE_CHECKLIST_ITEM_OPERATION, {
            before: { checklistId: request.checklistId, title: checklist.title, text: current.text },
            after: null,
          }),
        );
        return await readChecklist(tx, ctx.workspaceId, request.checklistId);
      },
    },
    FEATURES.checklists,
  );
}

export function reorderChecklistItemsOutcome(
  db: Database,
  context: ExecutionContextInput,
  checklistId: string,
  input: ReorderChecklistItemsInput,
  idempotencyKey: string,
): Promise<ChecklistResult> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.checklistItemReorder,
      operation: REORDER_CHECKLIST_ITEMS_OPERATION,
      normalize: () => normalizeReorderChecklistItemsInput(checklistId, input),
      responseSchema: ReorderChecklistItemsResponse,
      run: async (tx, ctx, request, traceId) => {
        const checklist = await lockChecklist(tx, ctx, request.checklistId);
        const current = (
          await tx
            .select({ id: checklistItems.id })
            .from(checklistItems)
            .where(and(eq(checklistItems.workspaceId, ctx.workspaceId), eq(checklistItems.checklistId, request.checklistId)))
            .orderBy(asc(checklistItems.position), asc(checklistItems.id))
        ).map((row) => ChecklistItemId.parse(row.id));
        if (!isExactPermutation(current, request.itemIds)) throw orderMismatch();
        if (!isSameOrder(current, request.itemIds)) {
          for (const { id, position } of freshItemPositions(request.itemIds)) {
            await tx
              .update(checklistItems)
              .set({ position })
              .where(and(eq(checklistItems.workspaceId, ctx.workspaceId), eq(checklistItems.id, id)));
          }
          await tx.insert(activity).values(
            checklistActivity(ctx, traceId, checklist.taskId, REORDER_CHECKLIST_ITEMS_OPERATION, {
              before: { checklistId: request.checklistId, title: checklist.title, itemIds: current },
              after: { checklistId: request.checklistId, title: checklist.title, itemIds: [...request.itemIds] },
            }),
          );
        }
        return await readChecklist(tx, ctx.workspaceId, request.checklistId);
      },
    },
    FEATURES.checklists,
  );
}
