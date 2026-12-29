import { archivedKeys } from './archive';
import { queryKeys, keysAffectedByDocWrite } from './index';

export const archivedDocKeys = {
  all: (workspaceId: string) => [...queryKeys.workspace(workspaceId), 'archived-docs'] as const,
  list: (workspaceId: string, q: string) => [...queryKeys.workspace(workspaceId), 'archived-docs', { q: q.trim() }] as const,
};

export function keysAffectedByDocRestore(workspaceId: string): (readonly unknown[])[] {
  return [...keysAffectedByDocWrite(workspaceId), queryKeys.searches(workspaceId), archivedDocKeys.all(workspaceId), archivedKeys.all(workspaceId)];
}
