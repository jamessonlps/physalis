import {
  addDays,
  combineDateTime,
  defaultColumnsFor,
  toIsoDate,
  type Actor,
  type CustomFieldData,
  type CustomFieldDef,
  type ListViewOptions,
  type PeriodWriteTotal,
  type Priority,
  type Recurrence,
  type Status,
  type Tag,
  type TaskType,
} from '@physalis/ui';

import { folderPath } from '../engine/folders';
import { createPlans } from './plans';
import {
  createArchivedDocs,
  createTrashedDocs,
  createAttachments,
  createDocLinks,
  createDocs,
  createGithub,
  createLinks,
  createObsidianImport,
  createPullRequests,
} from './workspace';
import type {
  ActivityRecord,
  AppState,
  ChecklistRecord,
  CommentRecord,
  FieldChange,
  FolderRecord,
  ListRecord,
  NotificationRecord,
  ReminderRecord,
  ScheduledEdit,
  SessionRecord,
  SpaceRecord,
  TaskRecord,
} from '../engine/types';

export const YOU = 'a-you';
export const CLAUDE = 'a-claude';
export const CODEX = 'a-codex';
export const GEMINI = 'a-gemini';
export const OPENBOT = 'a-openbot';
export const SCRIPT = 'a-script';
export const SESSION_ID = 'session-obsidian';
export const PAST_SESSION_ID = 'renovation-session';
export const CONNECTION_ID = 'tok-claude';
export const PROTOTYPE_PASSWORD = 'physalis-2026';

const actors: Record<string, Actor> = {
  [YOU]: { id: YOU, name: 'John Doe', kind: 'human', isCurrentUser: true },
  [CLAUDE]: { id: CLAUDE, name: 'Claude Code', kind: 'agent' },
  [CODEX]: { id: CODEX, name: 'Codex', kind: 'agent' },
  [GEMINI]: { id: GEMINI, name: 'Gemini CLI', kind: 'agent' },
  [OPENBOT]: { id: OPENBOT, name: 'OpenBot in the living room', kind: 'agent' },
  [SCRIPT]: { id: SCRIPT, name: 'Import script', kind: 'agent' },
};

const spaces: SpaceRecord[] = [
  { id: 'sp-physalis', name: 'Physalis' },
  { id: 'sp-personal', name: 'Personal' },
  { id: 'sp-journal', name: 'Journal' },
];

const folders: FolderRecord[] = [
  { id: 'f-v00', name: 'v0.0', spaceId: 'sp-physalis', parentFolderId: null },
  { id: 'f-research', name: 'Research', spaceId: 'sp-physalis', parentFolderId: null },
  { id: 'f-home', name: 'Home', spaceId: 'sp-personal', parentFolderId: null },
  { id: 'f-studies', name: 'Studies', spaceId: 'sp-personal', parentFolderId: null },
  { id: 'f-distributed', name: 'Distributed systems', spaceId: 'sp-personal', parentFolderId: 'f-studies' },
  { id: 'f-health', name: 'Health', spaceId: 'sp-journal', parentFolderId: null },
];

function workflow(listId: string): Status[] {
  return [
    { id: `${listId}:to-do`, name: 'To do', group: 'not-started', color: 'gray' },
    { id: `${listId}:in-progress`, name: 'In progress', group: 'active', color: 'blue' },
    { id: `${listId}:review`, name: 'In review', group: 'active', color: 'purple' },
    { id: `${listId}:completed`, name: 'Done', group: 'closed', color: 'green' },
  ];
}

const lists: ListRecord[] = [
  { id: 'backend', name: 'Backend', spaceId: 'sp-physalis', folderId: 'f-v00', statuses: workflow('backend') },
  { id: 'interface', name: 'Interface', spaceId: 'sp-physalis', folderId: 'f-v00', statuses: workflow('interface') },
  { id: 'brain', name: 'Brain and search', spaceId: 'sp-physalis', folderId: 'f-research', statuses: workflow('brain') },
  { id: 'ideas', name: 'Loose ideas', spaceId: 'sp-physalis', folderId: null, statuses: workflow('ideas') },
  { id: 'renovation', name: 'Office renovation', spaceId: 'sp-personal', folderId: 'f-home', statuses: workflow('renovation') },
  {
    id: 'routine',
    name: 'Routine',
    spaceId: 'sp-personal',
    folderId: 'f-home',
    statuses: [
      { id: 'routine:pending', name: 'Pending', group: 'not-started', color: 'gray' },
      { id: 'routine:doing', name: 'Doing', group: 'active', color: 'blue' },
      { id: 'routine:done', name: 'Done', group: 'closed', color: 'green' },
    ],
  },
  { id: 'articles', name: 'Articles', spaceId: 'sp-personal', folderId: 'f-distributed', statuses: workflow('articles') },
  { id: 'appointments', name: 'Appointments', spaceId: 'sp-journal', folderId: 'f-health', statuses: workflow('appointments') },
  {
    id: 'readings',
    name: 'Readings',
    spaceId: 'sp-personal',
    folderId: 'f-studies',
    statuses: [
      { id: 'readings:queue', name: 'Queued', group: 'not-started', color: 'gray' },
      { id: 'readings:reading', name: 'Reading', group: 'active', color: 'blue' },
      { id: 'readings:read', name: 'Read', group: 'closed', color: 'green' },
      { id: 'readings:abandoned', name: 'Abandoned', group: 'closed', color: 'red' },
    ],
  },
];

