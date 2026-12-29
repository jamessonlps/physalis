import { it, expect, describe } from 'vitest';
import type { ChatMessageOutput, ChatTaskProposalOutput } from '@physalis/contracts';

import { toApiFeedbackReason } from '../endpoints/chat';
import { chatMessageOf, toFeedbackReason, feedbackOf, chatToolCallOf } from './chat';
import { chatHereOf } from './chat-here';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const QUESTION = '019a0000-0000-7000-8000-000000000c02';
const ANSWER = '019a0000-0000-7000-8000-000000000c03';
const TASK = '019a0000-0000-7000-8000-000000000c04';
const AT = '2026-11-19T12:00:00.000Z';
const PLACE = { workspaceId: WS };

const USER: ChatMessageOutput = {
  id: QUESTION,
  role: 'user',
  status: null,
  markdown: 'What is the deadline of TASK-12?',
  createdAt: AT,
  context: [
    { kind: 'task', id: TASK, label: 'Review contract', hint: 'TASK-12' },
    { kind: 'file', id: TASK, label: 'contract.pdf', hint: null },
  ],
  feedback: null,
};

const ANSWER_OUTPUT: ChatMessageOutput = {
  id: ANSWER,
  role: 'assistant',
  status: 'done',
  markdown: 'The deadline is Friday [1].',
  createdAt: AT,
  toolCalls: [
    { id: 't1', kind: 'read', label: 'Read TASK-12', status: 'done', resultCount: 1 },
    { id: 't2', kind: 'search', label: 'Searched "deadline"', status: 'failed', resultCount: null },
  ],
  citations: [
    { n: 1, kind: 'task', ref: 'TASK-12', title: 'Review contract', revision: 3, excerpt: 'Due Friday.', where: 'Description', fileId: null },
    { n: 2, kind: 'doc', ref: 'DOC-2', title: 'Minutes', revision: 1, excerpt: 'Agreed.', where: null, fileId: null },
  ],
  tasks: [
    { ref: 'TASK-12', title: 'Review contract', statusName: 'To do', statusGroup: 'not_started', priority: 'high', assigneeName: 'Ana', dueDate: '2026-11-21' },
    { ref: 'TASK-13', title: 'Sign', statusName: 'Done', statusGroup: 'closed', priority: null, assigneeName: null, dueDate: null },
  ],
  unsupportedClaims: 2,
  provider: 'fake',
  model: 'fake-chat',
  modelName: 'Test reply',
  feedback: { rating: 'down', reason: 'wrong_source', note: 'Cited the minutes.' },
};

