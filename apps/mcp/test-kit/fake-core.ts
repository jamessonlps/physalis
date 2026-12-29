import {
  ActorId,
  DocOutput,
  HierarchyOutput,
  ListAiPoliciesOutput,
  ConnectionAuth,
  notFound,
  PlanOutput,
  DocSearchHit,
  type SearchHit,
  type TaskSearchHit,
  type SearchInput,
  type SearchPage,
  type TaskSearchResult,
  TaskOutput,
  TaskSummary,
  WorkspaceId,
} from '@physalis/contracts';
import { DomainFailure, type Core } from '@physalis/core';

export const WORKSPACE_ID = WorkspaceId.parse('019a0000-0000-7000-8000-000000001001');
export const AGENT_ACTOR_ID = ActorId.parse('019a0000-0000-7000-8000-000000001003');
export const MCP_TOKEN_ID = '019a0000-0000-7000-8000-000000001301';
export const MCP_TOKEN_TEXT = `psp_${'k'.repeat(43)}`;
export const OTHER_TOKEN_TEXT = `psp_${'m'.repeat(43)}`;
export const MCP_OAUTH_TOKEN_TEXT = `psa_${'o'.repeat(43)}`;
export const MCP_OAUTH_RESOURCE = 'http://127.0.0.1:3001/mcp';
export const OTHER_TOKEN_ID = '019a0000-0000-7000-8000-000000001302';

export const SPACE_ID = '019a0000-0000-7000-8000-000000001010';
export const FOLDER_ID = '019a0000-0000-7000-8000-000000001020';
export const LIST_IN_FOLDER_ID = '019a0000-0000-7000-8000-000000001100';
export const LIST_IN_SPACE_ID = '019a0000-0000-7000-8000-000000001101';
export const OTHER_SPACE_ID = '019a0000-0000-7000-8000-000000001011';
export const OTHER_LIST_ID = '019a0000-0000-7000-8000-000000001102';
export const STATUS_ID = '019a0000-0000-7000-8000-000000001201';

export const AUTH = ConnectionAuth.parse({ workspaceId: WORKSPACE_ID, actorId: AGENT_ACTOR_ID, connectionId: MCP_TOKEN_ID });

export function authOf(connectionId: string): ConnectionAuth {
  return ConnectionAuth.parse({ ...AUTH, connectionId });
}

const TASK_ID = '019a0000-0000-7000-8000-000000002001';

export const TASK = TaskOutput.parse({
  id: TASK_ID,
  workspaceId: WORKSPACE_ID,
  ref: 'TASK-1',
  title: 'Review the launch action',
  descriptionMd: 'Check **the script** with the team.',
  listId: LIST_IN_FOLDER_ID,
  parentTaskId: null,
  statusId: STATUS_ID,
  taskType: 'task',
  priority: 'high',
  startDate: null,
  dueDate: '2026-11-20',
  assigneeActorId: null,
  estimateMinutes: 30,
  position: 'a0',
  revision: 3,
  authorActorId: AGENT_ACTOR_ID,
  updatedByActorId: AGENT_ACTOR_ID,
  createdAt: '2026-11-06T12:00:00.000Z',
  updatedAt: '2026-11-07T12:00:00.000Z',
  archivedAt: null,
});

export function localOnlyPolicies(spaceId: string): ListAiPoliciesOutput {
  return ListAiPoliciesOutput.parse({ spaces: [{ spaceId, name: 'Marketing', aiPolicy: 'local_only' }] });
}

export const DOC_ID = '019a0000-0000-7000-8000-000000006001';

export function docOutput(overrides: Record<string, unknown> = {}): DocOutput {
  return DocOutput.parse({
    id: DOC_ID,
    ref: 'DOC-7',
    title: 'Launch plan',
    location: { kind: 'list', id: LIST_IN_FOLDER_ID },
    excerpt: 'Plan',
    wordCount: 4,
    revision: 3,
    updatedAt: '2026-11-07T12:00:00.000Z',
    updatedByActorId: AGENT_ACTOR_ID,
    agentEditors: [],
    contentMd: '# Plan\n\nLaunch on Tuesday.',
    createdAt: '2026-11-06T12:00:00.000Z',
    createdByActorId: AGENT_ACTOR_ID,
    ...overrides,
  });
}

