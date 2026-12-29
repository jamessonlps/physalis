import { DEFAULT_COLUMNS } from '../lib/domain.ts';
import type {
  ArchivedDocItem,
  ArchivedItem,
  BucketMark,
  MoveDestination,
  MoveSubject,
  MutationPlan,
  ParentCandidate,
  SavedView,
  Status,
  TaskBucket,
  TaskSummary,
  TrashItem,
} from '../lib/domain.ts';
import { bucketTasks, defaultColumnsFor, fieldGroupBy } from '../lib/organize.ts';
import {
  NOW,
  TODAY,
  claudeCode,
  codex,
  defaultView,
  people,
  sampleFields,
  sampleGroupsRich,
  sampleTags,
  sampleTask,
  statusDone,
  statusDoing,
  statusReview,
  statusTodo,
  you,
} from './tasks.ts';

export { NOW, TODAY };

export const organizeTasks: TaskSummary[] = sampleGroupsRich
  .flatMap((group) => group.tasks)
  .map((item, index) => ({ ...item, assignee: index % 3 === 0 ? you : index % 3 === 1 ? codex : null }));

export const organizeFields = sampleFields.slice(0, 3);

const context = { tags: sampleTags, fields: organizeFields, people, firstTagOnly: false };

export const bucketsByType: TaskBucket[] = bucketTasks(organizeTasks, 'type', context);
export const bucketsByAssignee: TaskBucket[] = bucketTasks(organizeTasks, 'assignee', context);
export const bucketsByTag: TaskBucket[] = bucketTasks(organizeTasks, 'tag', context);
export const bucketsByTagFirst: TaskBucket[] = bucketTasks(organizeTasks, 'tag', { ...context, firstTagOnly: true });
export const bucketsByArea: TaskBucket[] = bucketTasks(organizeTasks, fieldGroupBy('field-area'), context);
export const bucketsByPriority: TaskBucket[] = bucketTasks(organizeTasks, 'priority', context);

export const columnsWithFields = defaultColumnsFor(organizeFields);

export const originListView: SavedView = { id: 'list', name: 'List', kind: 'list', builtIn: true, options: defaultView };

export const originBoardView: SavedView = { id: 'board', name: 'Board', kind: 'board', builtIn: true, options: defaultView };

export const savedListView: SavedView = {
  id: 'view-overdue',
  name: 'High priority by area',
  kind: 'list',
  builtIn: false,
  options: {
    ...defaultView,
    groupBy: fieldGroupBy('field-area'),
    priorities: ['urgent', 'high'],
    columns: ['priority', 'due', 'assignee', 'field:field-area', 'field:field-effort'],
  },
};

export const savedBoardView: SavedView = {
  id: 'view-by-type',
  name: 'Board by type',
  kind: 'board',
  builtIn: false,
  options: { ...defaultView, groupBy: 'type', cardFieldIds: ['field-area'] },
};

export const sampleViews: SavedView[] = [originBoardView, originListView, savedListView, savedBoardView];

export { DEFAULT_COLUMNS };

const statusBacklog: Status = { id: 's-backlog', name: 'Backlog', group: 'not-started' };
const statusWorking: Status = { id: 's-doing', name: 'Doing', group: 'active' };
const statusValidating: Status = { id: 's-validating', name: 'Validating', group: 'active' };
const statusFinished: Status = { id: 's-done', name: 'Done', group: 'closed' };
const statusOnlyOpen: Status = { id: 's-open', name: 'Open one', group: 'not-started' };
const statusOnlyDoing: Status = { id: 's-underway', name: 'Underway', group: 'active' };

const listStatuses = [statusTodo, statusDoing, statusReview, statusDone];

export const moveDestinations: MoveDestination[] = [
  { listId: 'l-backend', statuses: listStatuses },
  { listId: 'l-interface', statuses: listStatuses },
  { listId: 'l-brain', statuses: [statusBacklog, statusWorking, statusValidating, statusFinished] },
  { listId: 'l-ideas', statuses: [statusOnlyOpen, statusOnlyDoing] },
  { listId: 'l-renovation', statuses: [statusBacklog, statusWorking, statusFinished] },
  { listId: 'l-routine', statuses: listStatuses },
];

