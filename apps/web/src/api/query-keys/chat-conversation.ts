import { keysAfterChatEdit } from './chat-edits';
import { keysAffectedByContainerMove } from './structure-move';
import { keysAffectedByDocLeave } from './trash';
import { queryKeys } from './index';

export function keysAfterChatAnswer(workspaceId: string, conversationId: string, edited: boolean): (readonly unknown[])[] {
  const usage = queryKeys.chatUsage(workspaceId, conversationId);
  if (!edited) return [usage];
  const keys = [usage, ...keysAfterChatEdit(workspaceId, conversationId), ...keysAffectedByDocLeave(workspaceId), ...keysAffectedByContainerMove(workspaceId)];
  const seen = new Set<string>();
  return keys.filter((key) => {
    const id = JSON.stringify(key);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}