type StatusKey = 'to-do' | 'in-progress' | 'review' | 'completed' | 'pending' | 'doing' | 'done' | 'queue' | 'reading' | 'read' | 'abandoned';

interface TaskSeed {
  n: number;
  list: string;
  title: string;
  status: StatusKey;
  priority?: Priority;
  type?: TaskType;
  due?: number;
  start?: number;
  estimate?: number;
  parent?: number;
  by?: string;
  createdHoursAgo?: number;
  owner?: string;
  description?: string;
}

const DESCRIPTIONS: Record<number, string> = {
  104: [
    'Check the session, validate scope and balance, execute, **debit the quota** and write `activity` and idempotency in the same transaction.',
    '',
    '## Criteria',
    '',
    "- [ ] Parallel calls don't compete for the last unit",
    "- [ ] A repeat with the same key doesn't debit again",
    '- [ ] Test with 20 simultaneous calls',
  ].join('\n'),
  108: [
    'Every relational update states the **expected revision**. A diverging revision returns a conflict and never overwrites.',
    '',
    '- [x] A diverging revision returns the current revision',
    '- [ ] A repeat with the same key returns the original result',
    '- [ ] Message the agent can read',
    '',
    '> See "Order of a write" in the architecture.',
  ].join('\n'),
  106: 'Install `unaccent` and update `tasks.tsv` only when the title or description change.\n\nSearching "cafe" must find "café".',
  116: [
    'Tokens in `tokens.css`, shadcn/ui primitives and domain components in Storybook.',
    '',
    '| Theme | Minimum contrast |',
    '| --- | --- |',
    '| Light | 4.5:1 |',
    '| Dark | 4.5:1 |',
  ].join('\n'),
  123: 'Show agent, destination, quota consumption by type and time left. **End** needs to be always visible.',
  135: 'Every chat answer cites the source. The decision is in DOC-2 and the guide to sessions in DOC-4.',
  129: 'Real questions about the projects, each with the expected answer and the refs that support it.',
  138: 'Color: matte light gray. Measure the wall before painting: 3.2 m by 2.6 m.',
  139: 'Ask for three quotes. Delivery time matters more than price.',
};

