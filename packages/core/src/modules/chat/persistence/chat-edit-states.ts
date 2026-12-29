import { ChatDocAction, ChatEditOccurrence, ChatTaskEdit, type ChatDocEdit, type ChatMessageOutput, type ChatStructureAction } from '@physalis/contracts';
import { chatDocActions, chatDocEdits, chatTaskEdits, items } from '@physalis/db';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { cardStateOf, docActionHistoryNote, docLifecycleState } from '../domain/chat-doc-actions.ts';
import { docEditHistoryNote } from '../domain/chat-doc-edits.ts';
import { editHistoryNote } from '../domain/chat-edit-texts.ts';
import { structureActionHistoryNote } from '../domain/chat-structure-actions.ts';
import type { Transaction } from '../../../shared/persistence/index.ts';
import { docEditCards, docEditOf, parseDocEditCardRow } from './chat-doc-edit-cards.ts';

export async function storedEdits(tx: Transaction, workspaceId: string, messageIds: readonly string[]): Promise<Map<string, ChatTaskEdit[]>> {
  const byMessage = new Map<string, ChatTaskEdit[]>();
  if (messageIds.length === 0) return byMessage;
  const rows = await tx
    .select({
      messageId: chatTaskEdits.messageId,
      editId: chatTaskEdits.id,
      taskId: chatTaskEdits.taskId,
      ref: items.ref,
      title: chatTaskEdits.title,
      changes: chatTaskEdits.changes,
      state: chatTaskEdits.state,
      occurrence: chatTaskEdits.undoOccurrence,
    })
    .from(chatTaskEdits)
    .innerJoin(items, and(eq(items.workspaceId, chatTaskEdits.workspaceId), eq(items.id, chatTaskEdits.taskId)))
    .where(and(eq(chatTaskEdits.workspaceId, workspaceId), inArray(chatTaskEdits.messageId, [...messageIds])))
    .orderBy(asc(chatTaskEdits.messageId), asc(chatTaskEdits.seq));
  for (const { messageId, occurrence, ...row } of rows) {
    const edit = ChatTaskEdit.parse({ ...row, ...(occurrence === null ? {} : { occurrence: ChatEditOccurrence.parse(occurrence) }) });
    byMessage.set(messageId, [...(byMessage.get(messageId) ?? []), edit]);
  }
  return byMessage;
}

export function withStoredEdits(outputs: readonly ChatMessageOutput[], stored: ReadonlyMap<string, readonly ChatTaskEdit[]>): ChatMessageOutput[] {
  return outputs.map((output) => {
    const fromTable = stored.get(output.id) ?? [];
    const known = new Set(fromTable.map((edit) => edit.editId));
    const edits = [...fromTable, ...(output.edits ?? []).filter((edit) => !known.has(edit.editId))];
    return edits.length === 0 ? output : { ...output, edits };
  });
}

export function editNotes(stored: ReadonlyMap<string, readonly ChatTaskEdit[]>): Map<string, string> {
  return new Map([...stored].map(([messageId, edits]) => [messageId, editHistoryNote(edits)]));
}

export async function storedDocActions(tx: Transaction, workspaceId: string, messageIds: readonly string[]): Promise<Map<string, ChatDocAction[]>> {
  const byMessage = new Map<string, ChatDocAction[]>();
  if (messageIds.length === 0) return byMessage;
  const rows = await tx
    .select({
      messageId: chatDocActions.messageId,
      actionId: chatDocActions.id,
      docId: chatDocActions.docId,
      ref: items.ref,
      title: chatDocActions.title,
      action: chatDocActions.action,
      state: chatDocActions.state,
      archived: sql<boolean>`${items.archivedAt} is not null`,
      deleted: sql<boolean>`${items.deletedAt} is not null`,
    })
    .from(chatDocActions)
    .innerJoin(items, and(eq(items.workspaceId, chatDocActions.workspaceId), eq(items.id, chatDocActions.docId)))
    .where(and(eq(chatDocActions.workspaceId, workspaceId), inArray(chatDocActions.messageId, [...messageIds])))
    .orderBy(asc(chatDocActions.messageId), asc(chatDocActions.seq));
  for (const { messageId, archived, deleted, ...row } of rows) {
    const action = ChatDocAction.parse({ ...row, docState: cardStateOf(docLifecycleState(archived, deleted)) });
    byMessage.set(messageId, [...(byMessage.get(messageId) ?? []), action]);
  }
  return byMessage;
}

