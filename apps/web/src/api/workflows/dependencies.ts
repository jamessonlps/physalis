import type { DependencyKind, TaskLinkTarget, DependencyChange } from '@physalis/ui';
import { DeleteTaskLinkResponse, CreateTaskLinkResponse, type TaskLink, type LinkedTask } from '@physalis/contracts';

import type { ApiClient } from '../core/client';
import { workspacePath } from '../core/paths';
import { activeTaskIdOf } from '../endpoints/dependencies';
import { toLinkTarget } from '../mappers/dependencies';
import type { HierarchyIndex } from '../mappers/hierarchy';
import { dependencyFailureOf, type DependencyResult } from '../presenters/dependencies';

const TO_API_RELATION: Record<DependencyKind, TaskLink['relation']> = { 'blocked-by': 'blocked_by', blocks: 'blocks', related: 'related' };

export const LINK_CANDIDATES_DEBOUNCE_MS = 250;

export function linkCandidates(items: readonly LinkedTask[], index: HierarchyIndex, taskRef: string): TaskLinkTarget[] {
  return items.filter((task) => task.ref !== taskRef).map((task) => toLinkTarget(task, index));
}

export async function applyDependencyChange(client: ApiClient, workspaceId: string, taskId: string, change: DependencyChange): Promise<DependencyResult> {
  try {
    if (change.kind === 'remove') {
      await client.write({ method: 'DELETE', path: workspacePath(workspaceId, 'tasks', taskId, 'links', change.id), schema: DeleteTaskLinkResponse });
      return 'ok';
    }
    const otherTaskId = await activeTaskIdOf(client, workspaceId, change.ref);
    if (otherTaskId === null) return 'missing';
    await client.write({
      method: 'POST',
      path: workspacePath(workspaceId, 'tasks', taskId, 'links'),
      body: { relation: TO_API_RELATION[change.link], otherTaskId },
      schema: CreateTaskLinkResponse,
    });
    return 'ok';
  } catch (error) {
    return dependencyFailureOf(error);
  }
}
