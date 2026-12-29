import { LINK_CANDIDATES_QUERY_MAX, MENTION_CANDIDATES_PER_KIND_MAX, MentionCandidatesOutput, type LinkOtherKind, type ReferencedItem } from '@physalis/contracts';

import type { ApiClient } from '../core/client';
import { workspacePath, withSignal } from '../core/paths';

export const MENTION_CANDIDATES_LIMIT = MENTION_CANDIDATES_PER_KIND_MAX;

export function mentionQuery(q: string): string | null {
  const text = q.trim().slice(0, LINK_CANDIDATES_QUERY_MAX).trim();
  return text === '' ? null : text;
}

export async function fetchMentionCandidates(
  client: ApiClient,
  workspaceId: string,
  q: string,
  kinds: readonly LinkOtherKind[],
  signal?: AbortSignal,
): Promise<ReferencedItem[]> {
  const output = await client.read({
    path: workspacePath(workspaceId, 'mention-candidates'),
    query: { q: mentionQuery(q), kinds: kinds.join(','), limit: MENTION_CANDIDATES_LIMIT },
    schema: MentionCandidatesOutput,
    ...withSignal(signal),
  });
  return output.items;
}