const TASKS: TaskSeed[] = [
  { n: 101, list: 'backend', title: 'Initial schema: workspaces, spaces, folders and lists', status: 'completed', type: 'task', due: -9, estimate: 240, createdHoursAgo: 340 },
  { n: 102, list: 'backend', title: 'Ref counter per workspace without collisions', status: 'completed', priority: 'high', due: -6, estimate: 120, createdHoursAgo: 300 },
  { n: 103, list: 'backend', title: 'Durable idempotency in create_task', status: 'review', priority: 'high', due: 1, start: -3, estimate: 180, createdHoursAgo: 200, by: CODEX, owner: CODEX },
  { n: 104, list: 'backend', title: 'Transactional quota of the creation session', status: 'to-do', priority: 'urgent', type: 'bug', due: -2, estimate: 240, createdHoursAgo: 150, owner: YOU },
  { n: 105, list: 'backend', title: 'Test of parallel calls on the last unit', status: 'to-do', priority: 'high', due: 0, estimate: 90, parent: 104, createdHoursAgo: 140 },
  { n: 106, list: 'backend', title: 'Lexical search without accents (unaccent)', status: 'in-progress', type: 'improvement', due: 2, estimate: 90, createdHoursAgo: 120, owner: YOU },
  { n: 107, list: 'backend', title: 'Daily backup with tested restore', status: 'to-do', priority: 'high', type: 'milestone', due: 9, createdHoursAgo: 260, owner: YOU },
  { n: 108, list: 'backend', title: 'Expected revision in update_task', status: 'in-progress', priority: 'urgent', due: 0, start: -2, estimate: 180, createdHoursAgo: 96, owner: CLAUDE },
  { n: 109, list: 'backend', title: 'Diverging revision test', status: 'completed', priority: 'high', parent: 108, createdHoursAgo: 90 },
  { n: 110, list: 'backend', title: 'Readable conflict message in MCP', status: 'in-progress', due: 1, parent: 108, createdHoursAgo: 90, by: CODEX, owner: CODEX },
  { n: 111, list: 'backend', title: 'Document the expected revision in the contract', status: 'to-do', priority: 'none', parent: 108, createdHoursAgo: 80 },
  { n: 112, list: 'backend', title: 'Stable source of tasks imported from Obsidian', status: 'to-do', type: 'research', due: 5, createdHoursAgo: 70 },
  { n: 113, list: 'backend', title: 'Append-only activity log', status: 'completed', due: -4, estimate: 120, createdHoursAgo: 230 },
  { n: 114, list: 'backend', title: 'Token limit per tool response', status: 'to-do', priority: 'none', createdHoursAgo: 60 },
  { n: 115, list: 'backend', title: 'Postgres healthcheck in Compose', status: 'in-progress', type: 'bug', due: -1, estimate: 30, createdHoursAgo: 50, owner: CODEX },

  { n: 116, list: 'interface', title: 'Visual foundation and tokens', status: 'in-progress', priority: 'high', due: 0, start: -1, estimate: 360, createdHoursAgo: 30, owner: YOU },
  { n: 117, list: 'interface', title: 'Task side panel', status: 'review', priority: 'high', due: 1, estimate: 240, createdHoursAgo: 28, owner: YOU },
  { n: 118, list: 'interface', title: 'Drag cards between board columns', status: 'in-progress', type: 'improvement', due: 3, estimate: 180, createdHoursAgo: 26, owner: CLAUDE },
  { n: 119, list: 'interface', title: 'Inline editing in the list', status: 'to-do', due: 4, estimate: 120, createdHoursAgo: 26 },
  { n: 120, list: 'interface', title: 'Dark theme readable for hours', status: 'completed', type: 'improvement', due: -3, createdHoursAgo: 100 },
  { n: 121, list: 'interface', title: 'Command palette (Ctrl+K)', status: 'to-do', priority: 'none', type: 'improvement', createdHoursAgo: 110 },
  { n: 122, list: 'interface', title: 'Date shortcuts', status: 'to-do', priority: 'none', createdHoursAgo: 110 },
  { n: 123, list: 'interface', title: 'Agent session banner with End', status: 'review', priority: 'urgent', due: 0, estimate: 120, createdHoursAgo: 40, owner: CODEX },
  { n: 124, list: 'interface', title: 'Quota meter by type', status: 'completed', parent: 123, createdHoursAgo: 38 },
  { n: 125, list: 'interface', title: 'Confirmation before ending', status: 'to-do', priority: 'high', due: 0, parent: 123, createdHoursAgo: 38 },
  { n: 126, list: 'interface', title: 'Import Undo preview', status: 'to-do', priority: 'high', due: 2, estimate: 180, createdHoursAgo: 36, owner: YOU },
  { n: 127, list: 'interface', title: 'Focus disappears when closing the status menu', status: 'to-do', priority: 'high', type: 'bug', due: -1, estimate: 45, createdHoursAgo: 20, owner: YOU },

  { n: 128, list: 'brain', title: 'Evaluate pg_trgm for short titles', status: 'to-do', type: 'research', by: CLAUDE },
  { n: 129, list: 'brain', title: 'Golden set with 30 questions', status: 'to-do', priority: 'high', due: 6, by: CLAUDE, owner: CLAUDE },
  { n: 130, list: 'brain', title: 'Measure p95 of lexical search', status: 'to-do', by: CLAUDE },
  { n: 131, list: 'brain', title: 'Compare chunkers by passage size', status: 'to-do', priority: 'none', type: 'research', by: CLAUDE },
  { n: 132, list: 'brain', title: 'GraphReader sketch', status: 'to-do', type: 'research', by: CLAUDE },
  { n: 133, list: 'brain', title: 'Set a limit of neighbors per query', status: 'to-do', parent: 132 },
  { n: 134, list: 'brain', title: 'Weekly project summary', status: 'to-do', priority: 'none', type: 'improvement', by: CLAUDE },
  { n: 135, list: 'brain', title: 'Citations by ref, revision and passage', status: 'to-do', priority: 'high', due: 8, by: CLAUDE },

  { n: 136, list: 'ideas', title: 'Quick capture from any screen', status: 'to-do', priority: 'none', type: 'improvement', createdHoursAgo: 400 },
  { n: 137, list: 'ideas', title: 'Favorites in the sidebar', status: 'to-do', priority: 'none', type: 'improvement', createdHoursAgo: 380 },

  { n: 138, list: 'renovation', title: 'Buy paint for the office wall', status: 'to-do', due: 0, createdHoursAgo: 72 },
  { n: 139, list: 'renovation', title: 'Carpentry budget', status: 'in-progress', priority: 'high', due: -8, createdHoursAgo: 160, owner: YOU },
  { n: 140, list: 'renovation', title: "Replace the lamp's light bulb", status: 'completed', priority: 'none', due: -5, createdHoursAgo: 170 },
  { n: 141, list: 'renovation', title: 'Install shelves', status: 'to-do', due: 6, estimate: 120, by: CLAUDE },
  { n: 142, list: 'renovation', title: 'Choose an ergonomic chair', status: 'to-do', priority: 'high', type: 'research', due: 1, by: CLAUDE },

  { n: 143, list: 'routine', title: "Pay this month's bills", status: 'pending', priority: 'urgent', due: 0, createdHoursAgo: 300, owner: YOU },
  { n: 144, list: 'routine', title: 'Review the laptop backup', status: 'pending', due: -1, createdHoursAgo: 200 },
  { n: 145, list: 'routine', title: '30-minute walk', status: 'done', priority: 'none', due: -1, estimate: 30, createdHoursAgo: 30 },

  { n: 146, list: 'readings', title: 'Designing Data-Intensive Applications, chapter 7', status: 'reading', type: 'research', due: 10, createdHoursAgo: 500 },
  { n: 147, list: 'readings', title: 'Article about CRDTs and Yjs', status: 'queue', priority: 'none', type: 'research', createdHoursAgo: 480 },
  { n: 148, list: 'readings', title: 'The Elements of Typographic Style', status: 'read', priority: 'none', type: 'research', createdHoursAgo: 900 },
  { n: 149, list: 'readings', title: 'Book about hexagonal architecture', status: 'abandoned', priority: 'none', type: 'research', createdHoursAgo: 700 },
];

