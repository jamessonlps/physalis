import type { Status, TaskSummary, WorkBlock, WorkBlockKey, WorkListGroup, WorkSpaceGroup, WorkStatusGroup } from '@physalis/ui';
import type { MyWorkOutput } from '@physalis/contracts';
import { m } from '@physalis/i18n';

import { joinPath } from '../presenters/paths';
import { weekEndOf } from './my-work-week';
import { toTaskSummary, type TaskContext } from './tasks';

const UNKNOWN_SPACE = m.myWork.noSpace;
const UNKNOWN_LIST = m.myWork.unavailableList;

export interface WorkPlace {
  path: readonly { id: string; name: string }[];
  statuses: readonly Status[];
}

export type WorkIndex = ReadonlyMap<string, WorkPlace>;

export interface WorkTask {
  task: TaskSummary;
  listId: string;
}

export interface WorkTasks {
  tasks: readonly WorkTask[];
  total: number;
}

export interface MyWorkParts {
  weekStart: string;
  weekEnd: string;
  overdue: WorkTasks;
  week: WorkTasks;
  done: WorkTasks;
}

export interface MyWorkData {
  weekStart: string;
  weekEnd: string;
  overdue: WorkBlock;
  week: WorkBlock;
  done: WorkBlock;
  openCount: number;
}

function statusGroupsOf(listKey: string, statuses: readonly Status[], tasks: readonly TaskSummary[]): WorkStatusGroup[] {
  const byStatus = new Map<string, WorkStatusGroup>();
  for (const task of tasks) {
    const group = byStatus.get(task.status.id);
    if (group) group.tasks.push(task);
    else byStatus.set(task.status.id, { key: `${listKey}/${task.status.id}`, status: task.status, tasks: [task] });
  }
  const order = new Set([...statuses.map((status) => status.id), ...byStatus.keys()]);
  return [...order].flatMap((id) => {
    const group = byStatus.get(id);
    return group ? [group] : [];
  });
}

export function workBlockOf(block: WorkBlockKey, input: WorkTasks, index: WorkIndex): WorkBlock {
  const tasksByList = new Map<string, TaskSummary[]>();
  for (const { task, listId } of input.tasks) tasksByList.set(listId, [...(tasksByList.get(listId) ?? []), task]);
  const spaces = new Map<string, WorkSpaceGroup>();
  const placed = new Set<string>();
  const addList = (spaceId: string, spaceName: string, listId: string, name: string, statuses: readonly Status[]) => {
    const tasks = tasksByList.get(listId) ?? [];
    if (tasks.length === 0) return;
    placed.add(listId);
    const spaceKey = `${block}/${spaceId}`;
    const listKey = `${spaceKey}/${listId}`;
    const list: WorkListGroup = { key: listKey, name, statuses: [...statuses], count: tasks.length, statusGroups: statusGroupsOf(listKey, statuses, tasks) };
    const space = spaces.get(spaceKey) ?? { key: spaceKey, name: spaceName, count: 0, lists: [] };
    spaces.set(spaceKey, { ...space, count: space.count + tasks.length, lists: [...space.lists, list] });
  };
  for (const [listId, place] of index) {
    const [space, ...inside] = place.path;
    if (space !== undefined) addList(space.id, space.name, listId, joinPath(inside.map((segment) => segment.name)), place.statuses);
  }
  for (const listId of tasksByList.keys()) {
    if (!placed.has(listId)) addList('unknown', UNKNOWN_SPACE, listId, UNKNOWN_LIST, []);
  }
  const grouped = [...spaces.values()];
  return { spaces: grouped, count: grouped.reduce((sum, space) => sum + space.count, 0), total: input.total };
}

export function groupMyWork(parts: MyWorkParts, index: WorkIndex): MyWorkData {
  return {
    weekStart: parts.weekStart,
    weekEnd: parts.weekEnd,
    overdue: workBlockOf('overdue', parts.overdue, index),
    week: workBlockOf('week', parts.week, index),
    done: workBlockOf('done', parts.done, index),
    openCount: parts.overdue.total + parts.week.total,
  };
}

export function toMyWork(output: MyWorkOutput, context: TaskContext): MyWorkData {
  const block = (group: MyWorkOutput['overdue']): WorkTasks => ({
    tasks: group.items.map((task) => ({ task: toTaskSummary(task, context), listId: task.listId })),
    total: group.total,
  });
  return groupMyWork(
    { weekStart: output.weekStart, weekEnd: output.weekEnd, overdue: block(output.overdue), week: block(output.week), done: block(output.done) },
    context.index,
  );
}

export function emptyMyWork(weekStart: string): MyWorkData {
  const empty: WorkBlock = { spaces: [], count: 0, total: 0 };
  return { weekStart, weekEnd: weekEndOf(weekStart), overdue: empty, week: empty, done: empty, openCount: 0 };
}