export const PLAN_ID = '019a0000-0000-7000-8000-000000007001';
export const PLAN_SESSION_ID = '019a0000-0000-7000-8000-000000007002';

export const planTaskId = (n: number): string => `019a0000-0000-7000-8000-0000000072${String(n).padStart(2, '0')}`;

export const planTaskTitle = (n: number, padding = 0): string => `Task of the plan ${String(n)}${'x'.repeat(padding)}`;

export function planOutput(options: { kind?: 'archive' | 'move' | 'bulk_update'; count?: number; toListId?: string; padding?: number } = {}, overrides: Record<string, unknown> = {}): PlanOutput {
  const { kind = 'archive', count = 2, toListId = LIST_IN_SPACE_ID, padding = 0 } = options;
  const numbers = Array.from({ length: count }, (_, index) => index + 1);
  const operation = (n: number) => {
    const base = { taskId: planTaskId(n), expectedRevision: 3, subtaskCount: 0 };
    if (kind === 'archive') return { kind, ...base };
    if (kind === 'move') {
      return { kind, ...base, fromListId: LIST_IN_FOLDER_ID, toListId, fromStatusId: STATUS_ID, toStatusId: STATUS_ID };
    }
    return { kind: 'update', ...base, changes: { priority: 'high' }, before: { priority: null } };
  };
  return PlanOutput.parse({
    id: PLAN_ID,
    title: 'Organize the script',
    kind,
    session: { id: PLAN_SESSION_ID, name: 'Organize' },
    agentActorId: AGENT_ACTOR_ID,
    createdAt: '2026-11-08T12:00:00.000Z',
    expiresAt: '2026-11-08T12:15:00.000Z',
    state: 'pending',
    hash: 'a'.repeat(64),
    operations: numbers.map(operation),
    labels: {
      tasks: Object.fromEntries(numbers.map((n) => [planTaskId(n), { ref: `TASK-${String(n)}`, title: planTaskTitle(n, padding) }])),
      lists: {},
      statuses: {},
      actors: {},
      tags: {},
      fields: {},
      options: {},
    },
    decidedByActorId: null,
    decidedAt: null,
    outcome: null,
    ...overrides,
  });
}

export function summary(n: number, overrides: Record<string, unknown> = {}, padding = 0): TaskSummary {
  return TaskSummary.parse({
    id: `019a0000-0000-7000-8000-0000000030${String(n).padStart(2, '0')}`,
    ref: `TASK-${String(n)}`,
    title: `Task ${String(n)}${'x'.repeat(padding)}`,
    listId: LIST_IN_FOLDER_ID,
    parentTaskId: null,
    statusId: STATUS_ID,
    statusGroup: 'not_started',
    priority: null,
    taskType: 'task',
    startDate: null,
    dueDate: null,
    assigneeActorId: null,
    estimateMinutes: null,
    position: `a${String(n)}`,
    revision: 1,
    updatedByActorId: AGENT_ACTOR_ID,
    updatedAt: '2026-11-06T12:00:00.000Z',
    subtasks: { total: 0, closed: 0 },
    tags: [],
    checklist: { total: 0, closed: 0 },
    fields: {},
    blockedBy: 0,
    blocking: 0,
    ...overrides,
  });
}

export function hit(n: number, listId: string = LIST_IN_FOLDER_ID): TaskSearchResult {
  const task = summary(n, { listId });
  return {
    id: task.id,
    ref: task.ref,
    title: task.title,
    listId: task.listId,
    statusId: task.statusId,
    parentTaskId: task.parentTaskId,
    statusGroup: task.statusGroup,
    priority: task.priority,
    taskType: task.taskType,
    startDate: task.startDate,
    dueDate: task.dueDate,
    assigneeActorId: task.assigneeActorId,
    estimateMinutes: task.estimateMinutes,
    revision: task.revision,
    updatedByActorId: task.updatedByActorId,
    updatedAt: task.updatedAt,
    subtasks: task.subtasks,
    tags: task.tags,
    checklist: task.checklist,
    fields: task.fields,
    blockedBy: task.blockedBy,
    blocking: task.blocking,
    score: 1 / n,
    snippet: null,
  };
}

