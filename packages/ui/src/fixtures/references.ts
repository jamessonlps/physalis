import { statusDoing as doing, statusDone as done, statusTodo as todo } from './tasks';
import type { ItemLinkTarget, ItemReferenceRow, MentionOption } from '#lib/domain';

const LOCATION_DOCS = 'Physalis › Research';
const LOCATION_TASKS = 'Physalis › Backend';

export const referenceRowsAllOrigins: ItemReferenceRow[] = [
  { kind: 'doc', ref: 'DOC-2', title: 'Hybrid search: decisions', location: LOCATION_DOCS, origins: ['linked', 'mentions', 'mentioned_by'], linkId: 'link-doc-2' },
  { kind: 'doc', ref: 'DOC-3', title: 'Architecture meeting', location: LOCATION_DOCS, origins: ['linked'], linkId: 'link-doc-3' },
  { kind: 'doc', ref: 'DOC-4', title: 'MCP server guide', location: 'Physalis › v0.0', origins: ['mentions'], linkId: null },
  { kind: 'doc', ref: 'DOC-8', title: 'Notes on CRDT with a really long title to prove the line neither wraps nor pushes the badges', location: 'Personal › Studies', origins: ['mentioned_by'], linkId: null },
];

export const referenceRowsMentionsOnly: ItemReferenceRow[] = [
  { kind: 'doc', ref: 'DOC-4', title: 'MCP server guide', location: 'Physalis › v0.0', origins: ['mentions'], linkId: null },
  { kind: 'doc', ref: 'DOC-8', title: 'Notes on CRDT', location: 'Personal › Studies', origins: ['mentioned_by'], linkId: null },
];

export const referenceRowsManyDocs: ItemReferenceRow[] = Array.from({ length: 6 }, (_, index) => ({
  kind: 'doc' as const,
  ref: `DOC-${String(10 + index)}`,
  title: ['Product vision', 'Backup and restore', 'Renovation plan', 'Notes on CRDT', 'Reading the Raft paper', 'Weekly notes'][index] ?? 'Doc',
  location: LOCATION_DOCS,
  origins: ['linked' as const],
  linkId: `link-doc-${String(10 + index)}`,
}));

export const referenceRowsOfDoc: ItemReferenceRow[] = [
  { kind: 'task', ref: 'TASK-135', title: 'Citations by ref, revision and passage', location: LOCATION_TASKS, status: todo, origins: ['linked', 'mentions', 'mentioned_by'], linkId: 'link-task-135' },
  { kind: 'task', ref: 'TASK-129', title: 'Golden set of real questions', location: LOCATION_TASKS, status: doing, origins: ['linked'], linkId: 'link-task-129' },
  { kind: 'task', ref: 'TASK-104', title: 'Transactional quota of the creation session', location: LOCATION_TASKS, status: done, origins: ['mentioned_by'], linkId: null },
  { kind: 'doc', ref: 'DOC-3', title: 'Architecture meeting', location: LOCATION_DOCS, origins: ['mentioned_by'], linkId: null },
  { kind: 'task', ref: 'TASK-130', title: 'Measure p95 with 10k items', location: LOCATION_TASKS, status: todo, origins: ['mentions'], linkId: null },
];

export const docTitles: Record<string, string> = {
  'DOC-2': 'Hybrid search: decisions',
  'DOC-3': 'Architecture meeting',
  'DOC-4': 'MCP server guide',
};

export const mentionOptions: MentionOption[] = [
  { kind: 'doc', ref: 'DOC-2', title: 'Hybrid search: decisions', location: LOCATION_DOCS },
  { kind: 'doc', ref: 'DOC-3', title: 'Architecture meeting', location: LOCATION_DOCS },
  { kind: 'task', ref: 'TASK-135', title: 'Citations by ref, revision and passage', location: LOCATION_TASKS },
  { kind: 'task', ref: 'TASK-129', title: 'Golden set of real questions', location: LOCATION_TASKS },
];

export const docLinkTargets: ItemLinkTarget[] = [
  { kind: 'doc', ref: 'DOC-2', title: 'Hybrid search: decisions', location: LOCATION_DOCS },
  { kind: 'doc', ref: 'DOC-3', title: 'Architecture meeting', location: LOCATION_DOCS },
  { kind: 'doc', ref: 'DOC-4', title: 'MCP server guide', location: 'Physalis › v0.0' },
  { kind: 'doc', ref: 'DOC-5', title: 'Backup and restore', location: 'Physalis › Backend' },
];

export const taskLinkTargets: ItemLinkTarget[] = [
  { kind: 'task', ref: 'TASK-135', title: 'Citations by ref, revision and passage', location: LOCATION_TASKS, status: todo },
  { kind: 'task', ref: 'TASK-129', title: 'Golden set of real questions', location: LOCATION_TASKS, status: doing },
  { kind: 'task', ref: 'TASK-104', title: 'Transactional quota of the creation session', location: LOCATION_TASKS, status: done },
];
