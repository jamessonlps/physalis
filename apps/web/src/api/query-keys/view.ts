import { queryKeys } from './index';

export const viewKeys = {
  all: (workspaceId: string) => [...queryKeys.workspace(workspaceId), 'views'] as const,
  list: (workspaceId: string, listId: string) => [...viewKeys.all(workspaceId), listId] as const,
};

export function keysAffectedByViewWrite(workspaceId: string, listId: string): (readonly unknown[])[] {
  return [viewKeys.list(workspaceId, listId)];
}