export function taskHit(n: number, listId: string = LIST_IN_FOLDER_ID): TaskSearchHit {
  return { ...hit(n, listId), kind: 'task', matched: ['lexical'] };
}

export function docHit(n: number): SearchHit {
  return DocSearchHit.parse({
    kind: 'doc',
    id: `019a0000-0000-7000-8000-${String(900_000 + n).padStart(12, '0')}`,
    ref: `DOC-${String(n)}`,
    title: `Doc ${String(n)}`,
    location: { kind: 'folder', id: FOLDER_ID },
    revision: 1,
    updatedAt: '2026-11-19T10:00:00.000Z',
    score: 1 / (60 + n),
    matched: ['semantic'],
    snippet: [{ text: 'The start of the body…', match: false }],
  });
}

export const EMPTY_SEARCH: SearchPage = { items: [], nextCursor: null, degraded: false, layers: ['lexical'] };

export interface SearchCall {
  readonly input: SearchInput;
  readonly argumentCount: number;
}

export function pagedSearch(
  items: readonly SearchHit[],
  page: Partial<Pick<SearchPage, 'degraded' | 'layers'>> = {},
  calls: SearchCall[] = [],
): Core['search'] {
  return (...args) => {
    const [, input] = args;
    calls.push({ input, argumentCount: args.length });
    const offset = input.cursor === undefined || input.cursor === null ? 0 : Number(input.cursor.slice(1));
    const limit = input.limit ?? 20;
    const slice = items.slice(offset, offset + limit);
    const next = offset + slice.length;
    return Promise.resolve({ ...EMPTY_SEARCH, ...page, items: slice, nextCursor: next < items.length ? `p${String(next)}` : null });
  };
}

export const LIST_STATUSES = [
  { id: STATUS_ID, name: 'To do', color: 'gray', group: 'not_started', isDefault: true },
  { id: '019a0000-0000-7000-8000-000000001202', name: 'In progress', color: 'blue', group: 'active', isDefault: true },
  { id: '019a0000-0000-7000-8000-000000001203', name: 'Done', color: 'green', group: 'closed', isDefault: true },
] as const;

const hierarchyList = (id: string, name: string, statuses: readonly Record<string, string | boolean>[] = []) => ({ id, name, openCount: 0, statuses, docs: [] });

export const HIERARCHY = HierarchyOutput.parse({
  spaces: [
    {
      id: SPACE_ID,
      name: 'Marketing',
      folders: [{ id: FOLDER_ID, name: 'Releases', folders: [], lists: [hierarchyList(LIST_IN_FOLDER_ID, 'Scripts', LIST_STATUSES)], docs: [] }],
      lists: [hierarchyList(LIST_IN_SPACE_ID, 'Ideas')],
      docs: [],
    },
    { id: OTHER_SPACE_ID, name: 'Finance', folders: [], lists: [hierarchyList(OTHER_LIST_ID, 'Accounts')], docs: [] },
  ],
});

type HierarchyFolderNode = HierarchyOutput['spaces'][number]['folders'][number];

const listsOfFolder = (folder: HierarchyFolderNode): HierarchyFolderNode['lists'] => [...folder.lists, ...folder.folders.flatMap(listsOfFolder)];

const listsOfSpace = (space: HierarchyOutput['spaces'][number]) => [...space.lists, ...space.folders.flatMap(listsOfFolder)];

