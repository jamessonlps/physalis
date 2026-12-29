import { DEFAULT_COLUMNS } from '../lib/domain.ts';
import type {
  ActivityEntry,
  Actor,
  AgentSession,
  AgentSessionChange,
  Comment,
  CustomFieldDef,
  CustomFieldUsage,
  FavoriteItem,
  ListOption,
  NotificationItem,
  Reminder,
  Tag,
  TagUsage,
  TaskChecklist,
  AuthorizeAppRequest,
  Connection,
  PriorityGroup,
  HighlightedPart,
  ListSummary,
  ListViewOptions,
  LocatedTask,
  PathSegment,
  CommandPaletteDoc,
  DocSearchResult,
  SearchItem,
  SearchResult,
  SpaceNode,
  Status,
  TaskDetail,
  TaskGroup,
  TaskSummary,
  UndoImportItem,
  WorkBlock,
  WorkListGroup,
  WorkSpaceGroup,
} from '../lib/domain.ts';

export const TODAY = '2026-10-27';
export const NOW = '2026-10-27T14:30:00-03:00';

export const you: Actor = { id: 'a-you', name: 'John Doe', kind: 'human', isCurrentUser: true };
export const claudeCode: Actor = { id: 'a-claude', name: 'Claude Code', kind: 'agent' };
export const codex: Actor = { id: 'a-codex', name: 'Codex', kind: 'agent' };

export const statusTodo: Status = { id: 's-todo', name: 'To do', group: 'not-started' };
export const statusDoing: Status = { id: 's-doing', name: 'In progress', group: 'active' };
export const statusReview: Status = { id: 's-review', name: 'In review', group: 'active' };
export const statusDone: Status = { id: 's-done', name: 'Done', group: 'closed' };

export const statuses: Status[] = [statusTodo, statusDoing, statusReview, statusDone];

const todo = statusTodo;
const doing = statusDoing;
const review = statusReview;
const done = statusDone;

function task(partial: Partial<TaskSummary> & Pick<TaskSummary, 'id' | 'ref' | 'title'>): TaskSummary {
  return {
    status: todo,
    priority: 'normal',
    type: 'task',
    startDate: null,
    dueDate: null,
    estimateMinutes: null,
    subtasks: { total: 0, closed: 0 },
    tags: [],
    checklist: { total: 0, closed: 0 },
    fields: {},
    assignee: null,
    blockedBy: 0,
    blocking: 0,
    updatedBy: you,
    updatedAt: '2026-10-27T11:05:00-03:00',
    revision: 1,
    ...partial,
  };
}

export const sampleTask = task({
  id: 't-118',
  ref: 'TASK-118',
  title: 'Revision conflict in update_task',
  status: doing,
  priority: 'high',
  type: 'task',
  startDate: '2026-10-24',
  dueDate: TODAY,
  estimateMinutes: 180,
  subtasks: { total: 3, closed: 1 },
  updatedBy: claudeCode,
  updatedAt: '2026-10-27T13:52:00-03:00',
  revision: 7,
});

export const sampleTasks: TaskSummary[] = [
  sampleTask,
  task({
    id: 't-104',
    ref: 'TASK-104',
    title: 'Transactional quota of the creation session',
    status: todo,
    priority: 'urgent',
    type: 'bug',
    dueDate: '2026-10-24',
    estimateMinutes: 240,
  }),
  task({
    id: 't-121',
    ref: 'TASK-121',
    title: 'Lexical search without accents (unaccent)',
    status: review,
    priority: 'normal',
    type: 'improvement',
    dueDate: '2026-10-29',
    estimateMinutes: 90,
    updatedBy: codex,
  }),
  task({
    id: 't-097',
    ref: 'TASK-097',
    title: 'Read the Obsidian vault and import the project notes',
    status: done,
    priority: 'none',
    type: 'research',
    dueDate: '2026-10-20',
    estimateMinutes: 60,
  }),
];

export const subtaskItems: TaskSummary[] = [
  task({ id: 't-119', ref: 'TASK-119', title: 'Diverging revision test', status: done, priority: 'high' }),
  task({ id: 't-120', ref: 'TASK-120', title: 'Conflict message in MCP', status: doing, dueDate: '2026-10-28' }),
  task({ id: 't-131', ref: 'TASK-131', title: 'Document the expected revision in the contract', priority: 'none' }),
];

export const sampleActivity: ActivityEntry[] = [
  {
    id: 'act-5',
    actor: claudeCode,
    at: '2026-10-27T13:52:00-03:00',
    action: 'changed the status',
    from: 'To do',
    to: 'In progress',
    session: 'Obsidian import',
  },
  {
    id: 'act-4',
    actor: you,
    at: '2026-10-27T11:05:00-03:00',
    action: 'changed the priority',
    from: 'Normal',
    to: 'High',
    session: null,
  },
  {
    id: 'act-3',
    actor: claudeCode,
    at: '2026-10-26T18:40:00-03:00',
    action: 'added the subtask',
    from: null,
    to: 'TASK-120',
    session: 'Obsidian import',
  },
  {
    id: 'act-1',
    actor: you,
    at: '2026-10-24T09:12:00-03:00',
    action: 'created the task',
    from: null,
    to: null,
    session: null,
  },
];

export const sampleDetail: TaskDetail = {
  ...sampleTask,
  descriptionMd: [
    'Every relational update sends the **expected revision**. If the revision changed, the write returns a conflict and never overwrites.',
    '',
    '## Criteria',
    '',
    '- [x] A diverging Review returns `409` with the current revision',
    '- [ ] A repeat with the same key returns the original result',
    '- [ ] Message the agent can read',
    '',
    '> See the "Order of a write" section in the architecture.',
  ].join('\n'),
  createdBy: you,
  createdAt: '2026-10-24T09:12:00-03:00',
  parent: null,
  subtaskItems,
  activity: sampleActivity,
  favorite: false,
  checklists: [],
  comments: [],
  reminders: [],
  recurrence: null,
  dependencies: [],
  attachments: [],
};

export const samplePath: PathSegment[] = [
  { id: 'sp-js', name: 'Physalis', kind: 'space' },
  { id: 'f-v00', name: 'v0.0', kind: 'folder' },
  { id: 'l-backend', name: 'Backend', kind: 'list' },
];

export const sampleSpaces: SpaceNode[] = [
  {
    id: 'sp-js',
    name: 'Physalis',
    folders: [
      {
        id: 'f-v00',
        name: 'v0.0',
        lists: [
          { id: 'l-backend', name: 'Backend', openCount: 8 },
          { id: 'l-interface', name: 'Interface', openCount: 9 },
        ],
      },
      { id: 'f-research', name: 'Research', lists: [{ id: 'l-brain', name: 'Brain and search', openCount: 4 }] },
    ],
    lists: [{ id: 'l-ideas', name: 'Loose ideas', openCount: 2 }],
  },
  {
    id: 'sp-personal',
    name: 'Personal',
    folders: [
      {
        id: 'f-home',
        name: 'Home',
        lists: [
          { id: 'l-renovation', name: 'Office renovation', openCount: 5 },
          { id: 'l-routine', name: 'Routine', openCount: 3 },
        ],
      },
    ],
    lists: [],
  },
];

