import type { SearchFilterParams } from '../endpoints/search';

export const queryKeys = {
  me: ['me'] as const,
  firstAccess: ['first-access'] as const,
  authProviders: ['auth-providers'] as const,
  workspace: (workspaceId: string) => ['workspace', workspaceId] as const,
  hierarchy: (workspaceId: string) => ['workspace', workspaceId, 'hierarchy'] as const,
  actors: (workspaceId: string) => ['workspace', workspaceId, 'actors'] as const,
  lists: (workspaceId: string) => ['workspace', workspaceId, 'list'] as const,
  tasks: (workspaceId: string) => ['workspace', workspaceId, 'task'] as const,
  myWorkAll: (workspaceId: string) => ['workspace', workspaceId, 'my-work'] as const,
  searches: (workspaceId: string) => ['workspace', workspaceId, 'search'] as const,
  list: (workspaceId: string, listId: string) => ['workspace', workspaceId, 'list', listId] as const,
  listPages: (workspaceId: string, listId: string) => ['workspace', workspaceId, 'list', listId, 'tasks'] as const,
  listTasks: (workspaceId: string, listId: string, params: Readonly<Record<string, unknown>>) =>
    ['workspace', workspaceId, 'list', listId, 'tasks', params] as const,
  moveSubjects: (workspaceId: string, taskIds: readonly string[]) => ['workspace', workspaceId, 'task', 'move-subjects', taskIds.join(',')] as const,
  parentCandidates: (workspaceId: string, listId: string, taskId: string, q: string) =>
    ['workspace', workspaceId, 'list', listId, 'parent-candidates', taskId, q.trim()] as const,
  task: (workspaceId: string, taskRef: string) => ['workspace', workspaceId, 'task', taskRef] as const,
  subtasks: (workspaceId: string, taskRef: string) => ['workspace', workspaceId, 'task', taskRef, 'subtasks'] as const,
  activity: (workspaceId: string, taskRef: string) => ['workspace', workspaceId, 'task', taskRef, 'activity'] as const,
  reminders: (workspaceId: string, taskRef: string) => ['workspace', workspaceId, 'task', taskRef, 'reminders'] as const,
  notifications: (workspaceId: string) => ['workspace', workspaceId, 'notifications'] as const,
  notificationPages: (workspaceId: string) => ['workspace', workspaceId, 'notifications', 'pages'] as const,
  unreadCount: (workspaceId: string) => ['workspace', workspaceId, 'notifications', 'unread-count'] as const,
  favorites: (workspaceId: string) => ['workspace', workspaceId, 'favorites'] as const,
  comments: (workspaceId: string, taskId: string) => ['workspace', workspaceId, 'task', taskId, 'comments'] as const,
  attachmentsAll: (workspaceId: string) => ['workspace', workspaceId, 'attachments'] as const,
  attachments: (workspaceId: string, ownerId: string) => ['workspace', workspaceId, 'attachments', ownerId] as const,
  refOptions: (workspaceId: string, listId: string) => ['workspace', workspaceId, 'list', listId, 'ref-options'] as const,
  refSearch: (workspaceId: string, query: string) => ['workspace', workspaceId, 'search', 'ref-options', query] as const,
  myWork: (workspaceId: string, today: string, weekStart: string) => ['workspace', workspaceId, 'my-work', today, weekStart] as const,
  search: (workspaceId: string, params: Readonly<Record<string, unknown>>) => ['workspace', workspaceId, 'search', params] as const,
  hybridSearch: (workspaceId: string, text: string, filters: SearchFilterParams) =>
    ['workspace', workspaceId, 'search', { q: text, ...filters }] as const,
  docs: (workspaceId: string) => ['workspace', workspaceId, 'doc'] as const,
  docList: (workspaceId: string, location: { kind: string; id: string } | null) =>
    ['workspace', workspaceId, 'doc', 'list', location === null ? 'all' : `${location.kind}:${location.id}`] as const,
  doc: (workspaceId: string, ref: string) => ['workspace', workspaceId, 'doc', 'one', ref] as const,
  docVersions: (workspaceId: string, ref: string) => ['workspace', workspaceId, 'doc', 'one', ref, 'versions'] as const,
  docVersion: (workspaceId: string, ref: string, versionId: string, compare: string) => ['workspace', workspaceId, 'doc', 'one', ref, 'versions', versionId, compare] as const,
  connections: (workspaceId: string) => ['workspace', workspaceId, 'connections'] as const,
  backup: (workspaceId: string) => ['workspace', workspaceId, 'backup'] as const,
  aiProviders: (workspaceId: string) => ['workspace', workspaceId, 'ai', 'providers'] as const,
  aiPolicies: (workspaceId: string) => ['workspace', workspaceId, 'ai', 'policies'] as const,
  agentSessions: (workspaceId: string) => ['workspace', workspaceId, 'agent-sessions'] as const,
  connectionSessionsAll: (workspaceId: string) => ['workspace', workspaceId, 'agent-sessions', 'connection'] as const,
  connectionSessions: (workspaceId: string, connectionId: string) => ['workspace', workspaceId, 'agent-sessions', 'connection', connectionId] as const,
  agentSession: (workspaceId: string, sessionId: string) => ['workspace', workspaceId, 'agent-sessions', sessionId] as const,
  undoPreview: (workspaceId: string, sessionId: string) =>
    ['workspace', workspaceId, 'agent-sessions', sessionId, 'undo'] as const,
  sessionWrites: (workspaceId: string, sessionId: string) =>
    ['workspace', workspaceId, 'agent-sessions', sessionId, 'writes'] as const,
  chat: (workspaceId: string) => ['workspace', workspaceId, 'chat'] as const,
  chatConversations: (workspaceId: string) => ['workspace', workspaceId, 'chat', 'conversations'] as const,
  chatConversation: (workspaceId: string, conversationId: string) => ['workspace', workspaceId, 'chat', 'conversation', conversationId] as const,
  chatUsage: (workspaceId: string, conversationId: string) => ['workspace', workspaceId, 'chat', 'usage', conversationId] as const,
  chatContextOptions: (workspaceId: string, q: string, kind: string | null) =>
    ['workspace', workspaceId, 'chat', 'context-options', q.trim(), kind ?? 'all'] as const,
  chatProviders: (workspaceId: string) => ['workspace', workspaceId, 'chat', 'providers'] as const,
  goldenReview: (workspaceId: string) => ['workspace', workspaceId, 'golden-review'] as const,
  goldenReviewPages: (workspaceId: string, state: string) => ['workspace', workspaceId, 'golden-review', state] as const,
};