describe('[web-api:chat-adapter] the chat through the API', () => {
  it('[web-api:chat-adapter] converts the question and answer for the screen: context, queries, citations, cards, without source, model and rating', () => {
    expect(chatMessageOf(USER, PLACE)).toEqual({
      id: QUESTION,
      role: 'user',
      markdown: 'What is the deadline of TASK-12?',
      createdAt: AT,
      context: [
        { kind: 'task', id: TASK, label: 'Review contract', hint: 'TASK-12' },
        { kind: 'file', id: TASK, label: 'contract.pdf' },
      ],
    });
    expect(chatMessageOf(ANSWER_OUTPUT, PLACE)).toEqual({
      id: ANSWER,
      role: 'assistant',
      markdown: 'The deadline is Friday [1].',
      createdAt: AT,
      status: 'done',
      toolCalls: [
        { id: 't1', kind: 'read', label: 'Read TASK-12', status: 'done', resultCount: 1 },
        { id: 't2', kind: 'search', label: 'Searched "deadline"', status: 'failed' },
      ],
      citations: [
        { n: 1, kind: 'task', ref: 'TASK-12', title: 'Review contract', revision: 3, excerpt: 'Due Friday.', where: 'Description' },
        { n: 2, kind: 'doc', ref: 'DOC-2', title: 'Minutes', revision: 1, excerpt: 'Agreed.' },
      ],
      tasks: [
        { ref: 'TASK-12', title: 'Review contract', statusName: 'To do', statusGroup: 'not-started', priority: 'high', assigneeName: 'Ana', dueDate: '2026-11-21' },
        { ref: 'TASK-13', title: 'Sign', statusName: 'Done', statusGroup: 'closed' },
      ],
      unsupportedClaims: 2,
      model: 'Test reply',
      feedback: { rating: 'down', reason: 'wrong-source', note: 'Cited the minutes.' },
    });

    const failed = chatMessageOf({ id: ANSWER, role: 'assistant', status: 'failed', markdown: '', createdAt: AT, model: 'fake-chat', unsupportedClaims: 0, feedback: null, errorCode: 'timeout' }, PLACE);
    expect(failed).toEqual({ id: ANSWER, role: 'assistant', markdown: '', createdAt: AT, status: 'failed', model: 'fake-chat', feedback: null });
    expect(chatMessageOf({ id: ANSWER, role: 'assistant', status: 'streaming', markdown: 'Par', createdAt: AT, feedback: { rating: 'up', reason: null, note: null } }, PLACE)).toEqual({
      id: ANSWER,
      role: 'assistant',
      markdown: 'Par',
      createdAt: AT,
      status: 'streaming',
      feedback: { rating: 'up' },
    });
  });

  it('[web-api:chat-adapter] the reasons go and come back between the screen hyphen and the API underscore', () => {
    const pairs = [
      ['not-found', 'not_found'],
      ['wrong-source', 'wrong_source'],
      ['missing-context', 'missing_context'],
      ['wrong-reasoning', 'wrong_reasoning'],
      ['outdated', 'outdated'],
      ['other', 'other'],
    ] as const;
    for (const [ui, api] of pairs) {
      expect(toApiFeedbackReason(ui)).toBe(api);
      expect(toFeedbackReason(api)).toBe(ui);
    }
    expect(feedbackOf(null)).toBeNull();
  });
});

describe('[web-api:chat-web-saved-failure] the saved response that failed', () => {

  it('[web-api:chat-web-saved-failure] chatMessageOf keeps failed (it does not become stopped) and stopped stays', () => {
    expect(chatMessageOf({ ...ANSWER_OUTPUT, status: 'failed', errorCode: 'timeout' }, PLACE).status).toBe('failed');
    expect(chatMessageOf({ ...ANSWER_OUTPUT, status: 'stopped' }, PLACE).status).toBe('stopped');
    expect(chatMessageOf(USER, PLACE).status).toBeUndefined();
  });
});

describe('[web-api:chat-adjustments-citation] the file citation opens the file', () => {
  const FILE = '019a0000-0000-7000-8000-000000000c09';
  const cited = (citations: NonNullable<ChatMessageOutput['citations']>): ChatMessageOutput => ({ ...ANSWER_OUTPUT, citations });

  it('[web-api:chat-adjustments-citation] chatMessageOf builds the downloadUrl only on the file with a fileId; without an id there is no link; task and doc do not change', () => {
    const file = { n: 3, kind: 'file' as const, ref: 'FILE-7', title: 'contract.pdf', revision: 1, excerpt: '2% penalty.', where: 'Attached to TASK-12', fileId: FILE };
    const task = { n: 1, kind: 'task' as const, ref: 'TASK-12', title: 'Review it', revision: 3, excerpt: 'Friday.', where: null, fileId: null };
    const read = chatMessageOf(cited([task, file, { ...file, n: 4, ref: 'FILE-8', fileId: null }]), PLACE);
    expect(read.citations).toEqual([
      { n: 1, kind: 'task', ref: 'TASK-12', title: 'Review it', revision: 3, excerpt: 'Friday.' },
      { n: 3, kind: 'file', ref: 'FILE-7', title: 'contract.pdf', revision: 1, excerpt: '2% penalty.', where: 'Attached to TASK-12', downloadUrl: `/api/workspaces/${WS}/files/${FILE}/content` },
      { n: 4, kind: 'file', ref: 'FILE-8', title: 'contract.pdf', revision: 1, excerpt: '2% penalty.', where: 'Attached to TASK-12' },
    ]);
    expect(chatMessageOf(cited([file]), { workspaceId: WS, baseUrl: 'https://x.test/api' }).citations?.[0]?.downloadUrl).toBe(`https://x.test/api/workspaces/${WS}/files/${FILE}/content`);
    expect(chatMessageOf(cited([{ ...task, fileId: FILE }]), PLACE).citations?.[0]).not.toHaveProperty('downloadUrl');
  });
});