export const sampleSpacesWithSubfolders: SpaceNode[] = [
  {
    id: 'sp-work',
    name: 'Work',
    folders: [
      {
        id: 'f-clients',
        name: 'Clients',
        folders: [
          {
            id: 'f-active',
            name: 'Active',
            folders: [
              {
                id: 'f-acme',
                name: 'Acme',
                folders: [
                  {
                    id: 'f-contracts',
                    name: 'Contracts',
                    lists: [{ id: 'l-renewals', name: 'Renewals', openCount: 3 }],
                    docs: [{ id: 'doc-model', title: 'Contract template' }],
                  },
                ],
                lists: [{ id: 'l-acme-deliveries', name: 'Deliveries', openCount: 6 }],
              },
            ],
            lists: [],
          },
        ],
        lists: [{ id: 'l-prospecting', name: 'Prospecting', openCount: 2 }],
      },
    ],
    lists: [{ id: 'l-cash', name: 'Inbox', openCount: 4 }],
  },
  {
    id: 'sp-file',
    name: 'File',
    folders: [
      {
        id: 'f-2025',
        name: '2025',
        folders: [{ id: 'f-2025-s2', name: 'Second half', folders: [{ id: 'f-2025-dec', name: 'December', lists: [{ id: 'l-closing', name: 'Closing', openCount: 1 }] }], lists: [] }],
        lists: [],
      },
    ],
    lists: [],
  },
];

export const sampleSession: AgentSession = {
  id: 'session-1',
  connectionId: 'tok-1',
  name: 'Claude Code on the laptop',
  agent: claudeCode,
  authorizedBy: you,
  state: 'open',
  startedAt: '2026-10-27T14:12:00-03:00',
  lastWriteAt: '2026-10-27T14:26:00-03:00',
  endedAt: null,
  totals: [
    { operation: 'create_task', count: 3 },
    { operation: 'update_task', count: 1 },
    { operation: 'set_task_parent', count: 1 },
    { operation: 'add_comment', count: 1 },
  ],
};

export const sampleUndoItems: UndoImportItem[] = [
  { ref: 'TASK-141', title: 'Evaluate pg_trgm for short titles', effect: 'archive', detail: 'Created in this period at 2:15 PM' },
  { ref: 'TASK-142', title: 'Golden set with 30 questions', effect: 'archive', detail: 'Created in this period at 2:16 PM' },
  { ref: 'TASK-143', title: 'Measure p95 of lexical search', effect: 'archive', detail: 'Created in this period at 2:18 PM' },
  { ref: 'TASK-118', title: 'Revision conflict in update_task', effect: 'restore', detail: 'Status goes back to To do' },
  { ref: 'TASK-144', title: 'Compare chunkers by size', effect: 'preserve', detail: 'You changed the title at 2:26 PM' },
  { ref: 'TASK-145', title: 'GraphReader sketch', effect: 'conflict', detail: 'It has a subtask you created afterwards' },
];

export const sampleList: ListSummary = { id: 'l-backend', name: 'Backend', favorite: false, path: samplePath, openCount: 8 };

export const defaultView: ListViewOptions = {
  sort: 'manual',
  groupBy: 'status',
  columns: [...DEFAULT_COLUMNS],
  priorities: [],
  types: [],
  showClosed: true,
  tagIds: [],
  cardFieldIds: [],
  query: '',
  filter: null,
};

const backendTodo: TaskSummary[] = [
  sampleTasks[1] ?? sampleTask,
  task({ id: 't-107', ref: 'TASK-107', title: 'Daily backup with tested restore', priority: 'high', type: 'milestone', dueDate: '2026-11-06' }),
  task({
    id: 't-112',
    ref: 'TASK-112',
    title: 'Stable source of tasks imported from Obsidian',
    type: 'research',
    dueDate: '2026-11-02',
  }),
  task({ id: 't-114', ref: 'TASK-114', title: 'Token limit per tool response', priority: 'none' }),
];

const backendDoing: TaskSummary[] = [
  task({
    id: 't-106',
    ref: 'TASK-106',
    title: 'Lexical search without accents (unaccent)',
    status: doing,
    type: 'improvement',
    dueDate: '2026-10-30',
    estimateMinutes: 90,
  }),
  sampleTask,
  task({
    id: 't-115',
    ref: 'TASK-115',
    title: 'Postgres healthcheck in Compose',
    status: doing,
    type: 'bug',
    dueDate: '2026-10-26',
    estimateMinutes: 30,
  }),
];

const backendReview: TaskSummary[] = [
  task({
    id: 't-103',
    ref: 'TASK-103',
    title: 'Durable idempotency in create_task',
    status: review,
    priority: 'high',
    dueDate: '2026-10-28',
    estimateMinutes: 180,
    updatedBy: codex,
  }),
];

const backendDone: TaskSummary[] = [
  task({
    id: 't-101',
    ref: 'TASK-101',
    title: 'Initial schema: workspaces, spaces, folders and lists',
    status: done,
    dueDate: '2026-10-19',
    estimateMinutes: 240,
  }),
  task({
    id: 't-102',
    ref: 'TASK-102',
    title: 'Ref counter per workspace without collisions',
    status: done,
    priority: 'high',
    dueDate: '2026-10-22',
    estimateMinutes: 120,
  }),
];

export const sampleGroups: TaskGroup[] = [
  { status: statusTodo, tasks: backendTodo },
  { status: statusDoing, tasks: backendDoing },
  { status: statusReview, tasks: backendReview },
  { status: statusDone, tasks: backendDone },
];

export const emptyGroups: TaskGroup[] = statuses.map((status) => ({ status, tasks: [] }));

const backend = 'Physalis › v0.0 › Backend';
const interfaceList = 'Physalis › v0.0 › Interface';

function located(item: TaskSummary, location: string): LocatedTask {
  return { task: item, location, statuses };
}

export const overdueWork: LocatedTask[] = [
  located(
    task({
      id: 't-139',
      ref: 'TASK-139',
      title: 'Carpentry budget',
      status: doing,
      priority: 'high',
      dueDate: '2026-10-25',
    }),
    'Personal › Home › Office renovation',
  ),
  located(sampleTasks[1] ?? sampleTask, backend),
  located(
    task({
      id: 't-127',
      ref: 'TASK-127',
      title: 'Focus disappears when closing the status menu',
      priority: 'high',
      type: 'bug',
      dueDate: '2026-10-26',
      estimateMinutes: 45,
    }),
    interfaceList,
  ),
];

