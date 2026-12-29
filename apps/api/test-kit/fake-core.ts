import {
  DEFAULT_BRAIN_ABILITIES,
  type ActivityEntry,
  type AiWorkspaceConfig,
  AuthUser,
  ConnectionSummary,
  TaskOutput,
  WorkPeriodOutput,
  TaskSearchResult,
  TaskSummary,
  UserId,
  WorkspaceId,
  ActorId,
  type WorkspaceSummary,
} from '@physalis/contracts';
import { createAiRuntimeResolver, readAiEnv, type AiEnv, type AiRuntime, type AiRuntimeResolver } from '@physalis/ai';
import { blockedSeconds, registerFailure, type ApiCore, type AuthThrottle, type ThrottleState } from '@physalis/core';
import { createLogger } from '@physalis/telemetry';
import { createApp } from '../src/app.ts';
import type { BackupFolderBrowser, AppConfig, AppDeps, ClientMetadataFetcher, Clock } from '../src/platform/deps.ts';

export const USER = AuthUser.parse({ id: '019a0000-0000-7000-8000-000000000001', email: 'dev@physalis.local', timezone: 'America/Sao_Paulo', locale: 'en' });
export const WORKSPACE_ID = WorkspaceId.parse('019a0000-0000-7000-8000-000000001001');
export const ACTOR_ID = ActorId.parse('019a0000-0000-7000-8000-000000001002');
export const OTHER_WORKSPACE_ID = WorkspaceId.parse('019a0000-0000-7000-8000-000000002001');
export const TOKEN = 'T'.repeat(43);
export const WORKSPACES: WorkspaceSummary[] = [{ id: WORKSPACE_ID, name: 'Aurora Studio', role: 'owner', actor: { id: ACTOR_ID, name: 'Dev' } }];
export const TASK = TaskOutput.parse({
  id: '019a0000-0000-7000-8000-000000001201',
  workspaceId: WORKSPACE_ID,
  ref: 'TASK-1',
  title: 'Review the launch action',
  descriptionMd: '',
  listId: '019a0000-0000-7000-8000-000000001100',
  parentTaskId: null,
  statusId: '019a0000-0000-7000-8000-000000001101',
  taskType: 'task',
  priority: null,
  startDate: null,
  dueDate: null,
  assigneeActorId: null,
  estimateMinutes: null,
  position: 'a0',
  revision: 1,
  authorActorId: ACTOR_ID,
  updatedByActorId: ACTOR_ID,
  createdAt: '2026-11-06T12:00:00.000Z',
  updatedAt: '2026-11-06T12:00:00.000Z',
  archivedAt: null,
});

export const SEARCH_HIT = TaskSearchResult.parse({
  id: TASK.id,
  ref: TASK.ref,
  title: TASK.title,
  listId: TASK.listId,
  statusId: TASK.statusId,
  parentTaskId: null,
  statusGroup: 'not_started',
  priority: null,
  taskType: 'task',
  startDate: null,
  dueDate: null,
  assigneeActorId: null,
  estimateMinutes: null,
  revision: 1,
  updatedByActorId: ACTOR_ID,
  updatedAt: TASK.updatedAt,
  subtasks: { total: 0, closed: 0 },
  tags: [],
  checklist: { total: 0, closed: 0 },
  fields: {},
  blockedBy: 0,
  blocking: 0,
  score: 0.5,
  snippet: null,
});

export const SUMMARY = TaskSummary.parse({
  id: TASK.id,
  ref: TASK.ref,
  title: TASK.title,
  listId: TASK.listId,
  parentTaskId: null,
  statusId: TASK.statusId,
  statusGroup: 'not_started',
  priority: null,
  taskType: 'task',
  startDate: null,
  dueDate: null,
  assigneeActorId: null,
  estimateMinutes: null,
  position: 'a0',
  revision: 1,
  updatedByActorId: ACTOR_ID,
  updatedAt: '2026-11-06T12:00:00.000Z',
  subtasks: { total: 0, closed: 0 },
  tags: [],
  checklist: { total: 0, closed: 0 },
  fields: {},
  blockedBy: 0,
  blocking: 0,
});

