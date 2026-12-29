import { CHAT_SUGGESTIONS } from '#lib/chat';
import type {
  ChatCitation,
  ChatContextItem,
  ChatConversation,
  ChatConversationSummary,
  ChatMessageData,
  ChatProposalListOption,
  ChatProvider,
  ChatSelection,
  ChatSuggestion,
  ChatTaskEditItem,
  ChatDocActionItem,
  ChatStructureActionItem,
  ChatTaskItem,
  ChatTaskProposalItem,
  ChatUsage,
  ChatUsageRow,
} from '#lib/chat';
import type { ChatDocEditItem } from '#lib/domain';

import { NOW } from './tasks';

export const chatProviders: ChatProvider[] = [
  {
    id: 'anthropic',
    name: 'Claude',
    kind: 'cloud',
    models: [
      { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5', description: 'Fast, for short questions' },
      { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', description: 'Balanced: good for most questions' },
    ],
  },
  {
    id: 'openai',
    name: 'OpenAI',
    kind: 'cloud',
    models: [
      { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', description: 'Balanced: good for most questions' },
      { id: 'gpt-6-luna', name: 'GPT-6 Luna', description: 'Cheapest, for simple tasks' },
    ],
  },
  {
    id: 'google',
    name: 'Gemini',
    kind: 'cloud',
    models: [
      { id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen', description: 'Balanced: good for most questions' },
      { id: 'gemini-4-neon', name: 'Gemini 4 Neon', description: 'Most thorough, for long analyses' },
    ],
  },
  {
    id: 'ollama',
    name: 'Ollama',
    kind: 'local',
    models: [
      { id: 'gemma4', name: 'Gemma 4', description: 'Runs on this machine; nothing leaves it' },
      { id: 'llama3.1', name: 'Llama 3.1', description: 'Runs on this machine; nothing leaves it' },
    ],
    unavailable: "Ollama isn't running on this machine. Start it and choose the model again.",
  },
];

export const chatSelection: ChatSelection = { providerId: 'anthropic', modelId: 'claude-sonnet-5-5' };

export const chatSuggestions: ChatSuggestion[] = [...CHAT_SUGGESTIONS];

const contextTask135: ChatContextItem = { kind: 'task', id: 't-135', label: 'Citations by ref, revision and passage', hint: 'TASK-135' };
const contextListBackend: ChatContextItem = { kind: 'list', id: 'l-backend', label: 'Backend', hint: 'Physalis › v0.0' };
const contextFile: ChatContextItem = { kind: 'file', id: 'f-contract', label: 'mcp-contract.pdf', hint: '248 KB' };

export const chatContextOptions: ChatContextItem[] = [
  { kind: 'task', id: 't-104', label: 'Transactional quota of the creation session', hint: 'TASK-104' },
  { kind: 'task', id: 't-108', label: 'Expected revision in update_task', hint: 'TASK-108' },
  { kind: 'task', id: 't-129', label: 'Golden set with 30 questions', hint: 'TASK-129' },
  contextTask135,
  contextListBackend,
  { kind: 'list', id: 'l-brain', label: 'Brain', hint: 'Physalis › v1' },
  { kind: 'doc', id: 'd-search', label: 'Hybrid search', hint: 'Brain › Architecture' },
  { kind: 'doc', id: 'd-obsidian', label: 'Obsidian import', hint: 'Brain › Inbox' },
  contextFile,
];

export const chatContextSelected: ChatContextItem[] = [contextTask135, contextListBackend, contextFile];

export const chatContextUploading: ChatContextItem[] = [
  contextTask135,
  { kind: 'file', id: 'up-1', label: 'client-proposal.pdf', hint: '1.2 MB', upload: { status: 'uploading', progress: 40, error: null } },
];

export const chatContextUploadFailed: ChatContextItem[] = [
  contextTask135,
  { kind: 'file', id: 'up-2', label: 'cost-spreadsheet.xlsx', hint: '3.4 MB', upload: { status: 'failed', progress: 60, error: 'The connection dropped during the upload.' } },
];

export const chatContextSearchResults: ChatContextItem[] = [
  { kind: 'task', id: 't-140', label: 'Review the MCP contract', hint: 'TASK-140' },
  { kind: 'doc', id: 'd-contract', label: 'Contract of the tools', hint: 'Brain › Architecture' },
  contextFile,
];

export const chatHistory: ChatConversationSummary[] = [
  {
    id: 'c-semresp',
    title: 'Tasks with no assignee',
    updatedAt: '2026-10-27T10:05:00-03:00',
    preview: 'In Backend, 4 open tasks have no assignee',
  },
  {
    id: 'c-search',
    title: 'How hybrid search will work',
    updatedAt: '2026-10-27T09:12:00-03:00',
    preview: 'Search combines SQL, lexical and vector',
  },
  {
    id: 'c-week',
    title: 'Week plan',
    updatedAt: '2026-10-26T18:40:00-03:00',
    preview: 'Three deliveries are due by Friday',
  },
  {
    id: 'c-golden',
    title: 'Golden set questions',
    updatedAt: '2026-10-22T11:00:00-03:00',
    preview: 'I suggested 12 questions about refs and revisions',
  },
  {
    id: 'c-obsidian',
    title: 'Obsidian import',
    updatedAt: '2026-10-08T16:20:00-03:00',
    preview: 'The frontmatter becomes fields and the #tags become tags',
  },
];

const unassignedTasks: ChatTaskItem[] = [
  { ref: 'TASK-105', title: 'Test of parallel calls on the last unit', statusName: 'To do', statusGroup: 'not-started', priority: 'high' },
  { ref: 'TASK-111', title: 'Document the expected revision in the contract', statusName: 'To do', statusGroup: 'not-started', priority: 'none' },
  { ref: 'TASK-112', title: 'Stable source of tasks imported from Obsidian', statusName: 'To do', statusGroup: 'not-started', priority: 'normal' },
  { ref: 'TASK-114', title: 'Token limit per tool response', statusName: 'To do', statusGroup: 'not-started', priority: 'none' },
];

const citationDoc: ChatCitation = {
  n: 1,
  kind: 'doc',
  ref: 'Hybrid search',
  title: 'Hybrid search: layers and fusion',
  revision: 7,
  excerpt:
    'Layers 3 and 4 run together as hybrid search, fused by Reciprocal Rank Fusion. The reranker only goes in if the golden set shows a gain.',
  where: 'Brain › Architecture',
};

const citationTask130: ChatCitation = {
  n: 2,
  kind: 'task',
  ref: 'TASK-130',
  title: 'Measure p95 of lexical search',
  revision: 2,
  excerpt: 'Measure the p95 of lexical search with 10k items, with and without unaccent, before turning on the fusion.',
  where: 'Physalis › v1 › Brain',
};

const citationTask135: ChatCitation = {
  n: 3,
  kind: 'task',
  ref: 'TASK-135',
  title: 'Citations by ref, revision and passage',
  revision: 5,
  excerpt: 'Every answer cites the item (ref), the revision read and the exact passage. An unsupported citation is flagged, never deleted.',
  where: 'Physalis › v1 › Brain',
};

export const chatCitations: ChatCitation[] = [citationDoc, citationTask130, citationTask135];

export const userMessage: ChatMessageData = {
  id: 'm-u1',
  role: 'user',
  markdown: 'Which Backend tasks are without an assignee?',
  createdAt: '2026-10-27T10:04:00-03:00',
};

export const tasksAnswer: ChatMessageData = {
  id: 'm-a1',
  role: 'assistant',
  status: 'done',
  model: 'Claude Sonnet 5.5',
  createdAt: '2026-10-27T10:05:00-03:00',
  toolCalls: [
    { id: 'tc-1', kind: 'search', label: 'Searched tasks for "no assignee"', resultCount: 4, status: 'done' },
    { id: 'tc-2', kind: 'read', label: 'Read the list Backend', status: 'done' },
  ],
  markdown:
    "In Backend, **4 open tasks** have no assignee. **TASK-105** is the one with the closest date: it's due today and hasn't been assigned yet.\n\nThe other three have no date and can wait for the next review of the list.",
  tasks: unassignedTasks,
  followUps: ['Assign all four to Claude Code', 'Split each one into subtasks', 'Create a project update'],
};

export const citedQuestion: ChatMessageData = {
  id: 'm-u2',
  role: 'user',
  markdown: 'How will hybrid search work? Cite the sources.',
  createdAt: '2026-10-27T09:10:00-03:00',
};

export const citedAnswer: ChatMessageData = {
  id: 'm-a2',
  role: 'assistant',
  status: 'done',
  model: 'Claude Sonnet 5.5',
  createdAt: '2026-10-27T09:12:00-03:00',
  toolCalls: [
    { id: 'tc-3', kind: 'search', label: 'Searched docs for "hybrid search"', resultCount: 3, status: 'done' },
    { id: 'tc-4', kind: 'search', label: 'Searched "p95 lexical search" in tasks', resultCount: 2, status: 'done' },
    { id: 'tc-5', kind: 'read', label: 'Read TASK-135', status: 'done' },
  ],
  markdown: [
    'The search runs **two layers at the same time** and merges the results [1]:',
    '',
    '- the **lexical** one, which uses the Postgres text index and never depends on embeddings [1];',
    '- the **vector** one, which compares the question embedding with the passages.',
    '',
    'The fusion is by Reciprocal Rank Fusion. Before turning it on, the p95 of the lexical one still needs measuring [2]. Each answer brings the ref, the revision and the passage read [3].',
    '',
    'To see the vector distance, the query looks like this:',
    '',
    '```sql',
    'select item_id, 1 - (embedding <=> $1) as score',
    'from chunks',
    'where workspace_id = $2',
    'order by embedding <=> $1',
    'limit 8;',
    '```',
    '',
    'The limit of 8 passages is my suggestion, with no source in the items checked.',
  ].join('\n'),
  citations: chatCitations,
  unsupportedClaims: 1,
  followUps: ['Compare with lexical search only', 'List the tasks that depend on this'],
};

export const streamingAnswer: ChatMessageData = {
  id: 'm-a3',
  role: 'assistant',
  status: 'streaming',
  model: 'Claude Sonnet 5.5',
  createdAt: '2026-10-27T14:29:50-03:00',
  toolCalls: [
    { id: 'tc-6', kind: 'search', label: 'Searched tasks for "due this week"', resultCount: 6, status: 'done' },
    { id: 'tc-7', kind: 'read', label: 'Reading the 6 tasks', status: 'running' },
  ],
  markdown: '**Six tasks** are due this week. The two most urgent are TASK-104, which is already past its deadline, and',
};

export const stoppedAnswer: ChatMessageData = {
  id: 'm-a4',
  role: 'assistant',
  status: 'stopped',
  model: 'Claude Sonnet 5.5',
  createdAt: '2026-10-27T14:20:00-03:00',
  markdown: '**Six tasks** are due this week. The two most urgent are TASK-104, which is already past its deadline, and',
};

export const failedAnswer: ChatMessageData = {
  id: 'm-a7',
  role: 'assistant',
  status: 'failed',
  model: 'Claude Sonnet 5.5',
  createdAt: '2026-10-27T14:21:00-03:00',
  toolCalls: [{ id: 'tc-10', kind: 'search', label: 'Searched tasks for "due this week"', resultCount: 6, status: 'done' }],
  markdown: '**Six tasks** are due this week. The two most urgent are TASK-104, which is already past its deadline, and',
};

export const failedEmptyAnswer: ChatMessageData = {
  id: 'm-a8',
  role: 'assistant',
  status: 'failed',
  model: 'Claude Sonnet 5.5',
  createdAt: '2026-10-27T14:22:00-03:00',
  markdown: '',
};

export const conversationTasks: ChatConversation = {
  id: 'c-semresp',
  title: 'Tasks with no assignee',
  messages: [userMessage, tasksAnswer],
};

export const conversationCited: ChatConversation = {
  id: 'c-search',
  title: 'How hybrid search will work',
  messages: [citedQuestion, citedAnswer],
};

export const conversationStreaming: ChatConversation = {
  id: 'c-week',
  title: "What's due this week",
  messages: [
    { id: 'm-u3', role: 'user', markdown: "What's due this week, from most to least urgent?", createdAt: '2026-10-27T14:29:40-03:00' },
    streamingAnswer,
  ],
};

export const conversationWithContext: ChatConversation = {
  id: 'c-context',
  title: 'How citation works',
  messages: [
    {
      id: 'm-u4',
      role: 'user',
      markdown: 'Summarize what TASK-135 asks for, using the MCP contract.',
      createdAt: '2026-10-27T14:00:00-03:00',
      context: chatContextSelected,
    },
    {
      id: 'm-a5',
      role: 'assistant',
      status: 'done',
      model: 'Claude Sonnet 5.5',
      createdAt: '2026-10-27T14:00:30-03:00',
      toolCalls: [{ id: 'tc-8', kind: 'read', label: 'Read 3 items from the context', status: 'done' }],
      markdown:
        '**TASK-135** asks that every answer cite the item, the revision and the passage [3]. The MCP contract already returns the revision on every read [1], so the citation only needs to keep it.',
      citations: [citationTask135, citationDoc],
    },
  ],
};

export const conversationSimple: ChatConversation = {
  id: 'c-golden',
  title: 'Golden set questions',
  messages: [
    {
      id: 'm-u5',
      role: 'user',
      markdown: 'What is left for the golden set to run in CI?',
      createdAt: '2026-10-27T13:40:00-03:00',
    },
    {
      id: 'm-a6',
      role: 'assistant',
      status: 'done',
      model: 'Claude Sonnet 5.5',
      createdAt: '2026-10-27T13:41:00-03:00',
      toolCalls: [{ id: 'tc-9', kind: 'search', label: 'Searched "golden set" in tasks', resultCount: 2, status: 'done' }],
      markdown: [
        '**Two things** are missing:',
        '',
        '1. the 30 questions with the expected answer, which are in TASK-129;',
        '2. the p95 measurement of lexical search, in TASK-130, to know the time limit of each layer.',
        '',
        '> The first round can be *manual*; CI only needs to block the merge when the score drops.',
      ].join('\n'),
      followUps: ['Open TASK-129', 'Suggest 10 questions to start'],
    },
  ],
};

export const conversationUnanswered: ChatConversation = {
  id: 'c-semresp',
  title: 'Tasks with no assignee',
  messages: [userMessage],
};

const weekQuestion: ChatMessageData = {
  id: 'm-u6',
  role: 'user',
  markdown: "What's due this week, from most to least urgent?",
  createdAt: '2026-10-27T14:19:40-03:00',
};

export const conversationStopped: ChatConversation = { id: 'c-week', title: "What's due this week", messages: [weekQuestion, stoppedAnswer] };

export const conversationFailed: ChatConversation = { id: 'c-week', title: "What's due this week", messages: [weekQuestion, failedAnswer] };

export const conversationFailedEmpty: ChatConversation = { id: 'c-week', title: "What's due this week", messages: [weekQuestion, failedEmptyAnswer] };

export const emptyConversation: ChatConversation = { id: null, title: 'New conversation', messages: [] };

export const chatNow = NOW;

export const chatProposalListOptions: ChatProposalListOption[] = [
  { id: 'l-backend', name: 'Backend', path: 'Physalis › v0.0' },
  { id: 'l-interface', name: 'Interface', path: 'Physalis › v0.0' },
  { id: 'l-launch', name: 'Launch', path: 'Physalis › v0.1' },
];

export const chatTaskProposal: ChatTaskProposalItem = {
  proposalId: 'p-1',
  listId: 'l-backend',
  tasks: [
    {
      title: 'Measure the p95 of lexical search with 10k tasks',
      description: 'Run the golden set against the dev database and note the p95 of each layer of hybrid search before touching the index.',
      dueDate: '2026-10-30',
      priority: 'urgent',
    },
    { title: 'Create the trigram index on docs.title', description: null, dueDate: '2026-11-03', priority: 'high' },
    { title: 'Document the 0.5 cutoff of the semantic layer', description: 'One sentence in the search guide.', dueDate: null, priority: 'normal' },
  ],
  outcome: null,
};

export const chatTaskProposalNoList: ChatTaskProposalItem = { ...chatTaskProposal, proposalId: 'p-2', listId: null };

export const chatTaskProposalAccepted: ChatTaskProposalItem = {
  ...chatTaskProposal,
  proposalId: 'p-3',
  outcome: {
    state: 'accepted',
    listId: 'l-backend',
    tasks: [
      { id: 't-201', ref: 'TASK-201', title: 'Measure the p95 of lexical search with 10k tasks' },
      { id: 't-202', ref: 'TASK-202', title: 'Create the trigram index on docs.title' },
      { id: 't-203', ref: 'TASK-203', title: 'Document the 0.5 cutoff of the semantic layer' },
    ],
  },
};

export const chatTaskProposalDiscarded: ChatTaskProposalItem = {
  ...chatTaskProposal,
  proposalId: 'p-4',
  outcome: { state: 'discarded', listId: null, tasks: [] },
};

export const chatTaskProposalWithFiles: ChatTaskProposalItem = {
  proposalId: 'p-5',
  listId: 'l-launch',
  tasks: [
    {
      title: 'Review the contract with the hosting provider',
      description: 'Check the penalty clauses and the notice deadline before the renewal.',
      dueDate: '2026-11-28',
      priority: 'high',
      files: [
        { ref: 'FILE-14', name: 'Hosting contract 2027 - signed final version.pdf' },
        { ref: 'FILE-15', name: 'costs-2026.csv' },
      ],
    },
    { title: 'Tell finance about the new amount', description: null, dueDate: null, priority: null },
  ],
  outcome: null,
};

export const chatTaskProposalReplacing: ChatTaskProposalItem = { ...chatTaskProposalWithFiles, proposalId: 'p-6', replaces: true };

export const chatTaskProposalSuperseded: ChatTaskProposalItem = {
  ...chatTaskProposal,
  proposalId: 'p-7',
  outcome: { state: 'superseded', listId: null, tasks: [] },
};

export const proposalAnswer: ChatMessageData = {
  id: 'm-a-proposal',
  role: 'assistant',
  status: 'done',
  model: 'Claude Sonnet 5.5',
  createdAt: '2026-10-27T10:21:00-03:00',
  toolCalls: [
    { id: 'tc-p1', kind: 'search', label: 'Searched "hybrid search" in tasks', resultCount: 5, status: 'done' },
    { id: 'tc-p2', kind: 'propose', label: 'Proposed tasks', status: 'done' },
  ],
  markdown: 'To close the search measurement, I propose **three tasks** in Backend. You choose which ones to create and in which list.',
  proposal: chatTaskProposal,
};

const proposalQuestion: ChatMessageData = {
  id: 'm-u-proposal',
  role: 'user',
  markdown: 'Create the tasks still needed to measure hybrid search.',
  createdAt: '2026-10-27T10:20:00-03:00',
};

export const conversationProposal: ChatConversation = {
  id: 'c-proposal',
  title: 'Tasks to measure search',
  messages: [proposalQuestion, proposalAnswer],
};

export const chatTaskEdit: ChatTaskEditItem = {
  editId: 'e-1',
  taskId: 't-12',
  ref: 'TASK-12',
  title: 'Review the contract delivery deadline',
  changes: [
    { field: 'status', label: 'Status', before: 'To do', after: 'In progress' },
    { field: 'dueDate', label: 'Due date', before: '', after: '27/11/2026' },
    { field: 'priority', label: 'Priority', before: 'Normal', after: 'High' },
  ],
  state: 'applied',
};

export const chatTaskEditUndone: ChatTaskEditItem = { ...chatTaskEdit, editId: 'e-2', state: 'undone' };

export const chatTaskEditSecond: ChatTaskEditItem = {
  editId: 'e-3',
  taskId: 't-15',
  ref: 'TASK-15',
  title: 'Close the contract with the storage provider and check the exit clauses',
  changes: [{ field: 'assignee', label: 'Assignee', before: 'Ana Souza', after: '' }],
  state: 'applied',
};

export const editAnswer: ChatMessageData = {
  id: 'm-a-edit',
  role: 'assistant',
  status: 'done',
  model: 'Claude Sonnet 5.5',
  createdAt: '2026-10-27T10:31:00-03:00',
  toolCalls: [
    { id: 'tc-e1', kind: 'read', label: 'Read TASK-12', status: 'done' },
    { id: 'tc-e2', kind: 'write', label: 'Edited TASK-12', status: 'done' },
    { id: 'tc-e3', kind: 'write', label: 'Edited TASK-15', status: 'done' },
  ],
  markdown: 'I moved TASK-12 to **In progress**, with a deadline of Nov 27, 2026 and high priority, and removed the assignee from TASK-15.',
  edits: [chatTaskEdit, chatTaskEditSecond],
};

const editQuestion: ChatMessageData = {
  id: 'm-u-edit',
  role: 'user',
  markdown: 'Start TASK-12 with a deadline of Nov 27 and high priority, and remove Ana from TASK-15.',
  createdAt: '2026-10-27T10:30:00-03:00',
};

export const conversationEdit: ChatConversation = {
  id: 'c-edit',
  title: 'Adjustments to the contract tasks',
  messages: [editQuestion, editAnswer],
};

export const conversationEditUndone: ChatConversation = {
  ...conversationEdit,
  messages: [editQuestion, { ...editAnswer, edits: [chatTaskEditUndone, chatTaskEditSecond] }],
};

export const chatDocArchived: ChatDocActionItem = {
  actionId: 'da-1',
  docId: 'd-4',
  ref: 'DOC-4',
  title: 'October meeting minutes',
  action: 'archive',
  state: 'applied',
  docState: 'archived',
};

export const chatDocTrashed: ChatDocActionItem = {
  actionId: 'da-2',
  docId: 'd-9',
  ref: 'DOC-9',
  title: 'Draft of the old plan',
  action: 'delete',
  state: 'applied',
  docState: 'trash',
};

export const chatDocArchivedUndone: ChatDocActionItem = { ...chatDocArchived, state: 'undone', docState: 'active' };

export const chatDocGone: ChatDocActionItem = { ...chatDocTrashed, actionId: 'da-3', ref: 'DOC-11', title: 'DOC-11', docState: 'gone' };

const docActionQuestion: ChatMessageData = {
  id: 'm-u-docs',
  role: 'user',
  markdown: 'Archive the October minutes and move the draft of the old plan to Trash.',
  createdAt: '2026-10-27T11:00:00-03:00',
};

export const docActionAnswer: ChatMessageData = {
  id: 'm-a-docs',
  role: 'assistant',
  status: 'done',
  model: 'Claude Sonnet 5.5',
  createdAt: '2026-10-27T11:00:30-03:00',
  toolCalls: [
    { id: 'tc-d1', kind: 'write', label: 'Archived DOC-4', status: 'done' },
    { id: 'tc-d2', kind: 'write', label: 'Moved DOC-9 to Trash', status: 'done' },
  ],
  markdown: 'I archived DOC-4 and moved DOC-9 to Trash. Both can be brought back with **Undo** on each card.',
  docActions: [chatDocArchived, chatDocTrashed],
};

export const conversationDocAction: ChatConversation = {
  id: 'c-docs',
  title: 'Docs cleanup',
  messages: [docActionQuestion, docActionAnswer],
};

export const conversationDocActionUndone: ChatConversation = {
  ...conversationDocAction,
  messages: [docActionQuestion, { ...docActionAnswer, docActions: [chatDocArchivedUndone, chatDocGone] }],
};

export const chatDocEditPending: ChatDocEditItem = {
  editId: 'de-1',
  docId: 'd-3',
  ref: 'DOC-3',
  title: '4th quarter plan',
  docState: 'active',
  edit: { status: 'pending' },
  undo: null,
};

export const chatDocEditApplied: ChatDocEditItem = { ...chatDocEditPending, edit: { status: 'applied' } };

export const chatDocEditFailed: ChatDocEditItem = {
  ...chatDocEditPending,
  editId: 'de-2',
  docId: 'd-7',
  ref: 'DOC-7',
  title: 'Meeting notes with the print shop',
  edit: { status: 'failed', code: 'text_not_found' },
};

export const chatDocEditUndoing: ChatDocEditItem = { ...chatDocEditApplied, undo: { status: 'pending', restored: 1, kept: 0 } };

export const chatDocEditUndone: ChatDocEditItem = { ...chatDocEditApplied, undo: { status: 'applied', restored: 2, kept: 0 } };

export const chatDocEditUndoneKept: ChatDocEditItem = { ...chatDocEditApplied, undo: { status: 'applied', restored: 1, kept: 1 } };

export const chatDocEditUndoFailed: ChatDocEditItem = { ...chatDocEditApplied, docState: 'trash', undo: { status: 'failed', code: 'doc_not_found', restored: 1, kept: 0 } };

export const chatDocEditGone: ChatDocEditItem = { ...chatDocEditApplied, editId: 'de-3', docId: 'd-12', ref: 'DOC-12', title: 'DOC-12', docState: 'gone' };

const docEditQuestion: ChatMessageData = {
  id: 'm-u-doc-edit',
  role: 'user',
  markdown: 'Remove the paragraph about the fair from the 4th quarter plan and fix the date in the print shop notes.',
  createdAt: '2026-10-27T15:00:00-03:00',
};

export const docEditAnswer: ChatMessageData = {
  id: 'm-a-doc-edit',
  role: 'assistant',
  status: 'done',
  model: 'Claude Sonnet 5.5',
  createdAt: '2026-10-27T15:00:40-03:00',
  toolCalls: [
    { id: 'tc-de1', kind: 'read', label: 'Read DOC-3', status: 'done', resultCount: 1 },
    { id: 'tc-de2', kind: 'write', label: 'Edited DOC-3', status: 'done' },
    { id: 'tc-de3', kind: 'write', label: 'Edited DOC-7', status: 'done' },
  ],
  markdown: 'I removed the fair paragraph from DOC-3 and fixed the date in DOC-7. The edit can be reverted with **Undo** on the card.',
  docEdits: [chatDocEditApplied, chatDocEditFailed],
};

export const conversationDocEdit: ChatConversation = {
  id: 'c-doc-edit',
  title: 'Quarterly docs review',
  messages: [docEditQuestion, docEditAnswer],
};

export const conversationDocEditUndone: ChatConversation = {
  ...conversationDocEdit,
  messages: [docEditQuestion, { ...docEditAnswer, docEdits: [chatDocEditUndoneKept, chatDocEditFailed] }],
};

export const chatStructureFolderCreated: ChatStructureActionItem = {
  actionId: 'sa-1',
  action: 'create_folder',
  nodeKind: 'folder',
  nodeId: 'f-construction',
  ref: null,
  name: 'Construction',
  from: null,
  to: ['Home'],
  reordered: false,
  state: 'applied',
  nodeState: 'active',
};

export const chatStructureListMoved: ChatStructureActionItem = {
  actionId: 'sa-2',
  action: 'move_list',
  nodeKind: 'list',
  nodeId: 'l-shopping',
  ref: null,
  name: 'Shopping',
  from: ['Home'],
  to: ['Home', 'Construction'],
  reordered: false,
  state: 'applied',
  nodeState: 'active',
};

export const chatStructureDocMoved: ChatStructureActionItem = {
  actionId: 'sa-3',
  action: 'move_doc',
  nodeKind: 'doc',
  nodeId: 'd-budget',
  ref: 'DOC-14',
  name: 'Renovation budget',
  from: ['Home'],
  to: ['Home', 'Construction', 'Shopping'],
  reordered: false,
  state: 'applied',
  nodeState: 'active',
};

export const chatStructureSpaceReordered: ChatStructureActionItem = {
  actionId: 'sa-4',
  action: 'reorder_space',
  nodeKind: 'space',
  nodeId: 's-home',
  ref: null,
  name: 'Home',
  from: null,
  to: null,
  reordered: true,
  state: 'applied',
  nodeState: 'active',
};

export const chatStructureListMovedUndone: ChatStructureActionItem = { ...chatStructureListMoved, state: 'undone' };

export const chatStructureFolderCreatedUndone: ChatStructureActionItem = { ...chatStructureFolderCreated, state: 'undone', nodeState: 'archived' };

export const chatStructureLongPath: ChatStructureActionItem = {
  ...chatStructureListMoved,
  actionId: 'sa-5',
  name: 'Suppliers of electrical and plumbing materials',
  from: ['Beach house', 'Second floor renovation', 'Old budgets'],
  to: ['Beach house', 'Second floor renovation', 'Approved budgets', 'Suppliers'],
};

const structureQuestion: ChatMessageData = {
  id: 'm-u-structure',
  role: 'user',
  markdown: 'Create the folder Construction in Home and move the list Shopping inside it.',
  createdAt: '2026-10-27T11:10:00-03:00',
};

export const structureActionAnswer: ChatMessageData = {
  id: 'm-a-structure',
  role: 'assistant',
  status: 'done',
  model: 'Claude Sonnet 5.5',
  createdAt: '2026-10-27T11:10:30-03:00',
  toolCalls: [
    { id: 'tc-s0', kind: 'read', label: 'Checked spaces, folders and lists', status: 'done', resultCount: 6 },
    { id: 'tc-s1', kind: 'write', label: 'Created the folder “Construction”', status: 'done' },
    { id: 'tc-s2', kind: 'write', label: 'Moved a list', status: 'done' },
  ],
  markdown: 'I created the folder **Construction** in Home and moved the list Shopping inside it. Both actions can be reverted with **Undo** on each card.',
  structureActions: [chatStructureFolderCreated, chatStructureListMoved],
};

export const conversationStructureAction: ChatConversation = {
  id: 'c-structure',
  title: 'Organize the renovation',
  messages: [structureQuestion, structureActionAnswer],
};

export const conversationStructureActionUndone: ChatConversation = {
  ...conversationStructureAction,
  messages: [structureQuestion, { ...structureActionAnswer, structureActions: [chatStructureFolderCreatedUndone, chatStructureListMovedUndone] }],
};

const usageClaude: ChatUsageRow = {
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

export const chatUsage: ChatUsage = {
  rows: [usageClaude],
  total: { calls: 3, inputTokens: 12345, outputTokens: 2310, costMicros: 12300 },
};

export const chatUsageTwoProviders: ChatUsage = {
  rows: [
    usageClaude,
    {
      provider: 'openai',
      providerName: 'OpenAI',
      providerKind: 'cloud',
      model: 'gpt-6-luna',
      modelName: 'GPT-6 Luna',
      calls: 1,
      inputTokens: 1870,
      outputTokens: 402,
      costMicros: 640,
    },
    {
      provider: 'ollama',
      providerName: 'Ollama',
      providerKind: 'local',
      model: 'llama3.1',
      modelName: 'Llama 3.1',
      calls: 2,
      inputTokens: 4120,
      outputTokens: 980,
      costMicros: 0,
    },
  ],
  total: { calls: 6, inputTokens: 18335, outputTokens: 3692, costMicros: 12940 },
};

export const chatUsageEmpty: ChatUsage = { rows: [], total: { calls: 0, inputTokens: 0, outputTokens: 0, costMicros: 0 } };
