import type { TaskLink, LinkedTask } from '@physalis/contracts';
import type { DependencyKind, TaskLinkTarget, TaskDependency } from '@physalis/ui';

import { statusIn, toStatusGroup, type HierarchyIndex } from './hierarchy';

const TO_UI_KIND: Record<TaskLink['relation'], DependencyKind> = { blocked_by: 'blocked-by', blocks: 'blocks', related: 'related' };

export function toLinkTarget(task: LinkedTask, index: HierarchyIndex): TaskLinkTarget {
  return {
    ref: task.ref,
    title: task.title,
    status: statusIn(index, task.listId, task.statusId, toStatusGroup(task.statusGroup)),
    location: index.get(task.listId)?.location ?? '',
  };
}

export function toDependencies(links: readonly TaskLink[], index: HierarchyIndex): TaskDependency[] {
  return links.map((link) => ({ id: link.id, kind: TO_UI_KIND[link.relation], task: toLinkTarget(link.task, index) }));
}

export function countBlocks(links: readonly TaskLink[]): { blockedBy: number; blocking: number } {
  const open = (relation: TaskLink['relation']) => links.filter((link) => link.relation === relation && link.task.statusGroup !== 'closed').length;
  return { blockedBy: open('blocked_by'), blocking: open('blocks') };
}