export const todayWork: LocatedTask[] = [
  located(sampleTask, backend),
  located(
    task({
      id: 't-123',
      ref: 'TASK-123',
      title: 'Agent session banner with End',
      status: doing,
      priority: 'urgent',
      dueDate: TODAY,
      estimateMinutes: 120,
      subtasks: { total: 2, closed: 1 },
      updatedBy: codex,
    }),
    interfaceList,
  ),
  located(
    task({ id: 't-143', ref: 'TASK-143', title: "Pay this month's bills", priority: 'urgent', dueDate: TODAY }),
    'Personal › Home › Routine',
  ),
];

export const MY_WORK_WEEK_START = '2026-10-25';
export const MY_WORK_WEEK_END = '2026-10-31';

function workList(block: string, spaceId: string, listId: string, name: string, tasks: TaskSummary[]): WorkListGroup {
  const key = `${block}/${spaceId}/${listId}`;
  return {
    key,
    name,
    statuses,
    count: tasks.length,
    statusGroups: statuses
      .map((status) => ({ key: `${key}/${status.id}`, status, tasks: tasks.filter((item) => item.status.id === status.id) }))
      .filter((group) => group.tasks.length > 0),
  };
}

function workSpace(block: string, id: string, name: string, lists: WorkListGroup[]): WorkSpaceGroup {
  return { key: `${block}/${id}`, name, count: lists.reduce((sum, list) => sum + list.count, 0), lists };
}

function workBlock(spaces: WorkSpaceGroup[], total?: number): WorkBlock {
  const count = spaces.reduce((sum, space) => sum + space.count, 0);
  return { spaces, count, total: total ?? count };
}

const workQuota = task({ id: 't-110', ref: 'TASK-110', title: 'Review the session quota limits', dueDate: '2026-10-22' });
const workLateInterface = task({
  id: 't-127',
  ref: 'TASK-127',
  title: 'Focus disappears when closing the status menu',
  priority: 'high',
  type: 'bug',
  dueDate: '2026-10-23',
  estimateMinutes: 45,
});
const workLateHome = task({
  id: 't-139',
  ref: 'TASK-139',
  title: 'Carpentry budget',
  status: doing,
  priority: 'high',
  dueDate: '2026-10-20',
});

export const myWorkOverdue: WorkBlock = workBlock([
  workSpace('overdue', 'sp-js', 'Physalis', [
    workList('overdue', 'sp-js', 'l-backend', 'v0.0 › Backend', [workQuota]),
    workList('overdue', 'sp-js', 'l-interface', 'v0.0 › Interface', [workLateInterface]),
  ]),
  workSpace('overdue', 'sp-personal', 'Personal', [workList('overdue', 'sp-personal', 'l-renovation', 'Home › Office renovation', [workLateHome])]),
]);

const workIdempotency = task({
  id: 't-113',
  ref: 'TASK-113',
  title: 'Durable idempotency in create_task',
  status: review,
  priority: 'high',
  dueDate: '2026-10-28',
  estimateMinutes: 180,
  updatedBy: codex,
});
const workContract = task({ id: 't-112', ref: 'TASK-112', title: 'Document the My work contract', dueDate: '2026-10-30' });
const workContrast = task({ id: 't-125', ref: 'TASK-125', title: 'Review the token contrast', dueDate: '2026-10-26', priority: 'high' });
const workBills = task({ id: 't-143', ref: 'TASK-143', title: "Pay this month's bills", priority: 'urgent', dueDate: TODAY });
const workBanner = task({
  id: 't-123',
  ref: 'TASK-123',
  title: 'Agent session banner with End',
  status: doing,
  priority: 'urgent',
  dueDate: TODAY,
  estimateMinutes: 120,
  subtasks: { total: 2, closed: 1 },
  updatedBy: codex,
});

export const myWorkWeek: WorkBlock = workBlock([
  workSpace('week', 'sp-js', 'Physalis', [
    workList('week', 'sp-js', 'l-backend', 'v0.0 › Backend', [sampleTask, workIdempotency, workContract]),
    workList('week', 'sp-js', 'l-interface', 'v0.0 › Interface', [workContrast, workBanner]),
  ]),
  workSpace('week', 'sp-personal', 'Personal', [workList('week', 'sp-personal', 'l-routine', 'Home › Routine', [workBills])]),
]);

export const myWorkDone: WorkBlock = workBlock([
  workSpace('done', 'sp-js', 'Physalis', [
    workList('done', 'sp-js', 'l-backend', 'v0.0 › Backend', [
      task({ id: 't-201', ref: 'TASK-201', title: 'Initial schema: workspaces, spaces, folders and lists', status: done, dueDate: '2026-10-26' }),
      task({ id: 't-202', ref: 'TASK-202', title: 'Ref counter per workspace without collisions', status: done, priority: 'high', dueDate: '2026-10-27' }),
    ]),
  ]),
  workSpace('done', 'sp-personal', 'Personal', [
    workList('done', 'sp-personal', 'l-routine', 'Home › Routine', [task({ id: 't-203', ref: 'TASK-203', title: 'Renew the home insurance', status: done, dueDate: '2026-10-29' })]),
  ]),
]);

export const myWorkCutWeek: WorkBlock = { ...myWorkWeek, count: 200, total: 312 };

export const MY_WORK_NEXT_WEEK_START = '2026-11-29';
export const MY_WORK_NEXT_WEEK_END = '2026-12-05';

export const myWorkNextWeek: WorkBlock = workBlock([
  workSpace('week', 'sp-js', 'Physalis', [
    workList('week', 'sp-js', 'l-backend', 'v0.0 › Backend', [
      task({ id: 't-301', ref: 'TASK-301', title: 'Close the v0.0 review', status: review, priority: 'high', dueDate: '2026-11-30' }),
      task({ id: 't-302', ref: 'TASK-302', title: 'Plan v0.1', dueDate: '2026-12-03' }),
    ]),
  ]),
]);

function mark(text: string, term: string): HighlightedPart[] {
  const parts: HighlightedPart[] = [];
  let rest = text;
  while (rest !== '') {
    const at = rest.toLowerCase().indexOf(term);
    if (at === -1) {
      parts.push({ text: rest, match: false });
      break;
    }
    if (at > 0) parts.push({ text: rest.slice(0, at), match: false });
    parts.push({ text: rest.slice(at, at + term.length), match: true });
    rest = rest.slice(at + term.length);
  }
  return parts;
}

export const SEARCH_QUERY = 'revis';