export function keysAffectedByTaskWrite(workspaceId: string): (readonly unknown[])[] {
  return [
    queryKeys.lists(workspaceId),
    queryKeys.tasks(workspaceId),
    queryKeys.myWorkAll(workspaceId),
    queryKeys.searches(workspaceId),
    queryKeys.hierarchy(workspaceId),
    queryKeys.favorites(workspaceId),
  ];
}

export function keysAffectedByMoveWrite(workspaceId: string): (readonly unknown[])[] {
  return [
    queryKeys.lists(workspaceId),
    queryKeys.tasks(workspaceId),
    queryKeys.myWorkAll(workspaceId),
    queryKeys.searches(workspaceId),
    queryKeys.hierarchy(workspaceId),
  ];
}

export function keysAffectedByDocWrite(workspaceId: string): (readonly unknown[])[] {
  return [queryKeys.docs(workspaceId), queryKeys.hierarchy(workspaceId)];
}

export function keysAffectedByStructureWrite(workspaceId: string): (readonly unknown[])[] {
  return [queryKeys.hierarchy(workspaceId)];
}

export function keysAffectedByAgentWrite(workspaceId: string): (readonly unknown[])[] {
  return [queryKeys.connections(workspaceId), queryKeys.agentSessions(workspaceId), queryKeys.actors(workspaceId)];
}

export function keysAffectedByBackupWrite(workspaceId: string): (readonly unknown[])[] {
  return [queryKeys.backup(workspaceId)];
}

export function keysAffectedByAiPolicyWrite(workspaceId: string): (readonly unknown[])[] {
  return [queryKeys.aiPolicies(workspaceId)];
}

export function keysAffectedByAiSettingsWrite(workspaceId: string): (readonly unknown[])[] {
  return [queryKeys.aiProviders(workspaceId), queryKeys.chatProviders(workspaceId)];
}

export function keysAffectedByUndo(workspaceId: string): (readonly unknown[])[] {
  return [...keysAffectedByTaskWrite(workspaceId), queryKeys.attachmentsAll(workspaceId), queryKeys.docs(workspaceId), queryKeys.agentSessions(workspaceId), queryKeys.connections(workspaceId)];
}

export function keysAffectedByReminderWrite(workspaceId: string, taskRef: string): (readonly unknown[])[] {
  return [queryKeys.reminders(workspaceId, taskRef), queryKeys.activity(workspaceId, taskRef)];
}

export function keysAffectedByNotificationRead(workspaceId: string): (readonly unknown[])[] {
  return [queryKeys.notifications(workspaceId)];
}

export function keysAffectedByCommentWrite(workspaceId: string, taskId: string): (readonly unknown[])[] {
  return [queryKeys.comments(workspaceId, taskId)];
}

export function keysAffectedByAttachmentWrite(workspaceId: string, ownerId: string, taskRef: string | null): (readonly unknown[])[] {
  return [queryKeys.attachments(workspaceId, ownerId), ...(taskRef === null ? [] : [queryKeys.activity(workspaceId, taskRef)])];
}

export function keysAffectedByFavoriteWrite(workspaceId: string): (readonly unknown[])[] {
  return [queryKeys.favorites(workspaceId)];
}