const listStatusesOfHierarchy: Core['getListStatuses'] = (_context, listId) => {
  const list = HIERARCHY.spaces.flatMap(listsOfSpace).find((candidate) => candidate.id === listId);
  if (list === undefined) return Promise.reject(new DomainFailure(notFound('list')));
  return Promise.resolve(list.statuses.map(({ id, name, group }) => ({ id, name, group })));
};

const unexpected = (name: string) => () => Promise.reject(new Error(`the core should not have been called: ${name}`));

export const NO_SCOPE_READS: Pick<Core, 'getHierarchy' | 'getAiPolicies'> = {
  getHierarchy: unexpected('getHierarchy'),
  getAiPolicies: unexpected('getAiPolicies'),
};

export function resolvingRefs(tasks: readonly TaskOutput[], calls: (readonly string[])[] = []): Core['resolveTaskRefs'] {
  return (_context, refs) => {
    calls.push(refs);
    const found = refs.map((ref) => tasks.find((task) => task.id === ref || task.ref === ref));
    const resolved = found.flatMap((task) => (task === undefined ? [] : [{ id: task.id, ref: task.ref }]));
    return resolved.length === refs.length ? Promise.resolve(resolved) : Promise.reject(new DomainFailure(notFound('task')));
  };
}

export function createFakeCore(overrides: Partial<Core> = {}): Core {
  return {
    login: unexpected('login'),
    authenticate: unexpected('authenticate'),
    logout: unexpected('logout'),
    setPassword: unexpected('setPassword'),
    listWorkspaces: unexpected('listWorkspaces'),
    resolveActor: unexpected('resolveActor'),
    createSpace: unexpected('createSpace'),
    createFolder: unexpected('createFolder'),
    createList: unexpected('createList'),
    createTask: unexpected('createTask'),
    updateTask: unexpected('updateTask'),
    reorderTask: unexpected('reorderTask'),
    getTask: unexpected('getTask'),
    resolveTaskRefs: unexpected('resolveTaskRefs'),
    listTaskTags: unexpected('listTaskTags'),
    searchTasks: unexpected('searchTasks'),
    search: unexpected('search'),
    getHierarchy: unexpected('getHierarchy'),
    getListStatuses: listStatusesOfHierarchy,
    listTasks: unexpected('listTasks'),
    listSubtasks: unexpected('listSubtasks'),
    listTaskActivity: unexpected('listTaskActivity'),
    getMyWork: unexpected('getMyWork'),
    findTasks: unexpected('findTasks'),
    createConnection: unexpected('createConnection'),
    listConnections: unexpected('listConnections'),
    getConnection: unexpected('getConnection'),
    updateConnection: unexpected('updateConnection'),
    revokeConnection: unexpected('revokeConnection'),
    authenticateMcpToken: (token) => Promise.resolve(token === MCP_TOKEN_TEXT ? AUTH : null),
    authenticateOauthAccessToken: (token, resource) => Promise.resolve(token === MCP_OAUTH_TOKEN_TEXT && resource === MCP_OAUTH_RESOURCE ? AUTH : null),
    registerOauthClient: unexpected('registerOauthClient'),
    findOauthClient: unexpected('findOauthClient'),
    storeOauthMetadataClient: unexpected('storeOauthMetadataClient'),
    createOauthRequest: unexpected('createOauthRequest'),
    getOauthRequest: unexpected('getOauthRequest'),
    approveOauthRequest: unexpected('approveOauthRequest'),
    denyOauthRequest: unexpected('denyOauthRequest'),
    exchangeOauthCode: unexpected('exchangeOauthCode'),
    refreshOauthTokens: unexpected('refreshOauthTokens'),
    revokeOauthToken: unexpected('revokeOauthToken'),
    listWorkPeriods: unexpected('listWorkPeriods'),
    getWorkPeriod: unexpected('getWorkPeriod'),
    previewUndoAgentSession: unexpected('previewUndoAgentSession'),
    undoAgentSession: unexpected('undoAgentSession'),
    addAgentComment: unexpected('addAgentComment'),
    agentSetTaskTags: unexpected('agentSetTaskTags'),
    agentSetTaskFields: unexpected('agentSetTaskFields'),
    agentUpdateChecklist: unexpected('agentUpdateChecklist'),
    agentSetTaskParent: unexpected('agentSetTaskParent'),
    agentLinkTasks: unexpected('agentLinkTasks'),
    agentUnlinkTasks: unexpected('agentUnlinkTasks'),
    agentLinkDoc: unexpected('agentLinkDoc'),
    agentUnlinkDoc: unexpected('agentUnlinkDoc'),
    agentSetTaskRecurrence: unexpected('agentSetTaskRecurrence'),
    agentAddReminder: unexpected('agentAddReminder'),
    agentRemoveReminder: unexpected('agentRemoveReminder'),
    agentAttachFile: unexpected('agentAttachFile'),
    agentDetachFile: unexpected('agentDetachFile'),
    agentUploadAttachment: unexpected('agentUploadAttachment'),
    agentBeginUpload: unexpected('agentBeginUpload'),
    agentUploadByTicket: unexpected('agentUploadByTicket'),
    agentBeginDownload: unexpected('agentBeginDownload'),
    agentDownloadByTicket: unexpected('agentDownloadByTicket'),
    agentReadFileText: unexpected('agentReadFileText'),
    agentRenameSpace: unexpected('agentRenameSpace'),
    agentRenameFolder: unexpected('agentRenameFolder'),
    agentRenameList: unexpected('agentRenameList'),
    agentRenameDoc: unexpected('agentRenameDoc'),
    agentArchiveDoc: unexpected('agentArchiveDoc'),
    agentDeleteDoc: unexpected('agentDeleteDoc'),
    agentRestoreDoc: unexpected('agentRestoreDoc'),
    agentRestoreDocFromTrash: unexpected('agentRestoreDocFromTrash'),
    agentReorderSpace: unexpected('agentReorderSpace'),
    agentMoveFolder: unexpected('agentMoveFolder'),
    agentMoveList: unexpected('agentMoveList'),
    agentMoveDoc: unexpected('agentMoveDoc'),
    createAgentDoc: unexpected('createAgentDoc'),
    appendToDoc: unexpected('appendToDoc'),
    editDoc: unexpected('editDoc'),
    beginImport: unexpected('beginImport'),
    recordImportNote: unexpected('recordImportNote'),
    finishImport: unexpected('finishImport'),
    proposePlan: unexpected('proposePlan'),
    getPlan: unexpected('getPlan'),
    expandContext: unexpected('expandContext'),
    listItemReferences: unexpected('listItemReferences'),
    listTaskDocs: () => Promise.resolve({ itemId: TASK.id, items: [], total: 0, nextCursor: null }),
    listDocReferences: () => Promise.resolve({ itemId: DOC_ID, items: [], total: 0, nextCursor: null }),
    listMentionCandidates: unexpected('listMentionCandidates'),
    getTaskContentSummary: () => Promise.resolve({ checklists: [], fields: [], comments: { total: 0, latest: [] } }),
    listTaskLinks: () => Promise.resolve({ taskId: TASK.id, items: [] }),
    listItemAttachments: () => Promise.resolve({ items: [] }),
    getTaskRecurrence: () => Promise.resolve({ taskId: TASK.id, recurrence: null }),
    listTaskReminderSummaries: () => Promise.resolve([]),
    getDoc: unexpected('getDoc'),
    getAiPolicies: unexpected('getAiPolicies'),
    readAgentSessionView: unexpected('readAgentSessionView'),
    listHierarchyInScope: unexpected('listHierarchyInScope'),
    getListPath: unexpected('getListPath'),
    listMcpActors: unexpected('listMcpActors'),
    listTags: unexpected('listTags'),
    listFields: unexpected('listFields'),
    listDocs: unexpected('listDocs'),
    listDocsInState: unexpected('listDocsInState'),
    listComments: unexpected('listComments'),
    listDocVersions: unexpected('listDocVersions'),
    readDocVersion: unexpected('readDocVersion'),
    ...overrides,
  };
}