export const AGENT_ACTOR = { id: '019a0000-0000-7000-8000-000000001003', name: 'Claude Code' } as const;
export const MCP_TOKEN_TEXT = `psp_${'k'.repeat(43)}`;
export const CONNECTION = ConnectionSummary.parse({
  id: '019a0000-0000-7000-8000-000000001301',
  name: 'Claude Code',
  kind: 'token',
  client: null,
  agent: AGENT_ACTOR,
  createdBy: { id: '019a0000-0000-7000-8000-000000001002', name: 'Dev' },
  scopes: ['tasks:write'],
  places: [{ kind: 'workspace', path: [] }],
  createdAt: '2026-11-06T12:00:00.000Z',
  lastUsedAt: null,
  expiresAt: null,
  revokedAt: null,
  openPeriod: null,
});
export const WORK_PERIOD = WorkPeriodOutput.parse({
  id: '019a0000-0000-7000-8000-000000001401',
  connectionId: '019a0000-0000-7000-8000-000000001301',
  name: 'Claude Code',
  agent: AGENT_ACTOR,
  authorizedByUserId: USER.id,
  state: 'open',
  startedAt: '2026-11-06T12:00:00.000Z',
  lastWriteAt: '2026-11-06T12:10:00.000Z',
  endedAt: null,
  totals: [{ operation: 'create_task', count: 2 }],
});

export const DOWNLOAD_TICKET = 'Tk3_download-ticket-for-tests-0123456789abc';

const unexpected = (name: string) => () => Promise.reject(new Error(`the core should not have been called: ${name}`));

export function memoryThrottle(): AuthThrottle {
  const rows = new Map<string, ThrottleState>();
  const id = (scope: string, key: string) => `${scope}\u0000${key}`;
  return {
    blockedFor: (scope, key, now) => Promise.resolve(blockedSeconds(rows.get(id(scope, key)) ?? null, now)),
    fail: (scope, key, now) => {
      const next = registerFailure(rows.get(id(scope, key)) ?? null, now);
      rows.set(id(scope, key), next.state);
      return Promise.resolve(next.blocked);
    },
    clear: (scope, key) => {
      rows.delete(id(scope, key));
      return Promise.resolve();
    },
  };
}