const TAGS: Tag[] = [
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

const TASK_TAGS: Record<number, string[]> = {
  101: ['tag-backend', 'tag-infra'],
  102: ['tag-backend'],
  103: ['tag-backend', 'tag-client'],
  104: ['tag-backend', 'tag-blocker'],
  106: ['tag-backend', 'tag-research'],
  107: ['tag-infra', 'tag-data'],
  108: ['tag-backend', 'tag-debt'],
  112: ['tag-research', 'tag-data'],
  113: ['tag-backend'],
  115: ['tag-infra', 'tag-blocker'],
  116: ['tag-frontend'],
  117: ['tag-frontend', 'tag-client'],
  118: ['tag-frontend'],
  119: ['tag-frontend', 'tag-debt'],
  121: ['tag-frontend', 'tag-no-deadline'],
  123: ['tag-frontend', 'tag-backend'],
  126: ['tag-frontend'],
  127: ['tag-frontend', 'tag-blocker'],
  129: ['tag-research', 'tag-data'],
  135: ['tag-docs', 'tag-research'],
  136: ['tag-no-deadline'],
  139: ['tag-client'],
};

const FIELD_DEFS: CustomFieldDef[] = [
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
    listIds: ['backend', 'interface'],
  },
  { id: 'field-client', name: 'Client', type: 'text', options: [], listIds: ['backend'] },
  { id: 'field-effort', name: 'Effort (points)', type: 'number', options: [], listIds: ['backend', 'interface'] },
  { id: 'field-delivery', name: 'Promised delivery', type: 'date', options: [], listIds: ['backend'] },
];

const TASK_FIELDS: Record<number, Record<string, CustomFieldData>> = {
  101: { 'field-area': 'area-backend', 'field-effort': 5 },
  102: { 'field-area': 'area-backend', 'field-effort': 3 },
  103: { 'field-area': 'area-backend', 'field-client': 'Globex SA', 'field-effort': 8 },
  104: { 'field-area': 'area-backend', 'field-client': 'Globex SA', 'field-effort': 13 },
  106: { 'field-area': 'area-data', 'field-effort': 5 },
  107: { 'field-area': 'area-infra', 'field-effort': 8 },
  108: { 'field-area': 'area-backend', 'field-effort': 8 },
  112: { 'field-area': 'area-data' },
  115: { 'field-area': 'area-infra', 'field-effort': 2 },
  116: { 'field-area': 'area-frontend', 'field-effort': 13 },
  117: { 'field-area': 'area-frontend', 'field-effort': 8 },
  118: { 'field-area': 'area-frontend', 'field-effort': 5 },
  123: { 'field-area': 'area-frontend', 'field-effort': 5 },
};

const RECURRENCE: Record<number, Recurrence> = {
  143: { rule: { kind: 'monthly' }, from: 'due' },
  144: { rule: { kind: 'weekly', weekdays: [5] }, from: 'closed' },
};

const MINUTE = 60_000;

function isoMinutesAgo(now: Date, minutes: number): string {
  return new Date(now.getTime() - minutes * MINUTE).toISOString();
}

export function taskId(n: number): string {
  return `t-${String(n)}`;
}

function statusId(listId: string, key: StatusKey): string {
  return `${listId}:${key}`;
}

