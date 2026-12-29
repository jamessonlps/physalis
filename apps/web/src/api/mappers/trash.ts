import { ListTrashOutput, type TrashDocOrigin, type TrashOrigin } from '@physalis/contracts';
import type { TrashItem } from '@physalis/ui';

import { joinPath } from '../presenters/paths';
import { toTaskSummary, type TaskContext } from './tasks';

type TrashOutputItem = ListTrashOutput['items'][number];

function outputKey(item: TrashOutputItem): string {
  return item.kind === 'task' ? item.task.id : item.doc.id;
}

export function toTrashPages(pages: readonly ListTrashOutput[], context: TaskContext): TrashItem[] {
  const seen = new Set<string>();
  const unique: TrashOutputItem[] = [];
  for (const item of pages.flatMap((page) => page.items)) {
    if (seen.has(outputKey(item))) continue;
    seen.add(outputKey(item));
    unique.push(item);
  }
  return toTrashItems(unique, context);
}

export function trashLocation(origin: TrashOrigin | TrashDocOrigin): string {
  return joinPath([origin.spaceName, origin.folderName, origin.listName].filter((name): name is string => name !== null));
}

export function toTrashItems(items: readonly TrashOutputItem[], context: TaskContext): TrashItem[] {
  return items.map((item): TrashItem => {
    if (item.kind === 'doc') {
      return {
        kind: 'doc',
        id: item.doc.ref,
        title: item.doc.title,
        location: trashLocation(item.origin),
        deletedAt: item.deletedAt,
        deletedBy: context.actors.get(item.deletedByActorId),
        daysLeft: item.daysLeft,
        archived: item.archived,
      };
    }
    return {
      kind: 'task',
      located: {
        task: { ...toTaskSummary(item.task, context), subtasks: { total: item.subtaskCount, closed: 0 } },
        location: trashLocation(item.origin),
        statuses: context.index.get(item.task.listId)?.statuses ?? [],
      },
      deletedAt: item.deletedAt,
      deletedBy: context.actors.get(item.deletedByActorId),
      daysLeft: item.daysLeft,
      subtaskCount: item.subtaskCount,
    };
  });
}