export function createFakeCore(overrides: Partial<ApiCore> = {}): ApiCore {
  return {
    ping: unexpected('ping'),
    createAccount: unexpected('createAccount'),
    login: unexpected('login'),
    authenticate: (token) => Promise.resolve(token === TOKEN ? USER : null),
    logout: unexpected('logout'),
    setPassword: unexpected('setPassword'),
    throttle: memoryThrottle(),
    changePassword: unexpected('changePassword'),
    updateProfile: unexpected('updateProfile'),
    firstAccessOpen: unexpected('firstAccessOpen'),
    firstAccess: unexpected('firstAccess'),
    loginWithIdentity: unexpected('loginWithIdentity'),
    listWorkspaces: () => Promise.resolve(WORKSPACES),
    resolveActor: (userId, workspaceId) =>
      Promise.resolve(userId === UserId.parse(USER.id) && workspaceId === WORKSPACE_ID ? ACTOR_ID : null),
    createSpace: unexpected('createSpace'),
    createFolder: unexpected('createFolder'),
    createList: unexpected('createList'),
    renameSpace: unexpected('renameSpace'),
    renameFolder: unexpected('renameFolder'),
    renameList: unexpected('renameList'),
    reorderSpace: unexpected('reorderSpace'),
    moveFolder: unexpected('moveFolder'),
    moveList: unexpected('moveList'),
    createTask: unexpected('createTask'),
    updateTask: unexpected('updateTask'),
    createTaskAndRead: unexpected('createTaskAndRead'),
    updateTaskAndRead: unexpected('updateTaskAndRead'),
    reorderTask: unexpected('reorderTask'),
    moveTasks: unexpected('moveTasks'),
    undoMoveTasks: unexpected('undoMoveTasks'),
    bulkUpdateTasks: unexpected('bulkUpdateTasks'),
    undoBulkUpdateTasks: unexpected('undoBulkUpdateTasks'),
    setTaskParent: unexpected('setTaskParent'),
    archiveTasks: unexpected('archiveTasks'),
    restoreTasks: unexpected('restoreTasks'),
    listArchivedTasks: unexpected('listArchivedTasks'),
    deleteTask: unexpected('deleteTask'),
    restoreFromTrash: unexpected('restoreFromTrash'),
    purgeTrashedTask: unexpected('purgeTrashedTask'),
    listTrash: unexpected('listTrash'),
    listTags: unexpected('listTags'),
    createTag: unexpected('createTag'),
    updateTag: unexpected('updateTag'),
    deleteTag: unexpected('deleteTag'),
    listStatuses: unexpected('listStatuses'),
    createStatus: unexpected('createStatus'),
    updateStatus: unexpected('updateStatus'),
    reorderStatus: unexpected('reorderStatus'),
    deleteStatus: unexpected('deleteStatus'),
    replaceStatuses: unexpected('replaceStatuses'),
    listFields: unexpected('listFields'),
    createField: unexpected('createField'),
    updateField: unexpected('updateField'),
    deleteField: unexpected('deleteField'),
    setTaskTags: unexpected('setTaskTags'),
    listTaskFields: unexpected('listTaskFields'),
    setTaskFields: unexpected('setTaskFields'),
    listTaskLinks: unexpected('listTaskLinks'),
    createTaskLink: unexpected('createTaskLink'),
    deleteTaskLink: unexpected('deleteTaskLink'),
    listLinkCandidates: unexpected('listLinkCandidates'),
    createTaskDocLink: unexpected('createTaskDocLink'),
    deleteTaskDocLink: unexpected('deleteTaskDocLink'),
    getTaskRecurrence: unexpected('getTaskRecurrence'),
    setTaskRecurrence: unexpected('setTaskRecurrence'),
    createDoc: unexpected('createDoc'),
    getDoc: unexpected('getDoc'),
    listDocs: unexpected('listDocs'),
    listDocsInState: unexpected('listDocsInState'),
    renameDoc: unexpected('renameDoc'),
    moveDoc: unexpected('moveDoc'),
    restoreDoc: unexpected('restoreDoc'),
    listArchivedDocs: unexpected('listArchivedDocs'),
    archiveDoc: unexpected('archiveDoc'),
    deleteDoc: unexpected('deleteDoc'),
    restoreDocFromTrash: unexpected('restoreDocFromTrash'),
    purgeTrashedDoc: unexpected('purgeTrashedDoc'),
    listDocVersions: unexpected('listDocVersions'),
    readDocVersion: unexpected('readDocVersion'),
    restoreDocVersion: unexpected('restoreDocVersion'),
    readDocRestore: unexpected('readDocRestore'),
    createAgentDoc: unexpected('createAgentDoc'),
    appendToDoc: unexpected('appendToDoc'),
    editDoc: unexpected('editDoc'),
    proposePlan: unexpected('proposePlan'),
    getPlan: unexpected('getPlan'),
    listPlans: unexpected('listPlans'),
    approvePlan: unexpected('approvePlan'),
    rejectPlan: unexpected('rejectPlan'),
    beginImport: unexpected('beginImport'),
    recordImportNote: unexpected('recordImportNote'),
    finishImport: unexpected('finishImport'),
    getLatestImport: unexpected('getLatestImport'),
    requestImportRetry: unexpected('requestImportRetry'),
    expandContext: unexpected('expandContext'),
    listItemReferences: unexpected('listItemReferences'),
    listTaskDocs: unexpected('listTaskDocs'),
    readGithubSettings: unexpected('readGithubSettings'),
    setGithubCredential: unexpected('setGithubCredential'),
    removeGithubCredential: unexpected('removeGithubCredential'),
    listTaskPullRequests: unexpected('listTaskPullRequests'),
    linkPullRequest: unexpected('linkPullRequest'),
    unlinkPullRequest: unexpected('unlinkPullRequest'),
    listDocReferences: unexpected('listDocReferences'),
    listMentionCandidates: unexpected('listMentionCandidates'),
    getTaskContentSummary: unexpected('getTaskContentSummary'),
    getTask: unexpected('getTask'),
    resolveTaskRefs: unexpected('resolveTaskRefs'),
    listTaskTags: unexpected('listTaskTags'),
    listReminders: unexpected('listReminders'),
    listTaskReminderSummaries: unexpected('listTaskReminderSummaries'),
    createReminder: unexpected('createReminder'),
    deleteReminder: unexpected('deleteReminder'),
    retryReminder: unexpected('retryReminder'),
    listNotifications: unexpected('listNotifications'),
    countUnreadNotifications: unexpected('countUnreadNotifications'),
    markNotificationRead: unexpected('markNotificationRead'),
    markAllNotificationsRead: unexpected('markAllNotificationsRead'),
    markTaskNotificationsRead: unexpected('markTaskNotificationsRead'),
    uploadFile: unexpected('uploadFile'),
    openFile: unexpected('openFile'),
    listAttachments: unexpected('listAttachments'),
    addAttachment: unexpected('addAttachment'),
    removeAttachment: unexpected('removeAttachment'),
    discardFile: unexpected('discardFile'),
    listComments: unexpected('listComments'),
    addComment: unexpected('addComment'),
    editComment: unexpected('editComment'),
    deleteComment: unexpected('deleteComment'),
    listFavorites: unexpected('listFavorites'),
    setFavorite: unexpected('setFavorite'),
    unsetFavorite: unexpected('unsetFavorite'),
    listViews: unexpected('listViews'),
    createView: unexpected('createView'),
    updateView: unexpected('updateView'),
    deleteView: unexpected('deleteView'),
    saveOriginView: unexpected('saveOriginView'),
    listChecklists: unexpected('listChecklists'),
    createChecklist: unexpected('createChecklist'),
    renameChecklist: unexpected('renameChecklist'),
    deleteChecklist: unexpected('deleteChecklist'),
    addChecklistItem: unexpected('addChecklistItem'),
    updateChecklistItem: unexpected('updateChecklistItem'),
    deleteChecklistItem: unexpected('deleteChecklistItem'),
    reorderChecklistItems: unexpected('reorderChecklistItems'),
    searchTasks: unexpected('searchTasks'),
    search: unexpected('search'),
    getHierarchy: unexpected('getHierarchy'),
    getListStatuses: unexpected('getListStatuses'),
    listHierarchyInScope: unexpected('listHierarchyInScope'),
    getListPath: unexpected('getListPath'),
    listMcpActors: unexpected('listMcpActors'),
    readAgentSessionView: unexpected('readAgentSessionView'),
    listTasks: unexpected('listTasks'),
    listSubtasks: unexpected('listSubtasks'),
    listTaskActivity: unexpected('listTaskActivity'),
    listSessionWrites: unexpected('listSessionWrites'),
    getMyWork: unexpected('getMyWork'),
    findTasks: unexpected('findTasks'),
    listActors: unexpected('listActors'),
    getBackupOverview: unexpected('getBackupOverview'),
    checkBackupAccess: unexpected('checkBackupAccess'),
    getBackupSealingKey: unexpected('getBackupSealingKey'),
    updateBackupDestination: unexpected('updateBackupDestination'),
    requestDestinationValidation: unexpected('requestDestinationValidation'),
    createConnection: unexpected('createConnection'),
    listConnections: unexpected('listConnections'),
    getConnection: unexpected('getConnection'),
    updateConnection: unexpected('updateConnection'),
    revokeConnection: unexpected('revokeConnection'),
    authenticateMcpToken: unexpected('authenticateMcpToken'),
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
    authenticateOauthAccessToken: unexpected('authenticateOauthAccessToken'),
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
    reserveAiCall: unexpected('reserveAiCall'),
    settleAiCall: unexpected('settleAiCall'),
    releaseAiCall: unexpected('releaseAiCall'),
    getAiUsage: unexpected('getAiUsage'),
    getAiPolicies: unexpected('getAiPolicies'),
    setSpaceAiPolicy: unexpected('setSpaceAiPolicy'),
    setAiCredential: unexpected('setAiCredential'),
    removeAiCredential: unexpected('removeAiCredential'),
    setAiAppModels: unexpected('setAiAppModels'),
    setBrainAbility: unexpected('setBrainAbility'),
    loadAiConfig: (context) => Promise.resolve(emptyAiConfig(context.workspaceId)),
    getTaskAiContext: unexpected('getTaskAiContext'),
    getListAiContext: unexpected('getListAiContext'),
    listConversations: unexpected('listConversations'),
    createConversation: unexpected('createConversation'),
    getConversation: unexpected('getConversation'),
    renameConversation: unexpected('renameConversation'),
    deleteConversation: unexpected('deleteConversation'),
    startChatTurn: unexpected('startChatTurn'),
    checkChatTurn: unexpected('checkChatTurn'),
    finishChatTurn: unexpected('finishChatTurn'),
    rateChatMessage: unexpected('rateChatMessage'),
    unrateChatMessage: unexpected('unrateChatMessage'),
    chatProposalList: unexpected('chatProposalList'),
    chatProposalFiles: unexpected('chatProposalFiles'),
    chatProposalStatus: unexpected('chatProposalStatus'),
    acceptChatProposal: unexpected('acceptChatProposal'),
    discardChatProposal: unexpected('discardChatProposal'),
    applyChatTaskEdit: unexpected('applyChatTaskEdit'),
    undoChatTaskEdit: unexpected('undoChatTaskEdit'),
    exportChatConversation: unexpected('exportChatConversation'),
    getChatUsage: unexpected('getChatUsage'),
    readChatSource: unexpected('readChatSource'),
    describeChatSources: unexpected('describeChatSources'),
    listChatTasks: unexpected('listChatTasks'),
    expandChatContext: unexpected('expandChatContext'),
    listChatContextOptions: unexpected('listChatContextOptions'),
    changes: { subscribe: unexpected('changes.subscribe') },
    listGoldenReview: unexpected('listGoldenReview'),
    decideGoldenCandidate: unexpected('decideGoldenCandidate'),
    startFirstChatTurn: unexpected('startFirstChatTurn'),
    listItemAttachments: unexpected('listItemAttachments'),
    agentAttachFile: unexpected('agentAttachFile'),
    agentDetachFile: unexpected('agentDetachFile'),
    agentBeginUpload: unexpected('agentBeginUpload'),
    agentUploadAttachment: unexpected('agentUploadAttachment'),
    agentUploadByTicket: unexpected('agentUploadByTicket'),
    agentBeginDownload: unexpected('agentBeginDownload'),
    agentDownloadByTicket: unexpected('agentDownloadByTicket'),
    agentReadFileText: unexpected('agentReadFileText'),
    applyChatTaskAttach: unexpected('applyChatTaskAttach'),
    applyChatDocLink: unexpected('applyChatDocLink'),
    applyChatDocUnlink: unexpected('applyChatDocUnlink'),
    applyChatDocEdit: unexpected('applyChatDocEdit'),
    applyChatDocAction: unexpected('applyChatDocAction'),
    undoChatDocAction: unexpected('undoChatDocAction'),
    undoChatDocEdit: unexpected('undoChatDocEdit'),
    listChatDocs: unexpected('listChatDocs'),
    applyChatStructureAction: unexpected('applyChatStructureAction'),
    undoChatStructureAction: unexpected('undoChatStructureAction'),
    listChatHierarchy: unexpected('listChatHierarchy'),
    ...overrides,
  };
}