export const moveSubjects: MoveSubject[] = [
  {
    ref: sampleTask.ref,
    title: sampleTask.title,
    status: statusDoing,
    subtasks: [
      { ref: 'TASK-119', title: 'Conflict test with two tabs', status: statusDone },
      { ref: 'TASK-120', title: 'Conflict message to the agent', status: statusDoing },
      { ref: 'TASK-122', title: 'Document the review rule', status: statusTodo },
    ],
  },
];

export const moveSubjectsBatch: MoveSubject[] = [
  ...moveSubjects,
  { ref: 'TASK-104', title: 'Transactional quota of the creation session', status: statusTodo, subtasks: [] },
];

export const moveSubjectsSimple: MoveSubject[] = [
  { ref: 'TASK-104', title: 'Transactional quota of the creation session', status: statusTodo, subtasks: [] },
];

export const parentCandidates: ParentCandidate[] = [
  { ref: 'TASK-104', title: 'Transactional quota of the creation session', status: statusTodo, blockedReason: null },
  { ref: 'TASK-106', title: 'Lexical search without accents (unaccent)', status: statusDoing, blockedReason: null },
  { ref: 'TASK-107', title: 'Daily backup with tested restore', status: statusTodo, blockedReason: null },
  { ref: 'TASK-112', title: 'Stable source of tasks imported from Obsidian', status: statusTodo, blockedReason: null },
  { ref: 'TASK-119', title: 'Conflict test with two tabs', status: statusDone, blockedReason: 'Already a subtask of TASK-118.' },
  { ref: 'TASK-101', title: 'Initial schema: workspaces, spaces, folders and lists', status: statusDone, blockedReason: null },
];

const backend = 'Physalis › v0.0 › Backend';
const interfaceList = 'Physalis › v0.0 › Interface';

function archivedTask(partial: Partial<TaskSummary> & Pick<TaskSummary, 'id' | 'ref' | 'title'>): TaskSummary {
  return { ...sampleTask, status: statusDone, subtasks: { total: 0, closed: 0 }, ...partial };
}

export const archivedItems: ArchivedItem[] = [
  {
    located: {
      task: archivedTask({ id: 't-090', ref: 'TASK-090', title: 'Chat prototype with citations' }),
      location: interfaceList,
      statuses: listStatuses,
    },
    archivedAt: '2026-10-27T09:40:00-03:00',
    archivedBy: you,
    subtaskCount: 2,
  },
  {
    located: {
      task: archivedTask({ id: 't-088', ref: 'TASK-088', title: 'Import old Obsidian notes (2024 vault)', status: statusTodo }),
      location: backend,
      statuses: listStatuses,
    },
    archivedAt: '2026-10-26T18:12:00-03:00',
    archivedBy: claudeCode,
    subtaskCount: 0,
  },
  {
    located: {
      task: archivedTask({ id: 't-081', ref: 'TASK-081', title: 'Spike: local reranker', status: statusDone }),
      location: 'Physalis › Research › Brain and search',
      statuses: listStatuses,
    },
    archivedAt: '2026-10-20T11:05:00-03:00',
    archivedBy: you,
    subtaskCount: 1,
  },
  {
    located: {
      task: archivedTask({ id: 't-077', ref: 'TASK-077', title: 'Choose a transactional email provider', status: statusDoing }),
      location: 'Physalis › Loose ideas',
      statuses: listStatuses,
    },
    archivedAt: '2026-10-14T16:30:00-03:00',
    archivedBy: you,
    subtaskCount: 0,
  },
];

function trashedTask(partial: Partial<TaskSummary> & Pick<TaskSummary, 'id' | 'ref' | 'title'>): TaskSummary {
  return { ...sampleTask, subtasks: { total: 0, closed: 0 }, ...partial };
}