const resultSample: SearchResult = {
  kind: 'task',
  ...located(sampleTask, backend),
  snippet: mark(
    'Every relational update sends the expected revision. If the revision changed, the write returns a conflict and never overwrites.',
    SEARCH_QUERY,
  ),
  matched: ['lexical', 'semantic'],
};
const resultSubtask: SearchResult = {
  kind: 'task',
  ...located(subtaskItems[0] ?? sampleTask, backend),
  snippet: null,
  matched: ['lexical'],
};
const resultSubtaskOther: SearchResult = {
  kind: 'task',
  ...located(subtaskItems[2] ?? sampleTask, backend),
  snippet: null,
  matched: ['lexical'],
};
const resultImported: SearchResult = {
  kind: 'task',
  ...located(backendDoing[0] ?? sampleTask, backend),
  snippet: mark('…from the title or description change. Searching "resume" should find "résumé". Imported from the Obsidian note.', SEARCH_QUERY),
  matched: ['lexical'],
};

export const searchResults: SearchResult[] = [resultSample, resultSubtask, resultSubtaskOther, resultImported];

export const searchDocWords: DocSearchResult = {
  kind: 'doc',
  id: 'DOC-12',
  title: 'How to review a write with a revision conflict',
  location: 'Physalis › v0.0 › Backend',
  snippet: mark(
    'Before applying the change, check the expected revision. When the revision changed, show the conflict and let the person choose.',
    SEARCH_QUERY,
  ),
  matched: ['lexical'],
};
export const searchDocSemantic: DocSearchResult = {
  kind: 'doc',
  id: 'DOC-7',
  title: 'Decisions about optimistic concurrency',
  location: 'Physalis › Research › Brain and search',
  snippet: [
    { text: 'Two people editing the same task never lose what they wrote: the slower write receives the current state and decides.', match: false },
  ],
  matched: ['semantic'],
};
export const searchDocNoSnippet: DocSearchResult = {
  kind: 'doc',
  id: 'DOC-3',
  title: 'Review of the week',
  location: 'Personal',
  snippet: null,
  matched: ['lexical'],
};
export const searchDocLongLocation: DocSearchResult = {
  kind: 'doc',
  id: 'DOC-21',
  title: 'Review of the collaboration server architecture, with the sync protocol and the binary persistence',
  location:
    'Physalis › Data and integrations platform › Real-time collaboration server › Old architecture decisions › Drafts from before the rewrite',
  snippet: mark('The design review covers the sync protocol, the binary persistence, and what the agent can write.', SEARCH_QUERY),
  matched: ['lexical', 'semantic'],
};

export const searchDocResults: DocSearchResult[] = [searchDocWords, searchDocSemantic, searchDocNoSnippet, searchDocLongLocation];

export const searchItems: SearchItem[] = [resultSample, searchDocWords, resultSubtask, searchDocNoSnippet, resultImported];

export const searchSemanticItems: SearchItem[] = [
  {
    kind: 'task',
    ...located(backendDoing[1] ?? sampleTask, backend),
    snippet: [{ text: 'The slower write receives the current state of the task and chooses what to keep, without losing what another person wrote.', match: false }],
    matched: ['semantic'],
  },
  searchDocSemantic,
];

export const searchDocItems: SearchItem[] = [searchDocWords, searchDocNoSnippet, searchDocLongLocation];

export const people: Actor[] = [you, claudeCode, codex];

export const geminiCli: Actor = { id: 'a-gemini', name: 'Gemini CLI', kind: 'agent' };

export const sampleDetailWithAssignee: TaskDetail = { ...sampleDetail, assignee: claudeCode };

export const sampleGroupsWithAssignees: TaskGroup[] = sampleGroups.map((group) => ({
  ...group,
  tasks: group.tasks.map((item, index) => ({
    ...item,
    assignee: index % 3 === 0 ? you : index % 3 === 1 ? codex : null,
  })),
}));

export const samplePriorityGroups: PriorityGroup[] = (['urgent', 'high', 'normal', 'none'] as const).map((priority) => ({
  priority,
  tasks: sampleGroups.flatMap((group) => group.tasks).filter((item) => item.priority === priority),
}));

export const listOptions: ListOption[] = [
  { id: 'l-backend', name: 'Backend', location: 'Physalis › v0.0' },
  { id: 'l-interface', name: 'Interface', location: 'Physalis › v0.0' },
  { id: 'l-brain', name: 'Brain and search', location: 'Physalis › Research' },
  { id: 'l-ideas', name: 'Loose ideas', location: 'Physalis' },
  { id: 'l-renovation', name: 'Office renovation', location: 'Personal › Home' },
  { id: 'l-routine', name: 'Routine', location: 'Personal › Home' },
];

export const claudeConnection: Connection = {
  id: 'tok-1',
  name: 'Claude Code on the laptop',
  kind: 'token',
  client: null,
  agent: claudeCode,
  createdBy: you,
  scopes: ['tasks:write', 'attachments:write', 'docs:write', 'docs:archive', 'structure:write'],
  places: [{ target: { kind: 'workspace' }, path: [] }],
  createdAt: '2026-10-12T09:30:00-03:00',
  lastUsedAt: '2026-10-27T14:26:00-03:00',
  expiresAt: '2027-01-10T09:30:00-03:00',
  revokedAt: null,
  openPeriod: { id: 'session-1', startedAt: '2026-10-27T14:12:00-03:00', lastWriteAt: '2026-10-27T14:26:00-03:00' },
};

export const codexConnection: Connection = {
id: 'tok-2',
  name: 'Codex in the physalis repository',
  kind: 'token',
  client: null,
  agent: codex,
  createdBy: you,
  scopes: ['tasks:write', 'attachments:write'],
  places: [
    {
      target: { kind: 'folder', id: 'f-research' },
      path: [
        { id: 'sp-js', name: 'Physalis', kind: 'space' },
        { id: 'f-research', name: 'Research', kind: 'folder' },
      ],
    },
    { target: { kind: 'space', id: 'sp-personal' }, path: [{ id: 'sp-personal', name: 'Personal', kind: 'space' }] },
  ],
  createdAt: '2026-10-20T16:02:00-03:00',
  lastUsedAt: '2026-10-26T18:40:00-03:00',
  expiresAt: '2026-11-19T16:02:00-03:00',
  revokedAt: null,
  openPeriod: null,
};

export const geminiConnection: Connection = {
id: 'tok-3',
  name: 'Gemini CLI for testing',
  kind: 'token',
  client: null,
  agent: geminiCli,
  createdBy: you,
  scopes: [],
  places: [
    { target: { kind: 'space', id: 'sp-personal' }, path: [{ id: 'sp-personal', name: 'Personal', kind: 'space' }] },
    { target: { kind: 'space', id: 'sp-js' }, path: [{ id: 'sp-js', name: 'Physalis', kind: 'space' }] },
    { target: { kind: 'space', id: 'sp-juniper' }, path: [{ id: 'sp-juniper', name: 'Juniper', kind: 'space' }] },
  ],
  createdAt: '2026-10-25T11:15:00-03:00',
  lastUsedAt: null,
  expiresAt: null,
  revokedAt: null,
  openPeriod: null,
};

