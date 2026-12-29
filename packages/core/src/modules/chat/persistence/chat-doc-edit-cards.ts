import { ChatDocEdit, DocOperationError, DocRef } from '@physalis/contracts';
import { chatDocEdits, docOperations, items } from '@physalis/db';
import { and, eq, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import { cardStateOf, docLifecycleState } from '../domain/chat-doc-actions.ts';
import { docOperationStatusOf } from '../domain/chat-doc-edits.ts';
import type { Transaction } from '../../../shared/persistence/index.ts';

const undoOperation = alias(docOperations, 'undo_op');

const CARD_COLUMNS = {
  messageId: chatDocEdits.messageId,
  editId: chatDocEdits.id,
  docId: chatDocEdits.docItemId,
  ref: items.ref,
  title: chatDocEdits.title,
  operationId: chatDocEdits.operationId,
  activityId: chatDocEdits.activityId,
  state: chatDocEdits.state,
  restoredCount: chatDocEdits.restoredCount,
  keptCount: chatDocEdits.keptCount,
  archived: sql<boolean>`${items.archivedAt} is not null`,
  deleted: sql<boolean>`${items.deletedAt} is not null`,
  editApplied: sql<boolean>`${docOperations.appliedAt} is not null`,
  editError: docOperations.errorCode,
  undoApplied: sql<boolean>`${undoOperation.appliedAt} is not null`,
  undoError: undoOperation.errorCode,
};

const CardRow = z.object({
  messageId: z.uuid(),
  editId: z.uuid(),
  docId: z.uuid(),
  ref: DocRef,
  title: z.string(),
  operationId: z.uuid(),
  activityId: z.uuid(),
  state: z.enum(['applied', 'undone']),
  restoredCount: z.int().nullable(),
  keptCount: z.int().nullable(),
  archived: z.boolean(),
  deleted: z.boolean(),
  editApplied: z.boolean(),
  editError: DocOperationError.nullable(),
  undoApplied: z.boolean(),
  undoError: DocOperationError.nullable(),
});
export type DocEditCardRow = z.infer<typeof CardRow>;

export function docEditCards(tx: Transaction) {
  return tx
    .select(CARD_COLUMNS)
    .from(chatDocEdits)
    .innerJoin(items, and(eq(items.workspaceId, chatDocEdits.workspaceId), eq(items.id, chatDocEdits.docItemId)))
    .innerJoin(docOperations, and(eq(docOperations.workspaceId, chatDocEdits.workspaceId), eq(docOperations.id, chatDocEdits.operationId)))
    .leftJoin(undoOperation, and(eq(undoOperation.workspaceId, chatDocEdits.workspaceId), eq(undoOperation.id, chatDocEdits.undoOperationId)))
    .$dynamic();
}

export function parseDocEditCardRow(raw: unknown): DocEditCardRow {
  return CardRow.parse(raw);
}

export function docEditOf(row: DocEditCardRow): ChatDocEdit {
  const undoStatus = docOperationStatusOf(row.undoApplied, row.undoError);
  return ChatDocEdit.parse({
    editId: row.editId,
    docId: row.docId,
    ref: row.ref,
    title: row.title,
    docState: cardStateOf(docLifecycleState(row.archived, row.deleted)),
    edit: docOperationStatusOf(row.editApplied, row.editError),
    undo: row.state === 'undone' ? { ...undoStatus, restored: row.restoredCount, kept: row.keptCount } : null,
  });
}
