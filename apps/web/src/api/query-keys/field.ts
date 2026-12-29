import { keysAffectedByTaskWrite, queryKeys } from './index';
import { viewKeys } from './view';

export const fieldKeys = {
  all: (workspaceId: string) => [...queryKeys.workspace(workspaceId), 'fields'] as const,
  task: (workspaceId: string, taskRef: string) => [...queryKeys.task(workspaceId, taskRef), 'fields'] as const,
};

export function keysAffectedByFieldWrite(workspaceId: string): (readonly unknown[])[] {
  return [fieldKeys.all(workspaceId), viewKeys.all(workspaceId), ...keysAffectedByTaskWrite(workspaceId)];
}

export function keysAffectedByFieldValueWrite(workspaceId: string): (readonly unknown[])[] {
  return [...keysAffectedByTaskWrite(workspaceId), ...keysOfFieldCatalog(workspaceId)];
}

export function keysOfFieldCatalog(workspaceId: string): (readonly unknown[])[] {
  return [fieldKeys.all(workspaceId)];
}