export const ORIGIN = 'http://localhost:5173';

export function emptyAiConfig(workspaceId: string): AiWorkspaceConfig {
  return { workspaceId, revision: 0, secretsKey: 'missing', credentials: {}, appModels: { cloud: null, local: null }, brainAbilities: DEFAULT_BRAIN_ABILITIES };
}

export const TEST_AI: AiRuntimeResolver = createAiRuntimeResolver({ env: readAiEnv({ AI_PROVIDER: 'fake' }) });

export function aiResolverOf(runtime: AiRuntime, env: AiEnv = readAiEnv({ AI_PROVIDER: 'fake' })): AiRuntimeResolver {
  return { ...createAiRuntimeResolver({ env }), base: runtime, runtimeFor: () => runtime };
}

export function asAiResolver(ai: AiRuntime | AiRuntimeResolver): AiRuntimeResolver {
  return 'runtimeFor' in ai ? ai : aiResolverOf(ai);
}

export const TEST_CONFIG: AppConfig = { allowedOrigins: [ORIGIN], secureCookies: false, validateResponses: true, mcp: { rateLimitPerMinute: 120, responseTokenLimit: 8000, allowedOrigins: [] }, google: null };

export function steppingClock(start = new Date('2026-11-06T12:00:00.000Z'), stepMs = 5): Clock {
  let current = start.getTime();
  return {
    now: () => {
      const now = new Date(current);
      current += stepMs;
      return now;
    },
  };
}