export const expiredConnection: Connection = {
id: 'tok-4',
  name: 'OpenBot on the home server',
  kind: 'token',
  client: null,
  agent: { id: 'a-openbot', name: 'OpenBot on the home server', kind: 'agent' },
  createdBy: you,
  scopes: ['docs:write'],
  places: [{ target: { kind: 'space', id: 'sp-personal' }, path: [{ id: 'sp-personal', name: 'Personal', kind: 'space' }] }],
  createdAt: '2026-07-01T10:00:00-03:00',
  lastUsedAt: '2026-08-20T21:10:00-03:00',
  expiresAt: '2026-09-29T10:00:00-03:00',
  revokedAt: null,
  openPeriod: null,
};

export const revokedConnection: Connection = {
id: 'tok-5',
  name: 'Import script',
  kind: 'token',
  client: null,
  agent: { id: 'a-script', name: 'Import script', kind: 'agent' },
  createdBy: you,
  scopes: ['tasks:write'],
  places: [{ target: { kind: 'workspace' }, path: [] }],
  createdAt: '2026-09-02T08:00:00-03:00',
  lastUsedAt: '2026-09-02T08:20:00-03:00',
  expiresAt: '2026-12-01T08:00:00-03:00',
  revokedAt: '2026-09-15T17:45:00-03:00',
  openPeriod: null,
};

export const sampleConnections: Connection[] = [claudeConnection, codexConnection, geminiConnection, expiredConnection, revokedConnection];

export const authorizedAppConnection: Connection = {
  id: 'tok-6',
  name: 'Claude Code',
  kind: 'oauth',
  client: { name: 'Claude Code', redirectHost: '127.0.0.1' },
  agent: { id: 'a-claude-oauth', name: 'Claude Code', kind: 'agent' },
  createdBy: you,
  scopes: ['tasks:write', 'docs:write'],
  places: [{ target: { kind: 'space', id: 'sp-js' }, path: [{ id: 'sp-js', name: 'Physalis', kind: 'space' }] }],
  createdAt: '2026-10-26T18:05:00-03:00',
  lastUsedAt: '2026-10-27T13:58:00-03:00',
  expiresAt: null,
  revokedAt: null,
  openPeriod: null,
};

export const sampleConnectionsWithApp: Connection[] = [authorizedAppConnection, ...sampleConnections];

export const localAuthorizeRequest: AuthorizeAppRequest = {
  client: { name: 'Claude Code', redirectHost: '127.0.0.1', local: true },
  requestedScopes: [],
};

export const remoteAuthorizeRequest: AuthorizeAppRequest = {
  client: { name: 'Team dashboard', redirectHost: 'dashboard.example.com.br', local: false },
  requestedScopes: ['tasks:write', 'docs:write'],
};

export const createdTokenSecret = 'psp_example_00000000000000000000000000000000000';

export const endedSession: AgentSession = {
  id: 'session-0',
  connectionId: 'tok-1',
  name: 'Claude Code on the laptop',
  agent: claudeCode,
  authorizedBy: you,
  state: 'closed',
  startedAt: '2026-10-26T10:00:00-03:00',
  lastWriteAt: '2026-10-26T10:41:00-03:00',
  endedAt: '2026-10-26T11:11:00-03:00',
  totals: [
    { operation: 'create_task', count: 2 },
    { operation: 'rename_list', count: 1 },
  ],
};

export const olderEndedSession: AgentSession = {
  ...endedSession,
  id: 'session-00',
  startedAt: '2026-10-20T20:00:00-03:00',
  lastWriteAt: '2026-10-20T20:00:00-03:00',
  endedAt: '2026-10-20T20:30:00-03:00',
  totals: [{ operation: 'update_task', count: 1 }],
};

export const sampleSessions: AgentSession[] = [sampleSession, endedSession, olderEndedSession];

const MANY_SESSIONS_TOTALS: AgentSession['totals'][] = [
  [{ operation: 'create_task', count: 4 }, { operation: 'add_comment', count: 2 }],
  [{ operation: 'update_task', count: 3 }, { operation: 'add_tag', count: 2 }, { operation: 'add_link', count: 1 }],
  [{ operation: 'create_doc', count: 1 }, { operation: 'append_to_doc', count: 2 }, { operation: 'edit_doc', count: 1 }],
  [{ operation: 'create_folder', count: 1 }, { operation: 'create_list', count: 2 }, { operation: 'move_list', count: 1 }],
  [{ operation: 'add_attachment', count: 1 }],
  [{ operation: 'archive_doc', count: 1 }, { operation: 'restore_doc', count: 1 }],
  [],
];

export const manySessions: AgentSession[] = Array.from({ length: 20 }, (_, index) => {
  const day = String(26 - index).padStart(2, '0');
  return {
    id: `session-day-${String(index)}`,
    connectionId: 'tok-1',
    name: 'Claude Code on the laptop',
    agent: claudeCode,
    authorizedBy: you,
    state: 'closed',
    startedAt: `2026-10-${day}T10:00:00-03:00`,
    lastWriteAt: `2026-10-${day}T10:20:00-03:00`,
    endedAt: `2026-10-${day}T10:50:00-03:00`,
    totals: MANY_SESSIONS_TOTALS[index % MANY_SESSIONS_TOTALS.length] ?? [],
  };
});

export const sampleSessionChanges: AgentSessionChange[] = [
  {
    id: 'ch-9',
    kind: 'task',
    action: 'updated',
    ref: 'TASK-118',
    title: 'Revision conflict in update_task',
    location: 'Physalis › v0.0 › Backend',
    detail: 'status from To do to In progress',
    at: '2026-10-27T14:24:00-03:00',
  },
  {
    id: 'ch-8',
    kind: 'task',
    action: 'created',
    ref: 'TASK-143',
    title: 'Measure p95 of lexical search',
    location: 'Physalis › Research › Brain and search',
    detail: null,
    at: '2026-10-27T14:18:00-03:00',
  },
  {
    id: 'ch-7',
    kind: 'task',
    action: 'created',
    ref: 'TASK-142',
    title: 'Golden set with 30 questions',
    location: 'Physalis › Research › Brain and search',
    detail: null,
    at: '2026-10-27T14:16:00-03:00',
  },
  {
    id: 'ch-6',
    kind: 'task',
    action: 'created',
    ref: 'TASK-141',
    title: 'Evaluate pg_trgm for short titles',
    location: 'Physalis › Research › Brain and search',
    detail: null,
    at: '2026-10-27T14:15:00-03:00',
  },
  {
    id: 'ch-2',
    kind: 'list',
    action: 'created',
    ref: null,
    title: 'Brain and search',
    location: 'Physalis › Research',
    detail: null,
    at: '2026-10-27T14:13:00-03:00',
  },
];

