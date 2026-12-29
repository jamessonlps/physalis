import { keysAffectedByTaskWrite, queryKeys } from './index';

export const dependencyKeys = {
  task: (workspaceId: string, taskRef: string) => [...queryKeys.task(workspaceId, taskRef), 'links'] as const,
  candidates: (workspaceId: string, taskRef: string, q: string) => [...queryKeys.task(workspaceId, taskRef), 'link-candidates', q.trim()] as const,
};

export function keysAffectedByLinkWrite(workspaceId: string): (readonly unknown[])[] {
  return keysAffectedByTaskWrite(workspaceId);
}
