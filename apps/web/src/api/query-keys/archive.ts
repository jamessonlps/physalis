import { queryKeys, keysAffectedByTaskWrite } from './index';

export const archivedKeys = {
  all: (workspaceId: string) => [...queryKeys.workspace(workspaceId), 'archived'] as const,
  list: (workspaceId: string, q: string) => [...queryKeys.workspace(workspaceId), 'archived', { q: q.trim() }] as const,
};

export function keysAffectedByArchiveWrite(workspaceId: string): (readonly unknown[])[] {
  return [...keysAffectedByTaskWrite(workspaceId), archivedKeys.all(workspaceId)];
}
