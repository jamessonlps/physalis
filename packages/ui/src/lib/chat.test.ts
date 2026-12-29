import { describe, expect, it } from 'vitest';

import {
  CHAT_SUGGESTIONS,
  answerSavedMarkdown,
  answerTextForCopy,
  chatFailureBlocks,
  chatFailureText,
  chatTitleFrom,
  citationOfHref,
  citationOpenAction,
  citationOpenLabel,
  earlierMessagesText,
  earlierScrollTop,
  formatUsageCost,
  formatUsageTokens,
  moreConversationsText,
  conversationDayGroup,
  filterConversations,
  findChatModel,
  groupConversations,
  isUploadingContext,
  linkCitations,
  proposalAcceptInput,
  proposalAcceptedText,
  proposalCreateLabel,
  proposalDiscardedText,
  proposalFilesLabel,
  proposalPendingHint,
  proposalSupersededText,
  proposalListChoice,
  proposalPriorityBadge,
  savedTitleFrom,
  taskEditBadgeText,
  taskEditChangeText,
  taskEditStateText,
  taskEditUndoLabel,
  taskEditValueText,
  usageButtonText,
  usageRowCostText,
  usageStateText,
  usageTotalCostText,
  type ChatCitation,
  type ChatConversationSummary,
  type ChatUsage,
  type ChatUsageRow,
  type ChatFailure,
  type ChatProposalListOption,
  type ChatProvider,
} from './chat.ts';

const NOW = '2026-10-27T14:30:00-03:00';

function conversation(id: string, title: string, updatedAt: string, preview = ''): ChatConversationSummary {
  return { id, title, updatedAt, preview };
}

describe('citations in the text', () => {
  it('links [n] to the citations that exist', () => {
    expect(linkCitations('The search uses pgvector [1] and trigrams [2].', [1, 2])).toBe(
      'The search uses pgvector [1](#cite:1) and trigrams [2](#cite:2).',
    );
  });

  it('leaves as is the number with no citation, the common link and the code', () => {
    expect(linkCitations('See [3] and [site](http://a.b) and [1](http://a.b).', [1])).toBe(
      'See [3] and [site](http://a.b) and [1](http://a.b).',
    );
    expect(linkCitations('Use `list[1]` and\n```ts\nconst x = list[1];\n```\noutside [1]', [1])).toBe(
      'Use `list[1]` and\n```ts\nconst x = list[1];\n```\noutside [1](#cite:1)',
    );
  });

  it('links a citation followed by a colon, but not a link definition at the start of a line', () => {
    expect(linkCitations('The results [1]: the lexical one.', [1])).toBe('The results [1](#cite:1): the lexical one.');
    expect(linkCitations('[1]: https://example.com', [1])).toBe('[1]: https://example.com');
  });

  it('reads the number of an internal link', () => {
    expect(citationOfHref('#cite:2')).toBe(2);
    expect(citationOfHref('#cite:x')).toBeNull();
    expect(citationOfHref('https://example.com')).toBeNull();
    expect(citationOfHref(undefined)).toBeNull();
  });

  it('adds the list of sources when copying an answer with citations', () => {
    const text = answerTextForCopy('Answer [1].', [
      { n: 1, kind: 'task', ref: 'TASK-103', title: 'Idempotency', revision: 4, excerpt: 'passage' },
    ]);
    expect(text).toBe('Answer [1].\n\nSources:\n[1] TASK-103 (revision 4): Idempotency');
    expect(answerTextForCopy('  No sources. ')).toBe('No sources.');
  });
});

describe('conversation history', () => {
  const [today, yesterday, week, older] = [
    conversation('a', 'Tasks with no assignee', '2026-10-27T10:00:00-03:00', 'Which tasks in Backend'),
    conversation('b', 'Plan for pgvector', '2026-10-26T18:00:00-03:00'),
    conversation('c', 'Week summary', '2026-10-22T09:00:00-03:00'),
    conversation('d', 'Obsidian import', '2026-09-30T09:00:00-03:00'),
  ] as const;
  const list = [today, yesterday, week, older];

  it('classifies the day relative to now', () => {
    expect(conversationDayGroup(today.updatedAt, NOW)).toBe('today');
    expect(conversationDayGroup(yesterday.updatedAt, NOW)).toBe('yesterday');
    expect(conversationDayGroup(week.updatedAt, NOW)).toBe('week');
    expect(conversationDayGroup(older.updatedAt, NOW)).toBe('older');
  });

  it('groups from the most recent to the oldest and hides empty groups', () => {
    const groups = groupConversations([older, today, yesterday], NOW);
    expect(groups.map((entry) => entry.group)).toEqual(['today', 'yesterday', 'older']);
    expect(groups[0]?.items.map((item) => item.id)).toEqual(['a']);
  });

  it('filters by title and by the start of the message, ignoring accents and case', () => {
    expect(filterConversations(list, 'ASSIGNEE').map((item) => item.id)).toEqual(['a']);
    expect(filterConversations(list, 'backend').map((item) => item.id)).toEqual(['a']);
    expect(filterConversations(list, 'IMPORT').map((item) => item.id)).toEqual(['d']);
    expect(filterConversations(list, '  ')).toHaveLength(4);
    expect(filterConversations(list, 'zzz')).toHaveLength(0);
  });
});

