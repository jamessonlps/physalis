import { ListArchivedTasksOutput } from '@physalis/contracts';
import type { ArchivedItem } from '@physalis/ui';

import type { ArchivedRef } from '../endpoints/archive';
import { toTaskSummary, type TaskContext } from './tasks';

export function undoRestoreItems(requestedIds: readonly string[], restored: readonly ArchivedRef[]): { id: string; revision: number }[] {
  const byId = new Map(restored.map((task) => [task.id, task]));
  return requestedIds.flatMap((id) => {
    const task = byId.get(id);
    return task === undefined ? [] : [{ id: task.id, revision: task.revision }];
  });
}

export function toArchivedPages(pages: readonly ListArchivedTasksOutput[], context: TaskContext): { items: ArchivedItem[]; total: number } {
  const seen = new Set<string>();
  const unique: ListArchivedTasksOutput['items'] = [];
  for (const item of pages.flatMap((page) => page.items)) {
    if (seen.has(item.task.id)) continue;
    seen.add(item.task.id);
    unique.push(item);
  }
  return { items: toArchivedItems({ items: unique, nextCursor: null, total: 0 }, context), total: pages.at(-1)?.total ?? 0 };
}

export function toArchivedItems(output: ListArchivedTasksOutput, context: TaskContext): ArchivedItem[] {
  return output.items.map((item) => {
    const list = context.index.get(item.task.listId);
    return {
      located: {
        task: { ...toTaskSummary(item.task, context), subtasks: { total: item.subtaskCount, closed: 0 } },
        location: list?.location ?? '',
        statuses: list?.statuses ?? [],
      },
      archivedAt: item.archivedAt,
      archivedBy: context.actors.get(item.archivedByActorId),
      subtaskCount: item.subtaskCount,
    };
  });
}
