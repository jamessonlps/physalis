import type { PlanState as PlanStateOutput } from '@physalis/contracts';

import { keysAffectedByArchiveWrite } from './archive';
import { keysAffectedByBulkWrite } from './bulk';
import { queryKeys, keysAffectedByMoveWrite } from './index';

export const planKeys = {
  all: (workspaceId: string) => [...queryKeys.workspace(workspaceId), 'plans'] as const,
  list: (workspaceId: string, state: PlanStateOutput | null) => [...queryKeys.workspace(workspaceId), 'plans', 'list', { state }] as const,
  detail: (workspaceId: string, planId: string) => [...queryKeys.workspace(workspaceId), 'plans', 'detail', planId] as const,
  pendingCount: (workspaceId: string) => [...queryKeys.workspace(workspaceId), 'plans', 'pending-count'] as const,
};

export function keysAffectedByPlanDecision(workspaceId: string): (readonly unknown[])[] {
  const keys = [
    planKeys.all(workspaceId),
    ...keysAffectedByArchiveWrite(workspaceId),
    ...keysAffectedByMoveWrite(workspaceId),
    ...keysAffectedByBulkWrite(workspaceId),
  ];
  const seen = new Set<string>();
  return keys.filter((key) => {
    const text = JSON.stringify(key);
    if (seen.has(text)) return false;
    seen.add(text);
    return true;
  });
}
