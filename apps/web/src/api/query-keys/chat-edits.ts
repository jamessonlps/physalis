import { queryKeys, keysAffectedByTaskWrite } from './index';
import { keysAffectedByContainerMove } from './structure-move';
import { keysAffectedByDocLeave } from './trash';

export function keysAfterChatEdit(workspaceId: string, conversationId: string): (readonly unknown[])[] {
  return [
    queryKeys.chatConversation(workspaceId, conversationId),
    queryKeys.attachmentsAll(workspaceId),
    queryKeys.docs(workspaceId),
    ...keysAffectedByTaskWrite(workspaceId),
  ];
}

export function keysAfterChatDocAction(workspaceId: string, conversationId: string): (readonly unknown[])[] {
  return [queryKeys.chatConversation(workspaceId, conversationId), ...keysAffectedByDocLeave(workspaceId)];
}

export function keysAfterChatStructureAction(workspaceId: string, conversationId: string): (readonly unknown[])[] {
  const keys = [queryKeys.chatConversation(workspaceId, conversationId), ...keysAffectedByContainerMove(workspaceId), ...keysAffectedByDocLeave(workspaceId)];
  const seen = new Set<string>();
  return keys.filter((key) => {
    const id = JSON.stringify(key);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

export function keysAfterChatDocEdit(workspaceId: string, conversationId: string, docRef: string): (readonly unknown[])[] {
  return [queryKeys.chatConversation(workspaceId, conversationId), queryKeys.docs(workspaceId), queryKeys.docVersions(workspaceId, docRef), queryKeys.doc(workspaceId, docRef)];
}