export const paletteTasks = [
  ...sampleGroups.flatMap((group) => group.tasks.map((item) => ({ item, location: backend }))),
  ...overdueWork.map((entry) => ({ item: entry.task, location: entry.location })),
]
  .filter((entry, index, all) => all.findIndex((other) => other.item.ref === entry.item.ref) === index)
  .map(({ item, location }) => ({ ref: item.ref, title: item.title, status: item.status, location }));

export const paletteDocs: CommandPaletteDoc[] = [
  { ref: 'DOC-12', title: 'How to review a write with a revision conflict', location: 'Physalis › v0.0 › Backend' },
  { ref: 'DOC-7', title: 'Decisions about optimistic concurrency', location: 'Physalis › Research › Brain and search' },
  { ref: 'DOC-3', title: 'Review of the week', location: 'Personal' },
];

export const paletteRecent = [
  { kind: 'task' as const, ref: sampleTask.ref, title: sampleTask.title, status: sampleTask.status, location: 'Physalis › v0.0 › Backend' },
  { kind: 'list' as const, id: 'l-interface', name: 'Interface', location: 'Physalis › v0.0' },
  {
    kind: 'task' as const,
    ref: 'TASK-104',
    title: 'Transactional quota of the creation session',
    status: statusTodo,
    location: 'Physalis › v0.0 › Backend',
  },
  { kind: 'list' as const, id: 'l-renovation', name: 'Office renovation', location: 'Personal › Home' },
];

export const sampleTags: Tag[] = [
  { id: 'tag-backend', name: 'backend', color: 'blue' },
  { id: 'tag-frontend', name: 'frontend', color: 'teal' },
  { id: 'tag-infra', name: 'infra', color: 'purple' },
  { id: 'tag-data', name: 'data', color: 'orange' },
  { id: 'tag-client', name: 'external-client', color: 'pink' },
  { id: 'tag-debt', name: 'tech debt', color: 'brown' },
  { id: 'tag-docs', name: 'documentation', color: 'green' },
  { id: 'tag-blocker', name: 'blocked', color: 'red' },
  { id: 'tag-research', name: 'research', color: 'yellow' },
  { id: 'tag-no-deadline', name: 'no deadline', color: 'gray' },
];

const tagOf = (id: string): Tag => sampleTags.find((tag) => tag.id === id) ?? { id, name: id, color: 'gray' };

export const sampleTagUsage: TagUsage[] = sampleTags.map((tag, index) => ({
  ...tag,
  taskCount: [8, 5, 2, 3, 1, 4, 2, 0, 3, 6][index] ?? 0,
}));

export const sampleFields: CustomFieldDef[] = [
  {
    id: 'field-area',
    name: 'Area',
    type: 'dropdown',
    options: [
      { id: 'area-backend', label: 'Backend', color: 'red' },
      { id: 'area-frontend', label: 'Frontend', color: 'purple' },
      { id: 'area-data', label: 'Data', color: 'gray' },
      { id: 'area-infra', label: 'Infra', color: 'blue' },
    ],
    listIds: ['l-backend', 'l-interface'],
  },
  { id: 'field-client', name: 'Client', type: 'text', options: [], listIds: ['l-backend'] },
  { id: 'field-effort', name: 'Effort (points)', type: 'number', options: [], listIds: ['l-backend', 'l-interface'] },
  { id: 'field-delivery', name: 'Promised delivery', type: 'date', options: [], listIds: ['l-backend'] },
];

export const sampleFieldUsage: CustomFieldUsage[] = sampleFields.map((field, index) => ({
  field,
  taskCount: [12, 4, 7, 0][index] ?? 0,
}));

export const sampleFieldValues: TaskSummary['fields'] = {
  'field-area': 'area-backend',
  'field-client': 'Globex SA',
  'field-effort': 8,
  'field-delivery': null,
};

export const sampleChecklists: TaskChecklist[] = [
  {
    id: 'check-1',
    title: 'Fix plan',
    items: [
      { id: 'ci-1', text: 'Reproduce the conflict with two concurrent writes', done: true },
      { id: 'ci-2', text: 'Analyze the transaction logs', done: true },
      { id: 'ci-3', text: 'Apply the fix at the expected revision', done: true },
      { id: 'ci-4', text: 'Validate with 20 parallel calls', done: false },
      { id: 'ci-5', text: 'Update the MCP contract', done: false },
    ],
  },
  {
    id: 'check-2',
    title: 'Before publishing',
    items: [
      { id: 'ci-6', text: 'Run the integration suite', done: false },
      { id: 'ci-7', text: 'Check the conflict message to the agent', done: false },
    ],
  },
];

export const sampleComments: Comment[] = [
  {
    id: 'com-3',
    author: you,
    at: '2026-10-27T14:05:00-03:00',
    bodyMd: 'I pushed the fix. The integration tests still need to run, as we agreed in TASK-104.',
    editedAt: null,
    session: null,
  },
  {
    id: 'com-2',
    author: claudeCode,
    at: '2026-10-27T13:50:00-03:00',
    bodyMd: [
      'I reproduced the conflict with **two concurrent writes**. The second gets `409` with the current revision:',
      '',
      '- the message says who changed it and what',
      '- a repeated write with the same key returns the original result',
    ].join('\n'),
    editedAt: null,
    session: 'Obsidian import',
  },
  {
    id: 'com-1',
    author: codex,
    at: '2026-10-26T18:20:00-03:00',
    bodyMd: 'The diverging revision test already passes in my environment.',
    editedAt: '2026-10-26T18:31:00-03:00',
    session: null,
  },
];

export const sampleRefOptions = [
  { ref: 'TASK-104', title: 'Transactional quota of the creation session' },
  { ref: 'TASK-106', title: 'Lexical search without accents (unaccent)' },
  { ref: 'TASK-107', title: 'Daily backup with tested restore' },
  { ref: 'TASK-118', title: 'Revision conflict in update_task' },
  { ref: 'TASK-121', title: 'Lexical search without accents, second part' },
];

export const sampleReminders: Reminder[] = [
  {
    id: 'rem-1',
    trigger: { kind: 'before-due', daysBefore: 1, time: '09:00' },
    fireAt: '2026-10-28T09:00:00-03:00',
    state: 'scheduled',
    sentAt: null,
    error: null,
  },
  {
    id: 'rem-2',
    trigger: { kind: 'at', at: '2026-10-27T09:00:00-03:00' },
    fireAt: '2026-10-27T09:00:00-03:00',
    state: 'sent',
    sentAt: '2026-10-27T09:00:04-03:00',
    error: null,
  },
  {
    id: 'rem-3',
    trigger: { kind: 'before-due', daysBefore: 2, time: '08:00' },
    fireAt: '2026-10-25T08:00:00-03:00',
    state: 'recovered',
    sentAt: '2026-10-25T09:12:00-03:00',
    error: null,
  },
  {
    id: 'rem-4',
    trigger: { kind: 'at', at: '2026-10-26T18:00:00-03:00' },
    fireAt: '2026-10-26T18:00:00-03:00',
    state: 'failed',
    sentAt: null,
    error: "The send failed three times: the notification service didn't respond.",
  },
];