export function memoryLogger() {
  const lines: string[] = [];
  const logger = createLogger({ destination: { write: (line) => lines.push(line) } });
  return { logger, lines, parsed: () => lines.map((line): unknown => JSON.parse(line)), text: () => lines.join('') };
}

export interface TestApp {
  readonly app: ReturnType<typeof createApp>;
  readonly logs: ReturnType<typeof memoryLogger>;
  readonly deps: AppDeps;
}

export function createTestApp(
  options: {
    core?: Partial<ApiCore>;
    config?: Partial<AppConfig>;
    clock?: Clock;
    ai?: AiRuntime | AiRuntimeResolver;
    backupFolders?: BackupFolderBrowser;
    oauthClientMetadata?: ClientMetadataFetcher;
  } = {},
): TestApp {
  const logs = memoryLogger();
  const deps: AppDeps = {
    core: createFakeCore(options.core),
    ai: asAiResolver(options.ai ?? TEST_AI),
    clock: options.clock ?? steppingClock(),
    config: { ...TEST_CONFIG, ...options.config },
    logger: logs.logger,
    ...(options.backupFolders === undefined ? {} : { backupFolders: options.backupFolders }),
    ...(options.oauthClientMetadata === undefined ? {} : { oauthClientMetadata: options.oauthClientMetadata }),
  };
  return { app: createApp(deps), logs, deps };
}