describe('[web-api:chat-send-open-page] the open page goes in the send and in the retry', () => {
  const LIST = '019a0000-0000-7000-8000-000000000c11';

  it('[web-api:chat-send-open-page] the page comes from the route: the list (and the board), the task (and the move), the doc and the task panel; nothing outside these pages', () => {
    expect(chatHereOf(`/lists/${LIST}`, undefined)).toEqual({ kind: 'list', id: LIST });
    expect(chatHereOf(`/lists/${LIST}/`, undefined)).toEqual({ kind: 'list', id: LIST });
    expect(chatHereOf(`/lists/${LIST}/board`, undefined)).toEqual({ kind: 'list', id: LIST });
    expect(chatHereOf('/tasks/TASK-12', undefined)).toEqual({ kind: 'task', id: 'TASK-12' });
    expect(chatHereOf('/tasks/TASK-12/move', undefined)).toEqual({ kind: 'task', id: 'TASK-12' });
    expect(chatHereOf('/docs/DOC-3', undefined)).toEqual({ kind: 'doc', id: 'DOC-3' });
    expect(chatHereOf(`/lists/${LIST}`, 'TASK-9')).toEqual({ kind: 'task', id: 'TASK-9' });
    expect(chatHereOf('/', 'TASK-9')).toEqual({ kind: 'task', id: 'TASK-9' });
    expect(chatHereOf('/docs/DOC-3', 'TASK-9')).toEqual({ kind: 'task', id: 'TASK-9' });
    expect(chatHereOf(`/lists/${LIST}`, 'abc')).toEqual({ kind: 'list', id: LIST });
    for (const pathname of ['/', '/docs', '/docs/', '/lists', '/lists/', '/search', '/notifications', '/approvals', '/settings/ai', '/archived', '/imports/obsidian', '/tasks', '/chat']) {
      expect(chatHereOf(pathname, undefined)).toBeNull();
    }
    expect(chatHereOf('/lists/not-an-id', undefined)).toBeNull();
    expect(chatHereOf('/tasks/TASK-0', undefined)).toBeNull();
    expect(chatHereOf('/tasks/abc', undefined)).toBeNull();
    expect(chatHereOf('/docs/DOC-x', undefined)).toBeNull();
    expect(chatHereOf(`/lists/${LIST}/settings`, undefined)).toBeNull();
    expect(chatHereOf('/docs/DOC-3/history', undefined)).toBeNull();
    expect(chatHereOf('/settings/connections/abc', undefined)).toBeNull();
  });
});

describe('[web-api:chat-proposal-contract] the task proposal contract', () => {
  it('[web-api:chat-proposal-contract] the propose query is the proposal pill, without the null resultCount; search and read stay as they come', () => {
    expect(chatToolCallOf({ id: 'c1', kind: 'propose', label: 'Proposed tasks', status: 'done', resultCount: 2 })).toEqual({ id: 'c1', kind: 'propose', label: 'Proposed tasks', status: 'done', resultCount: 2 });
    expect(chatToolCallOf({ id: 'c2', kind: 'read', label: 'Read TASK-1', status: 'running', resultCount: null })).toEqual({ id: 'c2', kind: 'read', label: 'Read TASK-1', status: 'running' });
  });
});