export const sampleDetailRich: TaskDetail = {
  ...sampleDetail,
  tags: [tagOf('tag-backend'), tagOf('tag-debt'), tagOf('tag-client')],
  fields: sampleFieldValues,
  checklist: { total: 7, closed: 3 },
  checklists: sampleChecklists,
  comments: sampleComments,
  reminders: sampleReminders,
  recurrence: { rule: { kind: 'weekly', weekdays: [1, 3] }, from: 'due' },
  favorite: true,
};

export const sampleGroupsRich: TaskGroup[] = sampleGroups.map((group) => ({
  ...group,
  tasks: group.tasks.map((item, index) => ({
    ...item,
    tags: [
      [tagOf('tag-backend'), tagOf('tag-debt')],
      [tagOf('tag-backend'), tagOf('tag-client'), tagOf('tag-blocker')],
      [tagOf('tag-frontend')],
      [],
    ][index % 4] ?? [],
    checklist: index % 3 === 0 ? { total: 5, closed: 3 } : { total: 0, closed: 0 },
    fields:
      index % 2 === 0
        ? { 'field-area': index % 4 === 0 ? 'area-backend' : 'area-infra', 'field-client': 'Globex SA', 'field-effort': 3 + index }
        : { 'field-area': 'area-data' },
  })),
}));

export const sampleNotifications: NotificationItem[] = [
  {
    id: 'not-4',
    taskRef: 'TASK-123',
    taskTitle: 'Agent session banner with End',
    fireAt: '2026-10-27T09:00:00-03:00',
    sentAt: '2026-10-27T09:00:04-03:00',
    recovered: false,
    read: false,
  },
  {
    id: 'not-3',
    taskRef: 'TASK-118',
    taskTitle: 'Revision conflict in update_task',
    fireAt: '2026-10-27T08:00:00-03:00',
    sentAt: '2026-10-27T09:12:00-03:00',
    recovered: true,
    read: false,
  },
  {
    id: 'not-2',
    taskRef: 'TASK-104',
    taskTitle: 'Transactional quota of the creation session',
    fireAt: '2026-10-26T18:00:00-03:00',
    sentAt: '2026-10-27T09:12:00-03:00',
    recovered: true,
    read: false,
  },
  {
    id: 'not-1',
    taskRef: 'TASK-139',
    taskTitle: 'Carpentry budget',
    fireAt: '2026-10-25T10:00:00-03:00',
    sentAt: '2026-10-25T10:00:03-03:00',
    recovered: false,
    read: true,
  },
];

export const sampleFavorites: FavoriteItem[] = [
  { kind: 'list', id: 'l-backend', name: 'Backend', location: 'Physalis › v0.0' },
  { kind: 'list', id: 'l-renovation', name: 'Office renovation', location: 'Personal › Home' },
  { kind: 'task', ref: 'TASK-118', title: 'Revision conflict in update_task' },
];

export const sampleUndoItemsWithCleanup: UndoImportItem[] = [
  ...sampleUndoItems.slice(0, 2),
  { ref: 'TASK-144', title: 'Compare chunkers by size', effect: 'preserve', detail: 'You changed the title at 2:31 PM' },
  {
    kind: 'comment',
    ref: 'TASK-118',
    title: 'I checked the migration script: the backup step is missing before the drop of the old columns.',
    effect: 'delete',
    detail: 'Written in this period: will be deleted',
  },
  { kind: 'comment', ref: 'TASK-141', title: 'Worth measuring with the 2025 corpus too.', effect: 'delete', detail: 'Written in this period: will be deleted' },
  { kind: 'list', ref: 'l-drafts', title: 'Drafts', effect: 'archive', detail: 'Created in this period and empty after undoing' },
  { kind: 'list', ref: 'l-brain', title: 'Brain and search', effect: 'preserve', detail: "It still has a task that won't be archived" },
  { kind: 'space', ref: 's-research', title: 'Research', effect: 'preserve', detail: "It still has content that won't be archived" },
];

export const sampleUndoItemsWithDocs: UndoImportItem[] = [
  ...sampleUndoItems.slice(0, 2),
  { kind: 'doc', ref: 'DOC-12', title: 'Schema migration notes', effect: 'archive', detail: 'Created in this period: will be archived, with its text.' },
  {
    kind: 'doc',
    ref: 'DOC-7',
    title: 'Search decisions',
    effect: 'preserve',
    detail: 'The text written in the period stays as is.',
  },
];

export const sampleUndoItemsWithDocText: UndoImportItem[] = [
  { kind: 'doc', variant: 'text', ref: 'DOC-7', title: 'Search decisions', effect: 'restore', detail: 'The text goes back to how it was before the period (2 passages).' },
  {
    kind: 'doc',
    variant: 'text',
    ref: 'DOC-7',
    title: 'Search decisions',
    effect: 'preserve',
    detail: '1 passage changed after the period stays as it is.',
  },
  { kind: 'doc', variant: 'lifecycle', ref: 'DOC-9', title: 'Migration script', effect: 'restore', detail: 'Comes back from Archived.' },
  { kind: 'doc', variant: 'text', ref: 'DOC-9', title: 'Migration script', effect: 'restore', detail: 'The text goes back to how it was before the period (1 passage).' },
  { kind: 'doc', ref: 'DOC-11', title: 'Loose notes', effect: 'preserve', detail: 'The text written in the period stays as is.' },
];

export const sampleSessionChangesWithDoc: AgentSessionChange[] = [
  {
    id: 'ch-12',
    kind: 'doc',
    action: 'updated',
    ref: 'DOC-7',
    title: 'Search decisions',
    location: 'Physalis › Research',
    detail: null,
    at: '2026-10-27T14:30:00-03:00',
  },
  {
    id: 'ch-11',
    kind: 'doc',
    action: 'created',
    ref: 'DOC-12',
    title: 'Schema migration notes',
    location: 'Physalis › Research › Brain and search',
    detail: null,
    at: '2026-10-27T14:28:00-03:00',
  },
  ...sampleSessionChanges,
];

export const sampleSessionChangesWithComment: AgentSessionChange[] = [
  {
    id: 'ch-10',
    kind: 'task',
    action: 'commented',
    ref: 'TASK-118',
    title: 'Revision conflict in update_task',
    location: 'Physalis › v0.0 › Backend',
    detail: null,
    at: '2026-10-27T14:26:00-03:00',
  },
  ...sampleSessionChanges,
];