export const BEARER = { Authorization: `Bearer ${TOKEN}` };

export function jsonInit(body: unknown, headers: Record<string, string> = {}): RequestInit {
  return { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) };
}

function looksLikeObject(value: unknown): value is TaskOutput {
  return typeof value === 'object' && value !== null;
}

export function brokenTask(overrides: Record<string, unknown>): TaskOutput {
  const candidate: unknown = { ...TASK, ...overrides };
  if (!looksLikeObject(candidate)) throw new Error('unreachable');
  return candidate;
}

function looksLikeSearchResult(value: unknown): value is TaskSearchResult {
  return typeof value === 'object' && value !== null;
}

export function brokenSearchHit(overrides: Record<string, unknown>): TaskSearchResult {
  const candidate: unknown = { ...SEARCH_HIT, ...overrides };
  if (!looksLikeSearchResult(candidate)) throw new Error('unreachable');
  return candidate;
}

function looksLikeEntry(value: unknown): value is ActivityEntry {
  return typeof value === 'object' && value !== null;
}

export function brokenActivityEntry(entry: ActivityEntry, overrides: Record<string, unknown>): ActivityEntry {
  const candidate: unknown = { ...entry, ...overrides };
  if (!looksLikeEntry(candidate)) throw new Error('unreachable');
  return candidate;
}

export function movableClock(start: Date): Clock & { set(next: Date): void } {
  let current = start;
  return {
    now: () => current,
    set: (next) => {
      current = next;
    },
  };
}
