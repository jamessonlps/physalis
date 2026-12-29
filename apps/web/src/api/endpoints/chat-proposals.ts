import { ChatProposalDecisionResponse, type ChatAcceptProposalInput, type ChatProposalOutcome } from '@physalis/contracts';

import type { ApiClient } from '../core/client';
import { workspacePath } from '../core/paths';

const proposalPath = (workspaceId: string, conversationId: string, messageId: string, proposalId: string, action: 'accept' | 'discard') =>
  workspacePath(workspaceId, 'chat', 'conversations', conversationId, 'messages', messageId, 'proposals', proposalId, action);

export async function acceptProposal(
  client: ApiClient,
  workspaceId: string,
  conversationId: string,
  messageId: string,
  proposalId: string,
  input: ChatAcceptProposalInput,
): Promise<ChatProposalOutcome> {
  const body: ChatAcceptProposalInput = { listId: input.listId, taskIndexes: input.taskIndexes };
  const response = await client.write({
    method: 'POST',
    path: proposalPath(workspaceId, conversationId, messageId, proposalId, 'accept'),
    body,
    schema: ChatProposalDecisionResponse,
  });
  return response.outcome;
}

export async function discardProposal(client: ApiClient, workspaceId: string, conversationId: string, messageId: string, proposalId: string): Promise<ChatProposalOutcome> {
  const response = await client.write({
    method: 'POST',
    path: proposalPath(workspaceId, conversationId, messageId, proposalId, 'discard'),
    schema: ChatProposalDecisionResponse,
  });
  return response.outcome;
}