export const trashItems: TrashItem[] = [
  {
    kind: 'task',
    located: {
      task: trashedTask({ id: 't-131', ref: 'TASK-131', title: 'Review the onboarding copy', status: statusDoing, subtasks: { total: 3, closed: 1 } }),
      location: interfaceList,
      statuses: listStatuses,
    },
    deletedAt: '2026-10-27T10:20:00-03:00',
    deletedBy: you,
    daysLeft: 30,
    subtaskCount: 3,
  },
  {
    kind: 'task',
    located: {
      task: trashedTask({ id: 't-124', ref: 'TASK-124', title: 'Conflict message to the agent', status: statusTodo }),
      location: interfaceList,
      statuses: listStatuses,
    },
    deletedAt: '2026-10-20T15:02:00-03:00',
    deletedBy: claudeCode,
    daysLeft: 23,
    subtaskCount: 0,
  },
  {
    kind: 'task',
    located: {
      task: trashedTask({ id: 't-099', ref: 'TASK-099', title: 'Compare two local embedding providers', status: statusReview, subtasks: { total: 1, closed: 0 } }),
      location: 'Physalis › Research › Brain and search',
      statuses: listStatuses,
    },
    deletedAt: '2026-10-12T09:30:00-03:00',
    deletedBy: you,
    daysLeft: 15,
    subtaskCount: 1,
  },
  {
    kind: 'task',
    located: {
      task: trashedTask({ id: 't-087', ref: 'TASK-087', title: 'Choose the name of the backups folder', status: statusTodo }),
      location: backend,
      statuses: listStatuses,
    },
    deletedAt: '2026-09-29T17:45:00-03:00',
    deletedBy: you,
    daysLeft: 2,
    subtaskCount: 0,
  },
  {
    kind: 'task',
    located: {
      task: trashedTask({ id: 't-072', ref: 'TASK-072', title: 'Load test with a thousand tasks', status: statusDoing }),
      location: backend,
      statuses: listStatuses,
    },
    deletedAt: '2026-09-28T11:10:00-03:00',
    deletedBy: you,
    daysLeft: 1,
    subtaskCount: 0,
  },
  {
    kind: 'task',
    located: {
      task: trashedTask({ id: 't-066', ref: 'TASK-066', title: 'Idea: automatic dark mode by time of day', status: statusTodo }),
      location: 'Physalis › Loose ideas',
      statuses: listStatuses,
    },
    deletedAt: '2026-09-27T08:00:00-03:00',
    deletedBy: you,
    daysLeft: 0,
    subtaskCount: 0,
  },
];

export const trashItemsWithDocs: TrashItem[] = [
  {
    kind: 'doc',
    id: 'DOC-31',
    title: 'Meeting notes: planning',
    location: 'Physalis › v0.0',
    deletedAt: '2026-10-27T11:05:00-03:00',
    deletedBy: you,
    daysLeft: 30,
    archived: false,
  },
  ...trashItems.slice(0, 2),
  {
    kind: 'doc',
    id: 'DOC-18',
    title: 'Draft backup policy',
    location: 'Physalis › v0.0 › Backend',
    deletedAt: '2026-10-15T14:00:00-03:00',
    deletedBy: claudeCode,
    daysLeft: 18,
    archived: true,
  },
  ...trashItems.slice(2, 4),
  {
    kind: 'doc',
    id: 'DOC-9',
    title: 'Old ideas to improve search',
    location: 'Physalis',
    deletedAt: '2026-09-28T09:00:00-03:00',
    deletedBy: you,
    daysLeft: 1,
    archived: false,
  },
];

export const archivedDocItems: ArchivedDocItem[] = [
  {
    id: 'DOC-21',
    title: 'Plan to migrate to Postgres 18',
    location: [
      { id: 'sp-js', name: 'Physalis', kind: 'space' },
      { id: 'f-v00', name: 'v0.0', kind: 'folder' },
      { id: 'l-backend', name: 'Backend', kind: 'list' },
    ],
    archivedAt: '2026-10-27T10:15:00-03:00',
    archivedBy: you,
  },
  {
    id: 'DOC-17',
    title: 'Meeting notes: architecture',
    location: [
      { id: 'sp-js', name: 'Physalis', kind: 'space' },
      { id: 'f-research', name: 'Research', kind: 'folder' },
    ],
    archivedAt: '2026-10-26T18:30:00-03:00',
    archivedBy: claudeCode,
  },
  {
    id: 'DOC-12',
    title: 'Draft of the MCP server guide',
    location: [{ id: 'sp-js', name: 'Physalis', kind: 'space' }],
    archivedAt: '2026-10-20T11:40:00-03:00',
    archivedBy: you,
  },
  {
    id: 'DOC-09',
    title: 'Ideas for integrations',
    location: [],
    archivedAt: '2026-10-14T16:45:00-03:00',
    archivedBy: codex,
  },
];

