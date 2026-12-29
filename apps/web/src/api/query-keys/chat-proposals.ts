import { queryKeys } from './index';

export function keysAfterProposalDecision(workspaceId: string, conversationId: string, accepted: { listId: string } | null): (readonly unknown[])[] {
  const conversation = queryKeys.chatConversation(workspaceId, conversationId);
  if (accepted === null) return [conversation];
  return [conversation, queryKeys.list(workspaceId, accepted.listId), queryKeys.myWorkAll(workspaceId), queryKeys.hierarchy(workspaceId)];
}