describe('conversation title', () => {
  it('uses the first line of the question', () => {
    expect(chatTitleFrom("Which tasks are overdue?\nAnd today's?")).toBe('Which tasks are overdue?');
  });

  it('cuts at the limit without splitting a word', () => {
    const title = chatTitleFrom('Summarize everything decided about hybrid search and fusion by Reciprocal Rank Fusion');
    expect(title.length).toBeLessThanOrEqual(49);
    expect(title.endsWith('…')).toBe(true);
  });

  it('falls back to a default name when there is no text', () => {
    expect(chatTitleFrom('   ')).toBe('New conversation');
  });
});

describe('chosen model', () => {
  const providers: ChatProvider[] = [
    { id: 'anthropic', name: 'Claude', kind: 'cloud', models: [{ id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' }] },
  ];

  it('finds the provider and the model', () => {
    expect(findChatModel(providers, { providerId: 'anthropic', modelId: 'claude-sonnet-5-5' })?.model.name).toBe('Claude Sonnet 5.5');
  });

  it('returns null when the choice no longer exists', () => {
    expect(findChatModel(providers, { providerId: 'anthropic', modelId: 'removed' })).toBeNull();
    expect(findChatModel(providers, { providerId: 'other', modelId: 'claude-sonnet-5-5' })).toBeNull();
  });
});

describe('chat failures', () => {
  const now = '2026-11-19T21:00:00-03:00';
  const resetsAt = '2026-11-20T00:00:00-03:00';

  it('[ui:chat-web-texts] each failure has the exact title and body, per action', () => {
    expect(chatFailureText({ kind: 'limit', providerId: 'openai', limit: 'US$ 5,00', resetsAt }, now)).toEqual({
      title: 'Daily limit reached',
      body: 'The limit of US$ 5,00 per day was reached and resets in 3 h. Choose another model to continue now.',
    });
    const without = { title: 'Daily limit reached', body: 'The daily limit was reached. Choose another model to continue now.' };
    expect(chatFailureText({ kind: 'limit', providerId: 'openai' }, now)).toEqual(without);
    expect(chatFailureText({ kind: 'limit', providerId: 'openai', limit: 'US$ 5,00' }, now)).toEqual(without);
    expect(chatFailureText({ kind: 'limit', providerId: 'openai', resetsAt }, now)).toEqual(without);

    const retry = (reason: 'provider' | 'busy' | 'interrupted' | 'network' | 'unexpected') => chatFailureText({ kind: 'retry', reason }, now);
    expect(retry('provider')).toEqual({ title: 'No response received', body: "The AI service didn't respond. Nothing was changed. Try again or choose another model." });
    expect(retry('busy')).toEqual({ title: 'No response received', body: 'Too many responses are in progress. Wait a few seconds and try again.' });
    expect(retry('interrupted')).toEqual({ title: 'No response received', body: 'The response was cut off before the end. Nothing was changed. Try again.' });
    expect(retry('network')).toEqual({ title: 'No response received', body: 'The connection to the server dropped. Nothing was changed. Check your connection and try again.' });
    expect(retry('unexpected')).toEqual({ title: 'No response received', body: 'Something failed on our side. Nothing was changed. Try again.' });

    expect(chatFailureText({ kind: 'setup' }, now)).toEqual({
      title: 'AI needs setup',
      body: "The server couldn't use this model. Check the models in Settings > AI or choose another one.",
    });
    expect(chatFailureText({ kind: 'policy' }, now)).toEqual({
      title: 'This context needs another model',
      body: "This model can't read some items in the context. Choose a model that runs on this machine or remove the items from the context.",
    });
  });

  it('[ui:chat-web-texts] no phrase mentions a provider, model, space or "Local only"', () => {
    const failures: ChatFailure[] = [
      { kind: 'limit', providerId: 'openai', limit: 'US$ 5,00', resetsAt },
      { kind: 'limit', providerId: 'anthropic' },
      ...(['provider', 'busy', 'interrupted', 'network', 'unexpected'] as const).map((reason): ChatFailure => ({ kind: 'retry', reason })),
      { kind: 'setup' },
      { kind: 'policy' },
    ];
    const forbidden = /openai|anthropic|claude|gemini|google|ollama|gpt|sonnet|llama|provider|space|local only/i;
    for (const failure of failures) {
      const { title, body } = chatFailureText(failure, now);
      expect(`${title} ${body}`, failure.kind).not.toMatch(forbidden);
    }
  });

  it('[ui:chat-web-texts] only the limit of the chosen provider locks the field', () => {
    const selection = { providerId: 'openai', modelId: 'gpt-6.2-sol' };
    expect(chatFailureBlocks({ kind: 'limit', providerId: 'openai' }, selection)).toBe(true);
    expect(chatFailureBlocks({ kind: 'limit', providerId: 'openai' }, { providerId: 'anthropic', modelId: 'claude-sonnet-5-5' })).toBe(false);
    expect(chatFailureBlocks({ kind: 'retry', reason: 'provider' }, selection)).toBe(false);
    expect(chatFailureBlocks({ kind: 'setup' }, selection)).toBe(false);
    expect(chatFailureBlocks({ kind: 'policy' }, selection)).toBe(false);
    expect(chatFailureBlocks(null, selection)).toBe(false);
  });

  it('[ui:chat-web-texts] the suggestions are generic and the chip that is uploading locks the sending', () => {
    expect(CHAT_SUGGESTIONS).toHaveLength(4);
    for (const item of CHAT_SUGGESTIONS) expect(`${item.title} ${item.prompt}`).not.toMatch(/backend|brain|physalis|hybrid search/i);
    const file = { kind: 'file' as const, id: 'f', label: 'a.txt' };
    expect(isUploadingContext([file])).toBe(false);
    expect(isUploadingContext([file, { ...file, upload: { status: 'failed', progress: 30, error: 'The upload failed.' } }])).toBe(false);
    expect(isUploadingContext([{ ...file, upload: { status: 'uploading', progress: 30, error: null } }])).toBe(true);
  });
});

describe('saving the answer', () => {
  const citations: ChatCitation[] = [
    { n: 2, kind: 'doc', ref: 'DOC-4', title: 'Minutes of the meeting', revision: 1, excerpt: 'x' },
    { n: 1, kind: 'task', ref: 'TASK-12', title: 'Review contract', revision: 3, excerpt: 'y' },
  ];

  it('[ui:chat-web-save-text] the title comes from the first line with text, without the Markdown marks', () => {
    expect(savedTitleFrom('## The deadline for **TASK-12** is [Friday](https://x.y) [1]\n\nMore.')).toBe('The deadline for TASK-12 is Friday');
    expect(savedTitleFrom('\n\n- `pgvector` and _trigrams_')).toBe('pgvector and trigrams');
    expect(savedTitleFrom('```sql\nselect 1;\n```\n> Use the query above.')).toBe('Use the query above.');
    expect(savedTitleFrom('1. First step')).toBe('First step');
    expect(savedTitleFrom('Summarize everything decided about hybrid search and fusion by Reciprocal Rank Fusion').endsWith('…')).toBe(true);
    expect(savedTitleFrom('```\nonly code\n```')).toBe('New conversation');
  });

  it('[ui:chat-web-save-text] the saved text carries the Sources section in number order; without citations, only the answer', () => {
    expect(answerSavedMarkdown('  The deadline is Friday [1], as in the minutes [2].  ', citations)).toBe(
      'The deadline is Friday [1], as in the minutes [2].\n\n## Sources\n\n- [1] TASK-12 · Review contract (revision 3)\n- [2] DOC-4 · Minutes of the meeting (revision 1)',
    );
    expect(answerSavedMarkdown(' No sources. ')).toBe('No sources.');
    expect(answerSavedMarkdown('No sources.', [])).toBe('No sources.');
  });
});

describe('[ui:chat-adjustments-texts] pagination and the citation that opens the file', () => {
  it('[ui:chat-adjustments-texts] the end-of-history button and the top-of-conversation button change text by state', () => {
    expect(moreConversationsText('idle')).toBe('Show more conversations');
    expect(moreConversationsText('loading')).toBe('Loading conversations');
    expect(moreConversationsText('error')).toBe("Couldn't load conversations");
    expect(earlierMessagesText('idle')).toBe('Earlier messages');
    expect(earlierMessagesText('loading')).toBe('Loading earlier messages');
    expect(earlierMessagesText('error')).toBe("Couldn't load messages");
  });

  it('[ui:chat-adjustments-texts] the cited file only opens with the content address; task and doc open through the screen button', () => {
    expect(citationOpenAction({ kind: 'file', downloadUrl: '/api/workspaces/w/files/f/content' }, false)).toBe('link');
    expect(citationOpenAction({ kind: 'file', downloadUrl: '/api/workspaces/w/files/f/content' }, true)).toBe('link');
    expect(citationOpenAction({ kind: 'file' }, true)).toBeNull();
    expect(citationOpenAction({ kind: 'file', downloadUrl: '' }, true)).toBeNull();
    expect(citationOpenAction({ kind: 'task' }, true)).toBe('button');
    expect(citationOpenAction({ kind: 'doc' }, true)).toBe('button');
    expect(citationOpenAction({ kind: 'task', downloadUrl: '/x' }, false)).toBeNull();
    expect(citationOpenAction({ kind: 'note' }, true)).toBeNull();
    expect(citationOpenLabel({ ref: 'FILE-12' })).toBe('Open FILE-12');
  });

  it('[ui:chat-adjustments-texts] the scroll for the earlier messages only applies to the conversation where it was asked for', () => {
    const anchor = { conversationId: 'c1', height: 1000, top: 40 };
    expect(earlierScrollTop(anchor, 'c1', 1600)).toBe(640);
    expect(earlierScrollTop(anchor, 'c2', 1600)).toBeNull();
    expect(earlierScrollTop(anchor, null, 1600)).toBeNull();
    expect(earlierScrollTop({ ...anchor, conversationId: null }, null, 900)).toBe(-60);
  });
});

describe('task proposal', () => {
  it('[ui:chat-proposal-texts] writes the create button, the acceptance and the discard with the right plural', () => {
    expect(proposalCreateLabel(1)).toBe('Create 1 task');
    expect(proposalCreateLabel(3)).toBe('Create 3 tasks');
    expect(proposalCreateLabel(20)).toBe('Create 20 tasks');
    expect(proposalCreateLabel(0)).toBe('Create tasks');
    expect(proposalAcceptedText(1, 'Backend')).toBe('Created 1 task in Backend');
    expect(proposalAcceptedText(3, 'Backend')).toBe('Created 3 tasks in Backend');
    expect(proposalAcceptedText(2, null)).toBe('Created 2 tasks');
    expect(proposalDiscardedText()).toBe('Proposal discarded');
    expect(proposalSupersededText()).toBe('Replaced by a newer proposal');
  });

  it('[ui:chat-proposal-files-texts] the pending hint says when the proposal replaces another, and the file list is named after the task', () => {
    expect(proposalPendingHint(false)).toBe('Nothing is created until you accept.');
    expect(proposalPendingHint(true)).toBe('Replaces the earlier proposal. Nothing is created until you accept.');
    expect(proposalFilesLabel('Review contract')).toBe('Files of Review contract');
  });

  it('[ui:chat-proposal-can-create] only sends with a chosen list and at least one checked task, with the checked indexes in order', () => {
    expect(proposalAcceptInput('l-backend', [true, false, true, true])).toEqual({ listId: 'l-backend', taskIndexes: [0, 2, 3] });
    expect(proposalAcceptInput('l-backend', [false, true])).toEqual({ listId: 'l-backend', taskIndexes: [1] });
    expect(proposalAcceptInput('l-backend', [false, false])).toBeNull();
    expect(proposalAcceptInput('l-backend', [])).toBeNull();
    expect(proposalAcceptInput(null, [true, true])).toBeNull();
  });

  it('[ui:chat-proposal-late-list] the suggested list follows the arrival of the options, and the choice of the person is never overwritten', () => {
    const options: ChatProposalListOption[] = [{ id: 'l-backend', name: 'Backend', path: 'Physalis › v0.0' }];
    expect(proposalListChoice(null, 'l-backend', [])).toBeNull();
    expect(proposalListChoice(null, 'l-backend', options)).toBe('l-backend');
    expect(proposalListChoice(null, 'l-another', options)).toBeNull();
    expect(proposalListChoice(null, null, options)).toBeNull();
    expect(proposalListChoice('l-interface', 'l-backend', [])).toBe('l-interface');
    expect(proposalListChoice('l-interface', 'l-backend', options)).toBe('l-interface');
  });

  it('gives a badge only to the urgent and high priorities', () => {
    expect(proposalPriorityBadge('urgent')).toBe('urgent');
    expect(proposalPriorityBadge('high')).toBe('high');
    expect(proposalPriorityBadge('normal')).toBeNull();
    expect(proposalPriorityBadge(null)).toBeNull();
  });
});

describe('Brain edit', () => {
  it('[ui:chat-edit-texts] the badge says who edited and the undone state gets its own', () => {
    expect(taskEditBadgeText()).toBe('Edited by Brain');
    expect(taskEditStateText('applied')).toBeNull();
    expect(taskEditStateText('undone')).toBe('Undone');
  });

  it('[ui:chat-edit-texts] the change line shows field, before and after, and an empty value becomes a dash', () => {
    expect(taskEditChangeText({ label: 'Status', before: 'To do', after: 'In progress' })).toBe('Status: To do → In progress');
    expect(taskEditChangeText({ label: 'Due date', before: '', after: '27/11/2026' })).toBe('Due date: — → 27/11/2026');
    expect(taskEditChangeText({ label: 'Assignee', before: 'Ana Souza', after: '  ' })).toBe('Assignee: Ana Souza → —');
    expect(taskEditValueText('High')).toBe('High');
    expect(taskEditValueText('')).toBe('—');
  });

  it('[ui:chat-edit-texts] the undo button changes its text while undoing', () => {
    expect(taskEditUndoLabel(false)).toBe('Undo');
    expect(taskEditUndoLabel(true)).toBe('Undoing…');
  });
});

const cloudRow: ChatUsageRow = {
  provider: 'anthropic',
  providerName: 'Claude',
  providerKind: 'cloud',
  model: 'claude-sonnet-5-5',
  modelName: 'Claude Sonnet 5.5',
  calls: 3,
  inputTokens: 12345,
  outputTokens: 2310,
  costMicros: 12300,
};
const localRow: ChatUsageRow = { ...cloudRow, provider: 'ollama', providerName: 'Ollama', providerKind: 'local', model: 'llama3.1', modelName: 'Llama 3.1', costMicros: 0 };

function usageOf(rows: ChatUsageRow[]): ChatUsage {
  return {
    rows,
    total: {
      calls: rows.reduce((sum, row) => sum + row.calls, 0),
      inputTokens: rows.reduce((sum, row) => sum + row.inputTokens, 0),
      outputTokens: rows.reduce((sum, row) => sum + row.outputTokens, 0),
      costMicros: rows.reduce((sum, row) => sum + row.costMicros, 0),
    },
  };
}

describe('conversation usage', () => {
  it('[ui:chat-usage-format] the cost in dollars shows four digits and a decimal point', () => {
    expect(formatUsageCost(0)).toBe('$0.0000');
    expect(formatUsageCost(100)).toBe('$0.0001');
    expect(formatUsageCost(12_300)).toBe('$0.0123');
    expect(formatUsageCost(12_500_000)).toBe('$12.5000');
    expect(formatUsageCost(1_234_500_000)).toBe('$1,234.5000');
  });

  it('[ui:chat-usage-format] the tokens show the thousands separator', () => {
    expect(formatUsageTokens(0)).toBe('0');
    expect(formatUsageTokens(999)).toBe('999');
    expect(formatUsageTokens(1234)).toBe('1,234');
    expect(formatUsageTokens(12345)).toBe('12,345');
    expect(formatUsageTokens(1_234_567)).toBe('1,234,567');
  });

  it('[ui:chat-usage-format] the local provider says "local, no cost" and the cloud one shows the cost', () => {
    expect(usageRowCostText(cloudRow)).toBe('$0.0123');
    expect(usageRowCostText(localRow)).toBe('local, no cost');
    expect(usageRowCostText({ providerKind: 'local', costMicros: 500 })).toBe('local, no cost');
  });

  it('[ui:chat-usage-format] the total adds up the cloud; only with local models is it also "local, no cost"', () => {
    expect(usageTotalCostText(usageOf([cloudRow, localRow]))).toBe('$0.0123');
    expect(usageTotalCostText(usageOf([localRow]))).toBe('local, no cost');
    expect(usageTotalCostText(usageOf([]))).toBe('$0.0000');
  });

  it('[ui:chat-usage-format] the header button shows the total only when there is usage', () => {
    expect(usageButtonText(usageOf([cloudRow]))).toBe('$0.0123');
    expect(usageButtonText(usageOf([localRow]))).toBe('local, no cost');
    expect(usageButtonText(usageOf([]))).toBeNull();
    expect(usageButtonText(null)).toBeNull();
    expect(usageButtonText(undefined)).toBeNull();
  });

  it('[ui:chat-usage-format] the loading, error and empty texts', () => {
    expect(usageStateText('loading')).toBe('Loading usage');
    expect(usageStateText('error')).toBe("Couldn't load usage");
    expect(usageStateText('empty')).toBe('No answers yet');
  });
});