const HASH = (tail: string) => `sha256:7c1e9b04d2a65f38e0c4b9a17d3f52e8a60b${tail}`;

const movePlanOps: MutationPlan['operations'] = [
  {
    id: 'op-1',
    kind: 'move',
    ref: 'TASK-118',
    title: 'Revision conflict in update_task',
    expectedRevision: 7,
    changes: [
      { field: 'List', before: 'Physalis › v0.0 › Backend', after: 'Physalis › Research › Brain and search' },
      { field: 'Status', before: 'In progress', after: 'Doing' },
    ],
    conflict: null,
  },
  {
    id: 'op-2',
    kind: 'move',
    ref: 'TASK-119',
    title: 'Conflict test with two tabs',
    expectedRevision: 3,
    changes: [
      { field: 'List', before: 'Physalis › v0.0 › Backend', after: 'Physalis › Research › Brain and search' },
      { field: 'Status', before: 'Done', after: 'Done' },
    ],
    conflict: null,
  },
  {
    id: 'op-3',
    kind: 'move',
    ref: 'TASK-122',
    title: 'Document the review rule',
    expectedRevision: 2,
    changes: [
      { field: 'List', before: 'Physalis › v0.0 › Backend', after: 'Physalis › Research › Brain and search' },
      { field: 'Status', before: 'To do', after: 'Backlog' },
    ],
    conflict: null,
  },
];

export const pendingMovePlan: MutationPlan = {
  id: 'plan-move',
  title: 'Move the review of update_task to Brain and search',
  kind: 'move',
  session: 'Reorganize the backlog',
  agent: claudeCode,
  createdAt: '2026-10-27T14:05:00-03:00',
  expiresAt: '2026-10-27T15:05:00-03:00',
  state: 'pending',
  operations: movePlanOps,
  hash: HASH('a41e'),
  decidedBy: null,
  decidedAt: null,
  outcome: null,
};

export const pendingBulkPlan: MutationPlan = {
  id: 'plan-bulk',
  title: 'Raise the priority of tasks with a deadline this week',
  kind: 'bulk-update',
  session: 'Weekly review',
  agent: codex,
  createdAt: '2026-10-27T13:40:00-03:00',
  expiresAt: '2026-10-27T14:55:00-03:00',
  state: 'pending',
  operations: [
    {
      id: 'op-1',
      kind: 'update',
      ref: 'TASK-103',
      title: 'Durable idempotency in create_task',
      expectedRevision: 4,
      changes: [
        { field: 'Priority', before: 'High', after: 'Urgent' },
        { field: 'Tags', before: 'backend', after: 'backend, blocked' },
      ],
      conflict: null,
    },
    {
      id: 'op-2',
      kind: 'update',
      ref: 'TASK-106',
      title: 'Lexical search without accents (unaccent)',
      expectedRevision: 5,
      changes: [
        { field: 'Priority', before: 'Normal', after: 'High' },
        { field: 'Due date', before: '30/10/2026', after: '29/10/2026' },
      ],
      conflict: null,
    },
    {
      id: 'op-3',
      kind: 'update',
      ref: 'TASK-114',
      title: 'Token limit per tool response',
      expectedRevision: 1,
      changes: [{ field: 'Priority', before: 'No priority', after: 'Normal' }],
      conflict: null,
    },
  ],
  hash: HASH('0f92'),
  decidedBy: null,
  decidedAt: null,
  outcome: null,
};

