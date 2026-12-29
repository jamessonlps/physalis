import { m } from '@physalis/i18n';
import type { ChatProposalAcceptInput, ChatProposalListOption } from '@physalis/ui';
import { useCallback, useMemo, useRef, useState } from 'react';

import type { ChatProposalActions, ProposalResult } from '../data/hook-types';
import { useListOptions } from '../data/hooks';
import { failureDescription } from './use-task-actions';

const DECIDED = m.chat.proposalDecided;
const NOT_FOUND = m.chat.proposalNotFound;
const FILE_UNAVAILABLE = m.chat.proposalFileGone;

function errorTextOf(result: Exclude<ProposalResult, { ok: true }>): string {
  if (result.reason === 'decided') return DECIDED;
  if (result.reason === 'file-unavailable') return FILE_UNAVAILABLE;
  if (result.reason === 'not-found') return NOT_FOUND;
  return failureDescription(result.traceId);
}

export function useChatProposals(conversationId: string | null, actions: ChatProposalActions) {
  const lists = useListOptions();
  const [deciding, setDeciding] = useState<string | null>(null);
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const busy = useRef(false);

  const listOptions = useMemo<ChatProposalListOption[]>(() => lists.map((list) => ({ id: list.id, name: list.name, path: list.location })), [lists]);

  const decide = useCallback(
    (proposalId: string, run: (id: string) => Promise<ProposalResult>) => {
      if (conversationId === null || busy.current) return;
      busy.current = true;
      setDeciding(proposalId);
      setErrors((current) => Object.fromEntries(Object.entries(current).filter(([id]) => id !== proposalId)));
      void run(conversationId).then((result) => {
        busy.current = false;
        setDeciding(null);
        if (!result.ok) setErrors((current) => ({ ...current, [proposalId]: errorTextOf(result) }));
      });
    },
    [conversationId],
  );

  const accept = useCallback(
    (messageId: string, proposalId: string, input: ChatProposalAcceptInput) => {
      decide(proposalId, (id) => actions.accept(id, messageId, proposalId, input));
    },
    [actions, decide],
  );

  const discard = useCallback(
    (messageId: string, proposalId: string) => {
      decide(proposalId, (id) => actions.discard(id, messageId, proposalId));
    },
    [actions, decide],
  );

  return { listOptions, deciding, errors, accept, discard };
}