export const sampleUndoItemsWithDetails: UndoImportItem[] = [
  { ref: 'TASK-141', title: 'Evaluate pg_trgm for short titles', effect: 'archive', detail: 'Created in this period.' },
  {
    ref: 'TASK-118',
    title: 'Revision conflict in update_task',
    effect: 'restore',
    detail: 'The link created in the period will be removed.',
    note: 'Blocks TASK-143',
  },
  {
    ref: 'TASK-118',
    title: 'Revision conflict in update_task',
    effect: 'restore',
    detail: 'The link created in the period will be removed.',
    note: 'Blocked by TASK-141',
  },
  {
    ref: 'TASK-118',
    title: 'Revision conflict in update_task',
    effect: 'restore',
    detail: 'The link created in the period will be removed.',
    note: "Related to a task you can't see",
  },
  {
    ref: 'TASK-118',
    title: 'Revision conflict in update_task',
    effect: 'restore',
    detail: 'The reminder created in the period will be removed.',
    note: 'Reminder: 1 day before the due date, at 9:00 AM',
  },
  {
    ref: 'TASK-142',
    title: 'Golden set with 30 questions',
    effect: 'restore',
    detail: 'The recurrence goes back to the rule from before the period.',
    note: 'Previous rule: every week: Mon, Wed',
  },
  {
    ref: 'TASK-142',
    title: 'Golden set with 30 questions',
    effect: 'restore',
    detail: 'The reminder removed in the period comes back.',
    note: 'Reminder: on Oct 28, 2026 at 9:00 AM',
  },
  {
    ref: 'TASK-144',
    title: 'Compare chunkers by size',
    effect: 'preserve',
    variant: 'reminder-past',
    detail: "The time of the reminder removed in the period has passed, so it doesn't come back.",
    note: 'Reminder: on Oct 26, 2026 at 9:00 AM',
  },
  {
    ref: 'TASK-145',
    title: 'GraphReader sketch',
    effect: 'conflict',
    detail: "The link removed in the period doesn't come back: it would create a blocking cycle.",
    note: 'Blocked by TASK-118',
  },
  {
    kind: 'space',
    variant: 'rename',
    ref: 's-research',
    title: 'Research',
    effect: 'restore',
    detail: 'The name goes back to what it was before the period.',
    note: 'Before: "Studies". Now: "Research".',
  },
  {
    kind: 'list',
    variant: 'rename',
    ref: 'l-brain',
    title: 'Brain and search',
    effect: 'restore',
    detail: 'The name goes back to what it was before the period.',
    note: 'Before: "Search". Now: "Brain and search".',
  },
  {
    kind: 'doc',
    variant: 'rename',
    ref: 'DOC-12',
    title: 'Schema migration notes',
    effect: 'restore',
    detail: 'The name goes back to what it was before the period.',
    note: 'Before: "Notes". Now: "Schema migration notes".',
  },
  {
    kind: 'folder',
    variant: 'rename',
    ref: 'f-research',
    title: 'Research 2027',
    effect: 'preserve',
    detail: 'The name changed after the period, so it stays as is.',
    note: 'Before: "Research". Now: "Research 2027".',
  },
];

export const sampleSessionChangesWithRenames: AgentSessionChange[] = [
  {
    id: 'ch-16',
    kind: 'doc',
    action: 'renamed',
    ref: 'DOC-12',
    title: 'Schema migration notes',
    location: 'Physalis › Research › Brain and search',
    detail: 'from "Notes" to "Schema migration notes"',
    at: '2026-10-27T14:40:00-03:00',
  },
  {
    id: 'ch-15',
    kind: 'list',
    action: 'renamed',
    ref: null,
    title: 'Brain and search',
    location: 'Physalis › Research',
    detail: 'from "Search" to "Brain and search"',
    at: '2026-10-27T14:38:00-03:00',
  },
  {
    id: 'ch-14',
    kind: 'space',
    action: 'renamed',
    ref: null,
    title: 'Research',
    location: '',
    detail: 'from "Studies" to "Research"',
    at: '2026-10-27T14:36:00-03:00',
  },
  {
    id: 'ch-13',
    kind: 'task',
    action: 'updated',
    ref: 'TASK-118',
    title: 'Revision conflict in update_task',
    location: 'Physalis › v0.0 › Backend',
    detail: 'link created',
    at: '2026-10-27T14:33:00-03:00',
  },
  ...sampleSessionChanges,
];

export const sampleSessionChangesWithMoves: AgentSessionChange[] = [
  {
    id: 'ch-20',
    kind: 'space',
    action: 'moved',
    ref: null,
    title: 'Research',
    location: '',
    detail: null,
    at: '2026-10-27T14:50:00-03:00',
  },
  {
    id: 'ch-19',
    kind: 'doc',
    action: 'moved',
    ref: 'DOC-12',
    title: 'Schema migration notes',
    location: 'Physalis › Research › Brain and search',
    detail: 'from Physalis › v0.0 › Backend',
    at: '2026-10-27T14:47:00-03:00',
  },
  {
    id: 'ch-18',
    kind: 'list',
    action: 'moved',
    ref: null,
    title: 'Brain and search',
    location: 'Physalis › Research',
    detail: 'from Physalis',
    at: '2026-10-27T14:45:00-03:00',
  },
  {
    id: 'ch-17',
    kind: 'folder',
    action: 'moved',
    ref: null,
    title: 'Research',
    location: 'Physalis',
    detail: 'from Juniper',
    at: '2026-10-27T14:42:00-03:00',
  },
  ...sampleSessionChanges,
];

export const sampleUndoItemsWithMoves: UndoImportItem[] = [
  { ref: 'TASK-141', title: 'Evaluate pg_trgm for short titles', effect: 'archive', detail: 'Created in this period.' },
  { kind: 'space', variant: 'move', ref: 'space-research', title: 'Research', effect: 'restore', detail: 'Goes back to its previous position among the spaces.', note: 'The order goes back to how it was' },
  { kind: 'doc', variant: 'move', ref: 'DOC-12', title: 'Schema migration notes', effect: 'restore', detail: 'Goes back to where it was.', note: 'From Physalis › Research › Brain and search to Physalis › v0.0 › Backend' },
  { kind: 'folder', variant: 'move', ref: 'folder-research', title: 'Research', effect: 'restore', detail: "Goes back to where it was, with what's inside.", note: 'From Physalis to Juniper' },
  { kind: 'list', variant: 'move', ref: 'list-brain', title: 'Brain and search', effect: 'preserve', detail: 'Moved after the period, so it stays where it is.' },
  { kind: 'list', variant: 'move', ref: 'list-journal', title: 'Journal', effect: 'conflict', detail: 'Where it was before is now in a space with a different AI rule, so it stays where it is.', note: "It's in Physalis" },
];
