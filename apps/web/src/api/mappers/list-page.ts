import { ListTasksOutput } from '@physalis/contracts';
import { PRIORITIES, type TaskSummary, type TaskGroup, type PriorityGroup, type Status } from '@physalis/ui';

import { toTaskSummary, type TaskContext } from './tasks';

export function nextPageOf(page: ListTasksOutput): string | null {
  return page.nextCursor;
}

export interface ListPageData {
  tasks: TaskSummary[];
  groups: TaskGroup[];
  priorityGroups: PriorityGroup[];
  loaded: number;
  total: number;
}

export function toListPage(
  pages: readonly ListTasksOutput[],
  statuses: readonly Status[],
  showClosed: boolean,
  context: TaskContext,
): ListPageData {
  const seen = new Set<string>();
  const tasks: TaskSummary[] = [];
  for (const page of pages) {
    for (const item of page.items) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      tasks.push(toTaskSummary(item, context));
    }
  }
  return {
    tasks,
    groups: statuses
      .filter((status) => showClosed || status.group !== 'closed')
      .map((status) => ({ status, tasks: tasks.filter((task) => task.status.id === status.id) })),
    priorityGroups: PRIORITIES.map((priority) => ({ priority, tasks: tasks.filter((task) => task.priority === priority) })),
    loaded: tasks.length,
    total: pages.at(-1)?.total ?? 0,
  };
}
