import type { Actor, DocVersionDetail, DocVersionEntry } from '#lib/domain';

import { claudeCode, you } from './tasks';

const ana: Actor = { id: 'a-ana', name: 'Ana Ribeiro', kind: 'human' };
const brain: Actor = { id: 'a-brain', name: 'Brain', kind: 'agent' };

export const docVersionAgent: DocVersionEntry = {
    id: 'v-6',
    seq: 6,
    source: 'mcp',
    label: 'Agent Claude Code via MCP · connection Notes on search',
    authors: [claudeCode],
    createdAt: '2026-10-27T11:05:00-03:00',
    updatedAt: '2026-10-27T11:05:00-03:00',
    changes: { added: 0, removed: 1, changed: 0 },
    current: false,
    conversationId: null,
  };

export const docVersionsSample: DocVersionEntry[] = [
  {
    id: 'v-7',
    seq: 7,
    source: 'editor',
    label: 'You',
    authors: [you],
    createdAt: '2026-10-27T14:12:00-03:00',
    updatedAt: '2026-10-27T14:20:00-03:00',
    changes: { added: 1, removed: 0, changed: 1 },
    current: true,
    conversationId: null,
  },
  docVersionAgent,
  {
    id: 'v-5',
    seq: 5,
    source: 'brain',
    label: 'Brain',
    authors: [brain],
    createdAt: '2026-10-27T09:40:00-03:00',
    updatedAt: '2026-10-27T09:40:00-03:00',
    changes: { added: 0, removed: 0, changed: 2 },
    current: false,
    conversationId: 'conversation-1',
  },
  {
    id: 'v-4',
    seq: 4,
    source: 'restore',
    label: 'Restored the version from Oct 25, 2026 at 4:02 PM',
    authors: [you],
    createdAt: '2026-10-26T18:30:00-03:00',
    updatedAt: '2026-10-26T18:30:00-03:00',
    changes: { added: 2, removed: 1, changed: 0 },
    current: false,
    conversationId: null,
  },
  {
    id: 'v-3',
    seq: 3,
    source: 'editor',
    label: 'You and Ana Ribeiro',
    authors: [you, ana],
    createdAt: '2026-10-26T10:00:00-03:00',
    updatedAt: '2026-10-26T10:09:00-03:00',
    changes: { added: 3, removed: 0, changed: 0 },
    current: false,
    conversationId: null,
  },
  {
    id: 'v-2',
    seq: 2,
    source: 'undo',
    label: 'Undid the work period of Obsidian import',
    authors: [you],
    createdAt: '2026-10-25T18:45:00-03:00',
    updatedAt: '2026-10-25T18:45:00-03:00',
    changes: { added: 0, removed: 2, changed: 1 },
    current: false,
    conversationId: null,
  },
  {
    id: 'v-1',
    seq: 1,
    source: 'baseline',
    label: 'First saved version',
    authors: [you],
    createdAt: '2026-10-25T16:02:00-03:00',
    updatedAt: '2026-10-25T16:02:00-03:00',
    changes: { added: 4, removed: 0, changed: 0 },
    current: false,
    conversationId: null,
  },
];

export const docVersionDetailPrevious: DocVersionDetail = {
  version: docVersionAgent,
  contentMd: '# Hybrid search\n\nThe search joins the lexical and semantic layers.\n\nThe distance cutoff stays at 0.5.',
  compare: 'previous',
  comparedWith: 'v-5',
  hunks: [{ id: 'p:1111111111111111', kind: 'removed', before: [{ id: 'b3', markdown: 'Each layer has a 2 s deadline.' }], after: [] }],
};

export const docVersionDetailCurrent: DocVersionDetail = {
  ...docVersionDetailPrevious,
  compare: 'current',
  comparedWith: 'v-7',
  hunks: [
    { id: 'c:2222222222222222', kind: 'changed', before: [{ id: 'b2', markdown: 'The search joins the lexical and semantic layers.' }], after: [{ id: 'b2', markdown: 'The search joins the lexical and semantic layers with RRF.' }] },
    { id: 'c:3333333333333333', kind: 'added', before: [], after: [{ id: 'b9', markdown: 'Next step: measure the golden set.' }] },
  ],
};
