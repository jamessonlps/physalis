import { it, expect, describe } from 'vitest';

import { withPageProposalOutcome, singlePage } from '../workflows/chat-pages';
import { keysAfterProposalDecision } from './chat-proposals';
import { queryKeys } from './index';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const CONVERSATION = '019a0000-0000-7000-8000-000000000c01';
const MESSAGE = '019a0000-0000-7000-8000-000000000c03';
const PROPOSAL = '019a0000-0000-7000-8000-000000000d01';
const LIST = '019a0000-0000-7000-8000-000000000d02';
const T1 = '019a0000-0000-7000-8000-000000000d03';

describe('[web-api:chat-proposal-invalidates] what to re-read after deciding', () => {
  it('[web-api:chat-proposal-invalidates] accepting re-reads the conversation, the tasks of the chosen list, "My work" and the hierarchy, in this order', () => {
    expect(keysAfterProposalDecision(WS, CONVERSATION, { listId: LIST })).toEqual([
      queryKeys.chatConversation(WS, CONVERSATION),
      queryKeys.list(WS, LIST),
      queryKeys.myWorkAll(WS),
      queryKeys.hierarchy(WS),
    ]);
  });

  it('[web-api:chat-proposal-invalidates] discarding re-reads only the conversation', () => {
    expect(keysAfterProposalDecision(WS, CONVERSATION, null)).toEqual([queryKeys.chatConversation(WS, CONVERSATION)]);
  });

  it('[web-api:chat-proposal-invalidates] the chosen list covers its pages (prefix), and another list or another workspace does not get in', () => {
    const [, list] = keysAfterProposalDecision(WS, CONVERSATION, { listId: LIST });
    expect(list).toEqual(['workspace', WS, 'list', LIST]);
    expect(queryKeys.listPages(WS, LIST).slice(0, 4)).toEqual(list);
    expect(keysAfterProposalDecision(WS, CONVERSATION, { listId: T1 })[1]).not.toEqual(list);
    expect(keysAfterProposalDecision('other', CONVERSATION, { listId: LIST })[0]).not.toEqual(queryKeys.chatConversation(WS, CONVERSATION));
  });
});

describe('[web-api:chat-proposal-outcome-instant] the outcome goes into the right message in the cache', () => {
  const GONE = { state: 'discarded' as const, listId: null, tasks: [] };
  const OTHER = '019a0000-0000-7000-8000-000000000c09';
  const proposal = { proposalId: PROPOSAL, listId: LIST, tasks: [{ title: 'A', description: null, dueDate: null, priority: null }], outcome: null };
  const message = (id: string, withProposal: boolean) => ({ id, role: 'assistant' as const, markdown: '', createdAt: '2026-11-21T12:00:00.000Z', ...(withProposal ? { proposal } : {}) });
  const read = singlePage({ conversation: { id: CONVERSATION, title: 'T', messages: [message(OTHER, true), message(MESSAGE, true), message(T1, false)] }, selection: null, earlierCursor: null, failures: {} });

  it('[web-api:chat-proposal-outcome-instant] writes the outcome only to the indicated reply and proposal, on any page', () => {
    const next = withPageProposalOutcome(read, MESSAGE, PROPOSAL, GONE);
    const messages = next?.pages[0]?.conversation.messages ?? [];
    expect(messages[1]?.proposal?.outcome).toEqual(GONE);
    expect(messages[0]?.proposal?.outcome).toBeNull();
    expect(messages[2]).toEqual(message(T1, false));
    expect(withPageProposalOutcome(read, MESSAGE, OTHER, GONE)?.pages[0]?.conversation.messages[1]?.proposal?.outcome).toBeNull();
    expect(withPageProposalOutcome(undefined, MESSAGE, PROPOSAL, GONE)).toBeUndefined();
  });
});
