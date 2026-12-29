import { CHAT_PROPOSAL_DECIDED, CHAT_PROPOSAL_FILE_UNAVAILABLE } from '@physalis/contracts';

import { isApiError } from '../core/errors';

export type ProposalFailure = { reason: 'decided' } | { reason: 'file-unavailable' } | { reason: 'not-found' } | { reason: 'failed'; traceId: string | null };

export function proposalFailureOf(error: unknown): ProposalFailure {
  if (!isApiError(error)) return { reason: 'failed', traceId: null };
  if (error.kind === 'not-found') return { reason: 'not-found' };
  if (error.kind === 'validation' && error.issues.some((issue) => issue.code === CHAT_PROPOSAL_DECIDED)) return { reason: 'decided' };
  if (error.kind === 'validation' && error.issues.some((issue) => issue.code === CHAT_PROPOSAL_FILE_UNAVAILABLE)) return { reason: 'file-unavailable' };
  return { reason: 'failed', traceId: error.traceId };
}
