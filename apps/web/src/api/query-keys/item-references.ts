import { queryKeys } from './index';

export const referenceKeys = {
  all: (workspaceId: string) => ['workspace', workspaceId, 'references'] as const,
  taskDocs: (workspaceId: string, taskRef: string) => ['workspace', workspaceId, 'references', 'task-docs', taskRef] as const,
  docReferences: (workspaceId: string, docRef: string) => ['workspace', workspaceId, 'references', 'doc', docRef] as const,
  mentionCandidates: (workspaceId: string, q: string, kinds: readonly string[]) =>
    ['workspace', workspaceId, 'mention-candidates', q.trim(), kinds.join(',')] as const,
};

export function keysAffectedByDocLinkWrite(workspaceId: string): (readonly unknown[])[] {
  return [referenceKeys.all(workspaceId), queryKeys.tasks(workspaceId)];
}
