import type { ChatDocEditItem, ChatMessageData } from '@physalis/ui';
import { ChatUndoDocEditResponse } from '@physalis/contracts';

import type { ApiClient } from '../core/client';
import { workspacePath } from '../core/paths';
import { chatDocEditOf } from '../mappers/chat';
import { queryKeys } from '../query-keys/index';
import { undoDocEditFailureOf, type UndoDocEditFailure } from '../presenters/chat-edits';

const undoPath = (workspaceId: string, conversationId: string, messageId: string, editId: string) =>
  workspacePath(workspaceId, 'chat', 'conversations', conversationId, 'messages', messageId, 'doc-edits', editId, 'undo');

export async function undoDocEdit(client: ApiClient, workspaceId: string, conversationId: string, messageId: string, editId: string): Promise<ChatDocEditItem> {
  const response = await client.write({ method: 'POST', path: undoPath(workspaceId, conversationId, messageId, editId), schema: ChatUndoDocEditResponse });
  return chatDocEditOf(response.edit);
}

export type UndoDocEditOutcome = { ok: true; edit: ChatDocEditItem } | ({ ok: false; error: unknown } & UndoDocEditFailure);

export async function undoDocEditOutcome(client: ApiClient, workspaceId: string, conversationId: string, messageId: string, editId: string): Promise<UndoDocEditOutcome> {
  try {
    return { ok: true, edit: await undoDocEdit(client, workspaceId, conversationId, messageId, editId) };
  } catch (error) {
    return { ok: false, error, ...undoDocEditFailureOf(error) };
  }
}

export function keysAfterDocEditRefusal(workspaceId: string, conversationId: string, failure: UndoDocEditFailure): (readonly unknown[])[] {
  return failure.reason === 'failed' ? [] : [queryKeys.chatConversation(workspaceId, conversationId)];
}

export const DOC_EDIT_POLL_MS = 1_000;
export const DOC_EDIT_GIVE_UP_MS = 60_000;

function onItsWay(edit: ChatDocEditItem): boolean {
  if (edit.docState !== 'active') return false;
  return edit.undo === null ? edit.edit.status === 'pending' : edit.undo.status === 'pending';
}

export function pendingDocEditsSignature(messages: readonly ChatMessageData[]): string {
  return messages
    .flatMap((message) => message.docEdits ?? [])
    .filter(onItsWay)
    .map((edit) => `${edit.editId}:${edit.edit.status}:${edit.undo?.status ?? ''}`)
    .join(',');
}

export function docEditsNeedPolling(messages: readonly ChatMessageData[], pendingSince: number | null, now: number): boolean {
  if (pendingDocEditsSignature(messages) === '') return false;
  return pendingSince === null || now - pendingSince < DOC_EDIT_GIVE_UP_MS;
}
