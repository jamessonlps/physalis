import type { ChatProposalOutcome as ProposalOutcomeItem } from '@physalis/ui';
import type { ChatAcceptProposalInput } from '@physalis/contracts';

import type { ApiClient } from '../core/client';
import { acceptProposal, discardProposal } from '../endpoints/chat-proposals';
import { proposalOutcomeOf } from '../mappers/chat';
import { proposalFailureOf, type ProposalFailure } from '../presenters/chat-proposals';

export type ProposalDecision = { ok: true; outcome: ProposalOutcomeItem } | ({ ok: false; error: unknown } & ProposalFailure);

export async function acceptOutcome(
  client: ApiClient,
  workspaceId: string,
  conversationId: string,
  messageId: string,
  proposalId: string,
  input: ChatAcceptProposalInput,
): Promise<ProposalDecision> {
  try {
    return { ok: true, outcome: proposalOutcomeOf(await acceptProposal(client, workspaceId, conversationId, messageId, proposalId, input)) };
  } catch (error) {
    return { ok: false, error, ...proposalFailureOf(error) };
  }
}

export async function discardOutcome(client: ApiClient, workspaceId: string, conversationId: string, messageId: string, proposalId: string): Promise<ProposalDecision> {
  try {
    return { ok: true, outcome: proposalOutcomeOf(await discardProposal(client, workspaceId, conversationId, messageId, proposalId)) };
  } catch (error) {
    return { ok: false, error, ...proposalFailureOf(error) };
  }
}