export function withStoredDocActions(outputs: readonly ChatMessageOutput[], stored: ReadonlyMap<string, readonly ChatDocAction[]>): ChatMessageOutput[] {
  return outputs.map((output) => {
    const fromTable = stored.get(output.id) ?? [];
    const known = new Set(fromTable.map((action) => action.actionId));
    const gone = (output.docActions ?? []).filter((action) => !known.has(action.actionId)).map((action) => ({ ...action, title: action.ref, docState: 'gone' as const }));
    const actions = [...fromTable, ...gone];
    return actions.length === 0 ? output : { ...output, docActions: actions };
  });
}

export function docActionNotes(stored: ReadonlyMap<string, readonly ChatDocAction[]>): Map<string, string> {
  return new Map([...stored].map(([messageId, actions]) => [messageId, docActionHistoryNote(actions)]));
}

export function withStoredStructureActions(outputs: readonly ChatMessageOutput[], stored: ReadonlyMap<string, readonly ChatStructureAction[]>): ChatMessageOutput[] {
  return outputs.map((output) => {
    const fromTable = stored.get(output.id) ?? [];
    const known = new Set(fromTable.map((action) => action.actionId));
    const gone = (output.structureActions ?? [])
      .filter((action) => !known.has(action.actionId))
      .map((action) => ({ ...action, name: action.ref ?? action.name, nodeState: 'gone' as const }));
    const actions = [...fromTable, ...gone];
    return actions.length === 0 ? output : { ...output, structureActions: actions };
  });
}

export function structureActionNotes(stored: ReadonlyMap<string, readonly ChatStructureAction[]>): Map<string, string> {
  return new Map([...stored].map(([messageId, actions]) => [messageId, structureActionHistoryNote(actions)]));
}

export async function storedDocEdits(tx: Transaction, workspaceId: string, messageIds: readonly string[]): Promise<Map<string, ChatDocEdit[]>> {
  const byMessage = new Map<string, ChatDocEdit[]>();
  if (messageIds.length === 0) return byMessage;
  const rows = await docEditCards(tx)
    .where(and(eq(chatDocEdits.workspaceId, workspaceId), inArray(chatDocEdits.messageId, [...messageIds])))
    .orderBy(asc(chatDocEdits.messageId), asc(chatDocEdits.seq));
  for (const raw of rows) {
    const row = parseDocEditCardRow(raw);
    byMessage.set(row.messageId, [...(byMessage.get(row.messageId) ?? []), docEditOf(row)]);
  }
  return byMessage;
}

export function withStoredDocEdits(outputs: readonly ChatMessageOutput[], stored: ReadonlyMap<string, readonly ChatDocEdit[]>): ChatMessageOutput[] {
  return outputs.map((output) => {
    const fromTable = stored.get(output.id) ?? [];
    const known = new Set(fromTable.map((edit) => edit.editId));
    const gone = (output.docEdits ?? [])
      .filter((edit) => !known.has(edit.editId))
      .map((edit) => ({ ...edit, title: edit.ref, docState: 'gone' as const, edit: { status: 'applied' as const }, undo: null }));
    const edits = [...fromTable, ...gone];
    return edits.length === 0 ? output : { ...output, docEdits: edits };
  });
}

export function docEditNotes(stored: ReadonlyMap<string, readonly ChatDocEdit[]>): Map<string, string> {
  return new Map([...stored].map(([messageId, edits]) => [messageId, docEditHistoryNote(edits)]));
}
