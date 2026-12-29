import type { ChatDocActionItem } from '@physalis/ui';
import { ChatUndoDocActionResponse } from '@physalis/contracts';

import type { ApiClient } from '../core/client';
import { workspacePath } from '../core/paths';
import { chatDocActionOf } from '../mappers/chat';
import { undoEditFailureOf, type UndoEditFailure } from '../presenters/chat-edits';

const undoPath = (workspaceId: string, conversationId: string, messageId: string, actionId: string) =>
  workspacePath(workspaceId, 'chat', 'conversations', conversationId, 'messages', messageId, 'doc-actions', actionId, 'undo');

export async function undoDocAction(client: ApiClient, workspaceId: string, conversationId: string, messageId: string, actionId: string): Promise<ChatDocActionItem> {
  const response = await client.write({ method: 'POST', path: undoPath(workspaceId, conversationId, messageId, actionId), schema: ChatUndoDocActionResponse });
  return chatDocActionOf(response.action);
}

export type UndoDocActionOutcome = { ok: true; action: ChatDocActionItem } | ({ ok: false; error: unknown } & UndoEditFailure);

export async function undoDocActionOutcome(client: ApiClient, workspaceId: string, conversationId: string, messageId: string, actionId: string): Promise<UndoDocActionOutcome> {
  try {
    return { ok: true, action: await undoDocAction(client, workspaceId, conversationId, messageId, actionId) };
  } catch (error) {
    return { ok: false, error, ...undoEditFailureOf(error) };
  }
}
