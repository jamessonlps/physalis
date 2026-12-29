import { queryKeys } from './index';

export const statusKeys = {
  list: (workspaceId: string, listId: string) => [...queryKeys.hierarchy(workspaceId), 'statuses', listId] as const,
};

export function keysAffectedByStatusWrite(workspaceId: string): (readonly unknown[])[] {
  return [queryKeys.workspace(workspaceId)];
}