export const pendingArchivePlan: MutationPlan = {
  id: 'plan-archive',
  title: 'Archive tasks completed more than 30 days ago',
  kind: 'archive',
  session: 'Backlog cleanup',
  agent: claudeCode,
  createdAt: '2026-10-27T10:12:00-03:00',
  expiresAt: '2026-10-27T18:12:00-03:00',
  state: 'pending',
  operations: [
    {
      id: 'op-1',
      kind: 'archive',
      ref: 'TASK-101',
      title: 'Initial schema: workspaces, spaces, folders and lists',
      expectedRevision: 6,
      changes: [],
      conflict: null,
    },
    {
      id: 'op-2',
      kind: 'archive',
      ref: 'TASK-102',
      title: 'Ref counter per workspace without collisions',
      expectedRevision: 3,
      changes: [],
      conflict: null,
    },
  ],
  hash: HASH('b3d7'),
  decidedBy: null,
  decidedAt: null,
  outcome: null,
};

export const appliedPlan: MutationPlan = {
  ...pendingBulkPlan,
  id: 'plan-applied',
  title: 'Mark the tasks that depend on Postgres as blocked',
  session: 'Weekly review',
  createdAt: '2026-10-26T17:20:00-03:00',
  expiresAt: '2026-10-26T18:20:00-03:00',
  state: 'applied',
  decidedBy: you,
  decidedAt: '2026-10-26T17:31:00-03:00',
  outcome: '3 operations applied to 3 tasks.',
  hash: HASH('c850'),
};

export const rejectedPlan: MutationPlan = {
  ...pendingArchivePlan,
  id: 'plan-refused',
  title: 'Archive all the tasks in Loose ideas',
  createdAt: '2026-10-25T09:00:00-03:00',
  expiresAt: '2026-10-25T10:00:00-03:00',
  state: 'rejected',
  decidedBy: you,
  decidedAt: '2026-10-25T09:07:00-03:00',
  outcome: null,
  hash: HASH('d1a2'),
};

export const expiredPlan: MutationPlan = {
  ...pendingMovePlan,
  id: 'plan-expired',
  title: 'Move the research tasks to Brain and search',
  createdAt: '2026-10-27T11:00:00-03:00',
  expiresAt: '2026-10-27T12:00:00-03:00',
  hash: HASH('e5f6'),
};

export const conflictPlan: MutationPlan = {
  ...pendingBulkPlan,
  id: 'plan-conflict',
  title: 'Raise the priority of tasks with a deadline this week',
  state: 'conflict',
  decidedBy: you,
  decidedAt: '2026-10-27T14:20:00-03:00',
  outcome: 'TASK-106 changed after the plan was proposed. None of the 3 operations was applied. Ask the agent for a new plan, with the current revisions.',
  operations: (pendingBulkPlan.operations).map((operation) =>
    operation.ref === 'TASK-106'
      ? {
          ...operation,
          conflict: {
            actor: you,
            at: '2026-10-27T14:12:00-03:00',
            detail: 'the due date moved from Oct 30, 2026 to Nov 2, 2026 (review 6, the plan expected 5).',
          },
        }
      : operation,
  ),
  hash: HASH('f7a8'),
};

export const failedPlan: MutationPlan = {
  ...pendingMovePlan,
  id: 'plan-failed',
  state: 'failed',
  decidedBy: you,
  decidedAt: '2026-10-27T14:22:00-03:00',
  outcome: "The list Brain and search didn't respond when moving TASK-119. Nothing was changed: the 3 tasks are still in Backend. Try again; if it keeps happening, ask for a new plan.",
  hash: HASH('a9b0'),
};

export const samplePlans: MutationPlan[] = [
  pendingMovePlan,
  pendingBulkPlan,
  pendingArchivePlan,
  appliedPlan,
  rejectedPlan,
  expiredPlan,
  conflictPlan,
];

export const BUCKET_MARKS: { label: string; mark: BucketMark }[] = [
  { label: 'In progress', mark: { kind: 'status', group: 'active' } },
  { label: 'Urgent', mark: { kind: 'priority', priority: 'urgent' } },
  { label: 'Bug', mark: { kind: 'type', type: 'bug' } },
  { label: 'No assignee', mark: { kind: 'actor', actor: null } },
  { label: 'No tag', mark: { kind: 'category', color: null } },
  { label: 'Infra', mark: { kind: 'category', color: 'blue' } },
];