export function createSeed(now: Date): AppState {
  const today = toIsoDate(now);
  const sessionStartMinutesAgo = 18;
  const sessionStarted = isoMinutesAgo(now, sessionStartMinutesAgo);
  const inSession = (minutesAfterStart: number) => isoMinutesAgo(now, sessionStartMinutesAgo - minutesAfterStart);

  const tasks: Record<string, TaskRecord> = {};
  const activity: ActivityRecord[] = [];
  let activityCounter = 0;
  const log = (entry: Omit<ActivityRecord, 'id'>) => {
    activityCounter += 1;
    activity.push({ id: `act-${String(activityCounter)}`, ...entry });
  };

  const sessionCreated: Record<number, number> = { 128: 2, 129: 3, 130: 4, 131: 5, 132: 6, 134: 8, 135: 10 };
  const pastStarted = new Date(now.getTime() - 26 * 60 * MINUTE);
  const pastCreated: Record<number, number> = { 141: 8, 142: 11 };
  const inPast = (minutesAfterStart: number) => new Date(pastStarted.getTime() + minutesAfterStart * MINUTE).toISOString();

  TASKS.forEach((seed, index) => {
    const id = taskId(seed.n);
    const createdBy = seed.by ?? YOU;
    const sessionMinute = sessionCreated[seed.n];
    const pastMinute = pastCreated[seed.n];
    const createdAt =
      sessionMinute !== undefined
        ? inSession(sessionMinute)
        : pastMinute !== undefined
          ? inPast(pastMinute)
          : isoMinutesAgo(now, (seed.createdHoursAgo ?? 24) * 60);
    tasks[id] = {
      id,
      ref: `TASK-${String(seed.n)}`,
      listId: seed.list,
      parentId: seed.parent === undefined ? null : taskId(seed.parent),
      title: seed.title,
      descriptionMd: DESCRIPTIONS[seed.n] ?? '',
      statusId: statusId(seed.list, seed.status),
      priority: seed.priority ?? 'normal',
      type: seed.type ?? 'task',
      startDate: seed.start === undefined ? null : addDays(today, seed.start),
      dueDate: seed.due === undefined ? null : addDays(today, seed.due),
      estimateMinutes: seed.estimate ?? null,
      assigneeId: seed.owner ?? null,
      position: (index + 1) * 1024,
      revision: 1,
      createdBy,
      createdAt,
      updatedBy: createdBy,
      updatedAt: createdAt,
      archived: false,
      archivedAt: null,
      archivedBy: null,
      tagIds: TASK_TAGS[seed.n] ?? [],
      fieldValues: TASK_FIELDS[seed.n] ?? {},
      recurrence: RECURRENCE[seed.n] ?? null,
      favorite: seed.n === 118,
    };
    log({
      taskId: id,
      actorId: createdBy,
      at: createdAt,
      kind: 'created',
      changes: [],
      sessionId: sessionMinute !== undefined ? SESSION_ID : pastMinute !== undefined ? PAST_SESSION_ID : null,
      relatedTaskId: null,
    });
  });

  const change = (n: number, actorId: string, at: string, changes: FieldChange[], sessionId: string | null = null) => {
    const task = tasks[taskId(n)];
    if (!task) return;
    const next: TaskRecord = { ...task, revision: task.revision + 1, updatedBy: actorId, updatedAt: at };
    for (const item of changes) {
      switch (item.field) {
        case 'statusId':
        case 'title':
        case 'descriptionMd':
          if (typeof item.after === 'string') next[item.field] = item.after;
          break;
        case 'priority':
        case 'type':
        case 'startDate':
        case 'dueDate':
        case 'estimateMinutes':
        case 'assigneeId':
        case 'position':
          break;
      }
    }
    tasks[task.id] = next;
    log({ taskId: task.id, actorId, at, kind: 'updated', changes, sessionId, relatedTaskId: null });
  };

  change(103, CODEX, isoMinutesAgo(now, 300), [
    { field: 'statusId', before: statusId('backend', 'in-progress'), after: statusId('backend', 'review') },
  ]);
  change(116, YOU, isoMinutesAgo(now, 240), [
    { field: 'statusId', before: statusId('interface', 'to-do'), after: statusId('interface', 'in-progress') },
  ]);
  change(123, CODEX, isoMinutesAgo(now, 95), [
    { field: 'statusId', before: statusId('interface', 'in-progress'), after: statusId('interface', 'review') },
  ]);

  const beforeSession108 = tasks[taskId(108)];
  if (beforeSession108) tasks[beforeSession108.id] = { ...beforeSession108, statusId: statusId('backend', 'to-do') };
  change(
    108,
    CLAUDE,
    inSession(12),
    [{ field: 'statusId', before: statusId('backend', 'to-do'), after: statusId('backend', 'in-progress') }],
    SESSION_ID,
  );
  const description106 = DESCRIPTIONS[106] ?? '';
  const agentDescription106 = `${description106}\n\nImported from the Obsidian note "Search in v0.0".`;
  change(
    106,
    CLAUDE,
    inSession(13),
    [{ field: 'descriptionMd', before: description106, after: agentDescription106 }],
    SESSION_ID,
  );

  change(106, YOU, inSession(15), [
    { field: 'descriptionMd', before: agentDescription106, after: `${agentDescription106}\n\nCheck with 20 real queries.` },
  ]);
  change(131, YOU, inSession(16), [
    { field: 'title', before: 'Compare chunkers', after: 'Compare chunkers by passage size' },
  ]);
  const parent132 = tasks[taskId(132)];
  const child133 = tasks[taskId(133)];
  if (parent132 && child133) {
    const at = inSession(17);
    tasks[child133.id] = { ...child133, createdAt: at, updatedAt: at };
    const createdEntry = activity.find((entry) => entry.taskId === child133.id && entry.kind === 'created');
    if (createdEntry) createdEntry.at = at;
    log({ taskId: parent132.id, actorId: YOU, at, kind: 'subtask-created', changes: [], sessionId: null, relatedTaskId: child133.id });
  }

  const at = (dayOffset: number, time: string) => combineDateTime(addDays(today, dayOffset), time);

  const checklists: ChecklistRecord[] = [
    {
      id: 'check-104-a',
      taskId: taskId(104),
      title: 'Fix plan',
      items: [
        { id: 'item-104-1', text: 'Reproduce with 20 parallel calls', done: true },
        { id: 'item-104-2', text: 'Lock the quota row in the transaction', done: true },
        { id: 'item-104-3', text: 'Debit and write activity in the same commit', done: false },
        { id: 'item-104-4', text: 'Cover the repeat with the same key', done: false },
        { id: 'item-104-5', text: 'Update the MCP contract', done: false },
      ],
    },
    {
      id: 'check-104-b',
      taskId: taskId(104),
      title: 'Before publishing',
      items: [
        { id: 'item-104-6', text: 'Run the integration suite', done: false },
        { id: 'item-104-7', text: 'Check the error message for the agent', done: false },
      ],
    },
    {
      id: 'check-108-a',
      taskId: taskId(108),
      title: 'Acceptance criteria',
      items: [
        { id: 'item-108-1', text: 'A diverging revision returns a conflict', done: true },
        { id: 'item-108-2', text: 'Readable message', done: false },
        { id: 'item-108-3', text: 'Nothing overwritten silently', done: false },
      ],
    },
    {
      id: 'check-116-a',
      taskId: taskId(116),
      title: 'Token review',
      items: [
        { id: 'item-116-1', text: 'Contrast of 4.5:1 in both themes', done: true },
        { id: 'item-116-2', text: 'Foundations updated', done: true },
        { id: 'item-116-3', text: 'Tokens guide updated', done: true },
        { id: 'item-116-4', text: 'Visual regression reviewed', done: false },
      ],
    },
    {
      id: 'check-139-a',
      taskId: taskId(139),
      title: 'Budgets',
      items: [
        { id: 'item-139-1', text: 'Sunrise Woodworking', done: true },
        { id: 'item-139-2', text: 'Pires Custom Furniture', done: false },
        { id: 'item-139-3', text: 'Neighborhood Workshop', done: false },
      ],
    },
  ];

  const comments: CommentRecord[] = [
    {
      id: 'com-1',
      taskId: taskId(104),
      authorId: CODEX,
      at: isoMinutesAgo(now, 26 * 60),
      bodyMd: 'I could reproduce it. With 20 calls, three debit the same unit.',
      editedAt: null,
      sessionId: null,
    },
    {
      id: 'com-2',
      taskId: taskId(104),
      authorId: YOU,
      at: isoMinutesAgo(now, 5 * 60),
      bodyMd: "Good. This blocks **TASK-103**: without the right quota, idempotency doesn't hold. Prioritize today.",
      editedAt: null,
      sessionId: null,
    },
    {
      id: 'com-3',
      taskId: taskId(108),
      authorId: CLAUDE,
      at: inSession(12),
      bodyMd: [
        'I updated the status after reading the Obsidian note. What was agreed:',
        '',
        '- a conflict returns the current revision',
        '- the message says who changed it and what',
      ].join('\n'),
      editedAt: null,
      sessionId: SESSION_ID,
    },
    {
      id: 'com-4',
      taskId: taskId(116),
      authorId: YOU,
      at: isoMinutesAgo(now, 90),
      bodyMd: "Only the visual regression is left. After that, I'll close it.",
      editedAt: isoMinutesAgo(now, 80),
      sessionId: null,
    },
  ];

  const reminders: ReminderRecord[] = [
    { id: 'rem-1', taskId: taskId(126), trigger: { kind: 'before-due', daysBefore: 1, time: '09:00' }, state: 'scheduled', sentAt: null, error: null, firedFor: null },
    { id: 'rem-2', taskId: taskId(107), trigger: { kind: 'before-due', daysBefore: 7, time: '09:00' }, state: 'scheduled', sentAt: null, error: null, firedFor: null },
    { id: 'rem-3', taskId: taskId(123), trigger: { kind: 'before-due', daysBefore: 0, time: '09:00' }, state: 'sent', sentAt: at(0, '09:00'), error: null, firedFor: at(0, '09:00') },
    { id: 'rem-4', taskId: taskId(116), trigger: { kind: 'at', at: at(0, '08:00') }, state: 'recovered', sentAt: at(0, '09:12'), error: null, firedFor: at(0, '08:00') },
    { id: 'rem-5', taskId: taskId(139), trigger: { kind: 'before-due', daysBefore: 1, time: '09:00' }, state: 'recovered', sentAt: at(-3, '09:12'), error: null, firedFor: at(-4, '09:00') },
    {
      id: 'rem-6',
      taskId: taskId(104),
      trigger: { kind: 'at', at: at(-1, '18:00') },
      state: 'failed',
      sentAt: null,
      error: "The send failed three times: the notification service didn't respond.",
      firedFor: at(-1, '18:00'),
    },
    { id: 'rem-7', taskId: taskId(127), trigger: { kind: 'at', at: at(-2, '10:00') }, state: 'sent', sentAt: at(-2, '10:00'), error: null, firedFor: at(-2, '10:00') },
  ];

  const notifications: NotificationRecord[] = [
    { id: 'not-4', taskId: taskId(123), fireAt: at(0, '09:00'), sentAt: at(0, '09:00'), recovered: false, read: false },
    { id: 'not-3', taskId: taskId(116), fireAt: at(0, '08:00'), sentAt: at(0, '09:12'), recovered: true, read: false },
    { id: 'not-2', taskId: taskId(139), fireAt: at(-4, '09:00'), sentAt: at(-3, '09:12'), recovered: true, read: false },
    { id: 'not-1', taskId: taskId(127), fireAt: at(-2, '10:00'), sentAt: at(-2, '10:00'), recovered: false, read: true },
  ];

  const SCRIPT_RUNS: PeriodWriteTotal[][] = [
    [{ operation: 'create_task', count: 12 }, { operation: 'add_tag', count: 4 }],
    [{ operation: 'create_task', count: 5 }, { operation: 'add_comment', count: 1 }],
    [{ operation: 'update_task', count: 7 }],
    [{ operation: 'create_task', count: 1 }],
    [{ operation: 'create_doc', count: 2 }, { operation: 'append_to_doc', count: 3 }],
    [{ operation: 'create_folder', count: 1 }, { operation: 'create_list', count: 2 }, { operation: 'create_task', count: 9 }],
    [],
  ];
  const scriptSessions: SessionRecord[] = Array.from({ length: 24 }, (_, index) => {
    const started = new Date(now.getTime() - 39 * 24 * 60 * MINUTE + index * 8 * 60 * MINUTE);
    return {
      id: `script-session-${String(index + 1).padStart(2, '0')}`,
      name: 'Import script',
      connectionId: 'tok-script',
      agentId: SCRIPT,
      authorizedBy: YOU,
      state: 'closed',
      startedAt: started.toISOString(),
      lastWriteAt: new Date(started.getTime() + 12 * MINUTE).toISOString(),
      endedAt: new Date(started.getTime() + 42 * MINUTE).toISOString(),
      undone: false,
      writes: SCRIPT_RUNS[index % SCRIPT_RUNS.length] ?? [],
    };
  });

  const sessions: SessionRecord[] = [
    {
      id: SESSION_ID,
      name: 'Claude Code on the laptop',
      connectionId: CONNECTION_ID,
      agentId: CLAUDE,
      authorizedBy: YOU,
      state: 'open',
      startedAt: sessionStarted,
      lastWriteAt: inSession(10),
      endedAt: null,
      undone: false,
    },
    {
      id: PAST_SESSION_ID,
      name: 'Claude Code on the laptop',
      connectionId: CONNECTION_ID,
      agentId: CLAUDE,
      authorizedBy: YOU,
      state: 'closed',
      startedAt: pastStarted.toISOString(),
      lastWriteAt: inPast(11),
      endedAt: new Date(pastStarted.getTime() + 41 * MINUTE).toISOString(),
      undone: false,
    },
    ...scriptSessions,
  ];

  const scheduledEdits: ScheduledEdit[] = [
    {
      taskId: taskId(104),
      actorId: CODEX,
      changes: {
        statusId: statusId('backend', 'in-progress'),
        descriptionMd: `${DESCRIPTIONS[104] ?? ''}\n\nCodex: I reproduced the problem with 20 parallel calls.`,
      },
    },
  ];

  const baseOptions: ListViewOptions = {
    sort: 'manual',
    groupBy: 'status',
    columns: [],
    priorities: [],
    types: [],
    showClosed: true,
    tagIds: [],
    cardFieldIds: [],
    query: '',
    filter: null,
  };
  const backendOptions: ListViewOptions = { ...baseOptions, columns: defaultColumnsFor(FIELD_DEFS.filter((field) => field.listIds.includes('backend'))) };
  const interfaceOptions: ListViewOptions = { ...baseOptions, columns: defaultColumnsFor(FIELD_DEFS.filter((field) => field.listIds.includes('interface'))) };

  const plans = createPlans({
    tasks,
    lists,
    tags: TAGS,
    actors,
    now,
    locationOf: (listId) => {
      const list = lists.find((item) => item.id === listId);
      const space = spaces.find((item) => item.id === list?.spaceId);
      const path = folderPath(folders, list?.folderId ?? null).map((folder) => folder.name);
      return [space?.name, ...path, list?.name].filter((part): part is string => part !== undefined).join(' › ');
    },
  });

  return {
    currentActorId: YOU,
    actors,
    spaces,
    folders,
    lists,
    tasks,
    activity,
    sessions,
    bannerSessionId: SESSION_ID,
    sessionHidden: false,
    createdContainers: [{ kind: 'list', id: 'brain', sessionId: SESSION_ID, at: inSession(1) }],
    tokens: [
      {
        id: CONNECTION_ID,
        name: 'Claude Code on the laptop',
        agentId: CLAUDE,
        createdBy: YOU,
        scopes: ['tasks:write', 'attachments:write', 'docs:write', 'docs:archive', 'structure:write'],
        places: [{ kind: 'workspace' }],
        createdAt: isoMinutesAgo(now, 15 * 24 * 60),
        lastUsedAt: isoMinutesAgo(now, 4),
        expiresAt: new Date(now.getTime() + 75 * 24 * 60 * MINUTE).toISOString(),
        revokedAt: null,
      },
      {
        id: 'tok-codex',
        name: 'Codex in the physalis repository',
        agentId: CODEX,
        createdBy: YOU,
        scopes: [],
        places: [
          { kind: 'space', id: 'sp-physalis' },
          { kind: 'space', id: 'sp-personal' },
        ],
        createdAt: isoMinutesAgo(now, 7 * 24 * 60),
        lastUsedAt: isoMinutesAgo(now, 20 * 60),
        expiresAt: new Date(now.getTime() + 23 * 24 * 60 * MINUTE).toISOString(),
        revokedAt: null,
      },
      {
        id: 'tok-openbot',
        name: 'OpenBot in the living room',
        agentId: OPENBOT,
        createdBy: YOU,
        scopes: ['tasks:write', 'docs:write'],
        places: [{ kind: 'space', id: 'sp-personal' }],
        createdAt: isoMinutesAgo(now, 3 * 24 * 60),
        lastUsedAt: isoMinutesAgo(now, 2 * 60),
        expiresAt: null,
        revokedAt: null,
      },
      {
        id: 'tok-script',
        name: 'Import script',
        agentId: SCRIPT,
        createdBy: YOU,
        scopes: ['tasks:write'],
        places: [{ kind: 'workspace' }],
        createdAt: isoMinutesAgo(now, 40 * 24 * 60),
        lastUsedAt: isoMinutesAgo(now, 30 * 24 * 60),
        expiresAt: new Date(now.getTime() + 50 * 24 * 60 * MINUTE).toISOString(),
        revokedAt: isoMinutesAgo(now, 28 * 24 * 60),
      },
    ],
    account: { name: 'John Doe', email: 'john@example.com', password: PROTOTYPE_PASSWORD, workspace: 'Physalis', timeZone: 'America/Sao_Paulo' },
    failedSignIns: 0,
    recent: [],
    listPages: {},
    scheduledEdits,
    savedViews: {
      backend: [
        { id: 'board', name: 'Board', kind: 'board', builtIn: true, options: { ...backendOptions, cardFieldIds: ['field-area', 'field-effort'] } },
        { id: 'list', name: 'List', kind: 'list', builtIn: true, options: backendOptions },
        {
          id: 'view-high-by-area',
          name: 'High priority by area',
          kind: 'list',
          builtIn: false,
          options: {
            ...backendOptions,
            groupBy: 'field:field-area',
            priorities: ['urgent', 'high'],
            columns: ['priority', 'due', 'assignee', 'field:field-area', 'field:field-effort'],
          },
        },
      ],
      interface: [
        { id: 'board', name: 'Board', kind: 'board', builtIn: true, options: { ...interfaceOptions, cardFieldIds: ['field-area'] } },
        { id: 'list', name: 'List', kind: 'list', builtIn: true, options: interfaceOptions },
      ],
    },
    viewDrafts: {},
    plans,
    tags: TAGS,
    fieldDefs: FIELD_DEFS,
    checklists,
    comments,
    reminders,
    notifications,
    favoriteListIds: ['backend'],
    docs: createDocs(now),
    archivedDocs: createArchivedDocs(now),
    trashedDocs: createTrashedDocs(now),
    attachments: createAttachments(now),
    links: createLinks(),
    docLinks: createDocLinks(now),
    pullRequests: createPullRequests(now),
    github: createGithub(now),
    obsidianImport: createObsidianImport(now),
    simulation: {
      slow: false,
      degradedSearch: false,
      listError: false,
      loadMoreError: false,
      uploadFails: false,
      aiError: false,
      agentEditsDocs: false,
    },
    today,
    now: now.toISOString(),
    nextRef: 150,
    nextId: 1,
  };
}