describe('[web-api:chat-proposal-mapping] the task proposal in the message', () => {
  const PROPOSAL_ID = '019a0000-0000-7000-8000-000000000d01';
  const LIST = '019a0000-0000-7000-8000-000000000d02';
  const CREATED = '019a0000-0000-7000-8000-000000000d03';
  const FILE_ID = '019a0000-0000-7000-8000-000000000d04';
  const TASKS = [
    { title: 'Buy coffee', description: null, dueDate: null, priority: null, files: [] },
    {
      title: 'Call the bank',
      description: 'Request the statement',
      dueDate: '2026-11-27',
      priority: 'high',
      files: [{ fileId: FILE_ID, ref: 'FILE-7', name: 'statement.pdf' }],
    },
  ] as const;
  const SHOWN = [
    { title: 'Buy coffee', description: null, dueDate: null, priority: null, files: [] },
    { title: 'Call the bank', description: 'Request the statement', dueDate: '2026-11-27', priority: 'high', files: [{ ref: 'FILE-7', name: 'statement.pdf' }] },
  ];
  const proposed = (outcome: ChatTaskProposalOutput['outcome'], listId: string | null = LIST, replaces: string | null = null): ChatMessageOutput => ({
    id: ANSWER,
    role: 'assistant',
    status: 'done',
    markdown: 'I proposed 2 tasks.',
    createdAt: AT,
    toolCalls: [{ id: 'p1', kind: 'propose', label: 'Proposed tasks', status: 'done', resultCount: 2 }],
    feedback: null,
    proposal: { proposalId: PROPOSAL_ID, listId, tasks: TASKS.map((task) => ({ ...task, files: [...task.files] })), replaces, outcome },
  });

  it('[web-api:chat-proposal-mapping] the pending proposal carries the suggested list, the tasks and a null outcome, and the pill is the propose one', () => {
    const message = chatMessageOf(proposed(null), PLACE);
    expect(message.toolCalls).toEqual([{ id: 'p1', kind: 'propose', label: 'Proposed tasks', status: 'done', resultCount: 2 }]);
    expect(message.proposal).toEqual({ proposalId: PROPOSAL_ID, listId: LIST, tasks: SHOWN, replaces: false, outcome: null });
    expect(chatMessageOf(proposed(null, null), PLACE).proposal?.listId).toBeNull();
  });

  it('[web-api:chat-proposal-mapping] the card shows each task\'s files by ref and name (the id stays in the contract) and whether the proposal replaces another', () => {
    const replacing = chatMessageOf(proposed(null, LIST, CREATED), PLACE);
    expect(replacing.proposal?.replaces).toBe(true);
    expect(replacing.proposal?.tasks[1]?.files).toEqual([{ ref: 'FILE-7', name: 'statement.pdf' }]);
    const superseded = chatMessageOf(proposed({ state: 'superseded', listId: null, tasks: [] }), PLACE);
    expect(superseded.proposal?.outcome).toEqual({ state: 'superseded', listId: null, tasks: [] });
  });

  it('[web-api:chat-proposal-mapping] the accepted proposal carries the list and the tasks created with the ref; the discarded one, without list and without tasks', () => {
    const accepted = chatMessageOf(proposed({ state: 'accepted', listId: LIST, tasks: [{ id: CREATED, ref: 'TASK-41', title: 'Buy coffee' }] }), PLACE);
    expect(accepted.proposal?.outcome).toEqual({ state: 'accepted', listId: LIST, tasks: [{ id: CREATED, ref: 'TASK-41', title: 'Buy coffee' }] });
    const discarded = chatMessageOf(proposed({ state: 'discarded', listId: null, tasks: [] }), PLACE);
    expect(discarded.proposal?.outcome).toEqual({ state: 'discarded', listId: null, tasks: [] });
  });

  it('[web-api:chat-proposal-mapping] a message without a proposal does not get the key', () => {
    expect('proposal' in chatMessageOf(ANSWER_OUTPUT, PLACE)).toBe(false);
  });
});
