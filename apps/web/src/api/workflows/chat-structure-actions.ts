import type { ChatStructureActionItem } from '@physalis/ui';
import { ChatUndoStructureActionResponse } from '@physalis/contracts';

import type { ApiClient } from '../core/client';
import { workspacePath } from '../core/paths';
import { chatStructureActionOf } from '../mappers/chat';
import { undoEditFailureOf, type UndoEditFailure } from '../presenters/chat-edits';

const undoPath = (workspaceId: string, conversationId: string, messageId: string, actionId: string) =>
  workspacePath(workspaceId, 'chat', 'conversations', conversationId, 'messages', messageId, 'structure-actions', actionId, 'undo');

export async function undoStructureAction(client: ApiClient, workspaceId: string, conversationId: string, messageId: string, actionId: string): Promise<ChatStructureActionItem> {
  const response = await client.write({ method: 'POST', path: undoPath(workspaceId, conversationId, messageId, actionId), schema: ChatUndoStructureActionResponse });
  return chatStructureActionOf(response.action);
}

export type UndoStructureActionOutcome = { ok: true; action: ChatStructureActionItem } | ({ ok: false; error: unknown } & UndoEditFailure);

export async function undoStructureActionOutcome(client: ApiClient, workspaceId: string, conversationId: string, messageId: string, actionId: string): Promise<UndoStructureActionOutcome> {
  try {
    return { ok: true, action: await undoStructureAction(client, workspaceId, conversationId, messageId, actionId) };
  } catch (error) {
    return { ok: false, error, ...undoEditFailureOf(error) };
  }
}
