import type { ChatTaskEditItem } from '@physalis/ui';
import { ChatUndoEditResponse } from '@physalis/contracts';

import type { ApiClient } from '../core/client';
import { workspacePath } from '../core/paths';
import { chatTaskEditOf } from '../mappers/chat';
import { undoOccurrenceText, undoEditFailureOf, type UndoEditFailure } from '../presenters/chat-edits';

const undoPath = (workspaceId: string, conversationId: string, messageId: string, editId: string) =>
  workspacePath(workspaceId, 'chat', 'conversations', conversationId, 'messages', messageId, 'edits', editId, 'undo');

export interface UndoneEdit {
  readonly edit: ChatTaskEditItem;
  readonly notice: string | null;
}

export async function undoEdit(client: ApiClient, workspaceId: string, conversationId: string, messageId: string, editId: string): Promise<UndoneEdit> {
  const response = await client.write({ method: 'POST', path: undoPath(workspaceId, conversationId, messageId, editId), schema: ChatUndoEditResponse });
  return { edit: chatTaskEditOf(response.edit), notice: undoOccurrenceText(response.edit.occurrence) };
}

export type UndoEditOutcome = ({ ok: true } & UndoneEdit) | ({ ok: false; error: unknown } & UndoEditFailure);

export async function undoEditOutcome(client: ApiClient, workspaceId: string, conversationId: string, messageId: string, editId: string): Promise<UndoEditOutcome> {
  try {
    return { ok: true, ...(await undoEdit(client, workspaceId, conversationId, messageId, editId)) };
  } catch (error) {
    return { ok: false, error, ...undoEditFailureOf(error) };
  }
}
