import type {
  ChatCitation,
  ChatContextItem,
  ChatMessageData,
  ChatProvider,
  ChatSelection,
  ChatTaskItem,
} from '@physalis/ui';

import type { StoredConversation } from '../engine/types';

export const CHAT_PROVIDERS: ChatProvider[] = [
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
      { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', description: 'Prototype: the daily limit was already reached' },
      { id: 'gpt-6-luna', name: 'GPT-6 Luna', description: 'Prototype: the daily limit was already reached' },
    ],
  },
  {
    id: 'google',
    name: 'Gemini',
    kind: 'cloud',
    models: [
      { id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen', description: 'Prototype: the service is down' },
      { id: 'gemini-4-neon', name: 'Gemini 4 Neon', description: 'Prototype: the service is down' },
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

export const DEFAULT_SELECTION: ChatSelection = { providerId: 'anthropic', modelId: 'claude-sonnet-5-5' };

export const CHAT_DOCS_AND_FILES: ChatContextItem[] = [
  { kind: 'doc', id: 'd-search', label: 'Hybrid search', hint: 'Brain › Architecture' },
  { kind: 'doc', id: 'd-obsidian', label: 'Obsidian import', hint: 'Brain › Inbox' },
  { kind: 'doc', id: 'd-quota', label: 'Agent session quota', hint: 'Backend › Contracts' },
  { kind: 'file', id: 'f-contract', label: 'mcp-contract.pdf', hint: '248 KB' },
  { kind: 'file', id: 'f-budget', label: 'carpentry-budget.xlsx', hint: '36 KB' },
];

export const DOC_CITATION: ChatCitation = {
  n: 1,
  kind: 'doc',
  ref: 'doc-search',
  title: 'Hybrid search: decisions',
  revision: 7,
  excerpt:
    'Layers 3 and 4 run together as hybrid search, fused by Reciprocal Rank Fusion. The reranker only goes in if the golden set shows a gain.',
  where: 'Brain › Architecture',
};

const HOUR = 3_600_000;

function at(now: Date, hoursAgo: number): string {
  return new Date(now.getTime() - hoursAgo * HOUR).toISOString();
}

const UNASSIGNED: ChatTaskItem[] = [
  { ref: 'TASK-105', title: 'Test of parallel calls on the last unit', statusName: 'To do', statusGroup: 'not-started', priority: 'high' },
  { ref: 'TASK-111', title: 'Document the expected revision in the contract', statusName: 'To do', statusGroup: 'not-started', priority: 'none' },
  { ref: 'TASK-112', title: 'Stable source of tasks imported from Obsidian', statusName: 'To do', statusGroup: 'not-started', priority: 'normal' },
];

function assistant(id: string, hoursAgo: number, now: Date, extra: Partial<ChatMessageData> & { markdown: string }): ChatMessageData {
  return { id, role: 'assistant', status: 'done', model: 'Claude Sonnet 5.5', createdAt: at(now, hoursAgo), ...extra };
}

export function seedConversations(now: Date): StoredConversation[] {
  return [
    {
      id: 'c-semresp',
      title: 'Tasks with no assignee',
      updatedAt: at(now, 2),
      messages: [
        { id: 'c-semresp-1', role: 'user', markdown: 'Which Backend tasks are without an assignee?', createdAt: at(now, 2.05) },
        assistant('c-semresp-2', 2, now, {
          toolCalls: [
            { id: 'tc-a', kind: 'search', label: 'Searched tasks for "no assignee"', resultCount: 3, status: 'done' },
            { id: 'tc-b', kind: 'read', label: 'Read the list Backend', status: 'done' },
          ],
          markdown: "In Backend, **3 open tasks** have no assignee. **TASK-105** is the one with the closest date: it's due today and hasn't been assigned yet.",
          tasks: UNASSIGNED,
          followUps: ['Assign all three to Claude Code', 'Split each one into subtasks'],
        }),
      ],
    },
    {
      id: 'c-search',
      title: 'How hybrid search will work',
      updatedAt: at(now, 3),
      messages: [
        { id: 'c-search-1', role: 'user', markdown: 'How hybrid search will work? Cite the sources.', createdAt: at(now, 3.05) },
        assistant('c-search-2', 3, now, {
          toolCalls: [{ id: 'tc-c', kind: 'search', label: 'Searched docs for "hybrid search"', resultCount: 1, status: 'done' }],
          markdown:
            "The search runs **two layers at the same time** and fuses the results [1]: the lexical one, which never depends on embeddings, and the vector one, which compares the question's embedding with the passages.\n\n```sql\nselect item_id, 1 - (embedding <=> $1) as score\nfrom chunks\nwhere workspace_id = $2\norder by embedding <=> $1\nlimit 8;\n```",
          citations: [DOC_CITATION],
          followUps: ['Compare with lexical search only'],
        }),
      ],
    },
    {
      id: 'c-week',
      title: 'Week plan',
      updatedAt: at(now, 20),
      messages: [
        { id: 'c-week-1', role: 'user', markdown: "Put together the week's plan from what is due.", createdAt: at(now, 20.1) },
        assistant('c-week-2', 20, now, {
          markdown: 'Three deliveries are due by Friday: **TASK-123**, **TASK-125** and **TASK-103**. I suggest starting with TASK-123, which blocks the others.',
        }),
      ],
    },
    {
      id: 'c-golden',
      title: 'Golden set questions',
      updatedAt: at(now, 24 * 5),
      messages: [
        { id: 'c-golden-1', role: 'user', markdown: 'Suggest questions for the golden set about refs and revisions.', createdAt: at(now, 24 * 5 + 0.1) },
        assistant('c-golden-2', 24 * 5, now, { markdown: 'I suggested **12 questions** about refs and revisions. The first three test the exact citation of the passage.' }),
      ],
    },
    {
      id: 'c-organize',
      title: 'Organize the ideas',
      updatedAt: at(now, 24 * 10),
      messages: [
        { id: 'c-organize-1', role: 'user', markdown: 'Create the folder Distributed systems in Studies and move the list Loose ideas to the folder Research.', createdAt: at(now, 24 * 10 + 0.1) },
        assistant('c-organize-2', 24 * 10, now, {
          toolCalls: [
            { id: 'tc-o1', kind: 'read', label: 'Checked spaces, folders and lists', resultCount: 12, status: 'done' },
            { id: 'tc-o2', kind: 'write', label: 'Created the folder “Distributed systems”', status: 'done' },
            { id: 'tc-o3', kind: 'write', label: 'Moved a list', status: 'done' },
          ],
          markdown:
            "I created the folder **Distributed systems** in Studies and moved the list **Loose ideas** to the folder Research. Both can be reverted with **Undo** on each card. I also removed the repeated paragraph from **Architecture meeting**; the fix in **Hybrid search: decisions** didn't go in, because the passage had changed.",
          docEdits: [
            { editId: 'de-meeting', docId: 'doc-meeting', ref: 'doc-meeting', title: 'Architecture meeting', docState: 'active', edit: { status: 'applied' }, undo: null },
            {
              editId: 'de-search',
              docId: 'doc-search',
              ref: 'doc-search',
              title: 'Hybrid search: decisions',
              docState: 'active',
              edit: { status: 'failed', code: 'text_not_found' },
              undo: null,
            },
          ],
          structureActions: [
            {
              actionId: 'sa-distributed',
              action: 'create_folder',
              nodeKind: 'folder',
              nodeId: 'f-distributed',
              ref: null,
              name: 'Distributed systems',
              from: null,
              to: ['Personal', 'Studies'],
              reordered: false,
              state: 'applied',
              nodeState: 'active',
            },
            {
              actionId: 'sa-ideas',
              action: 'move_list',
              nodeKind: 'list',
              nodeId: 'ideas',
              ref: null,
              name: 'Loose ideas',
              from: ['Physalis'],
              to: ['Physalis', 'Research'],
              reordered: false,
              state: 'applied',
              nodeState: 'active',
            },
          ],
        }),
      ],
    },
    {
      id: 'c-obsidian',
      title: 'Obsidian import',
      updatedAt: at(now, 24 * 20),
      messages: [
        { id: 'c-obsidian-1', role: 'user', markdown: 'How will Obsidian be imported?', createdAt: at(now, 24 * 20 + 0.1) },
        assistant('c-obsidian-2', 24 * 20, now, { markdown: 'The frontmatter becomes fields and the `#tags` become tags; the original path is kept as the source.' }),
      ],
    },
  ];
}
