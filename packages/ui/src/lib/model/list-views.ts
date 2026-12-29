import { m } from '@physalis/i18n';

import type { Priority, Status, TaskType } from '#lib/model/base';
import type { FilterGroup } from '#lib/model/filters';
import type { TaskSummary } from '#lib/model/tasks';

export type SortMode = 'manual' | 'due' | 'priority';

export const SORT_MODES: readonly SortMode[] = ['manual', 'due', 'priority'];

export const SORT_MODE_LABEL: Record<SortMode, string> = {
  manual: m.lists.sortManual,
  due: m.lists.sortDue,
  priority: m.lists.sortPriority,
};

export type NativeGroupBy = 'status' | 'priority' | 'type' | 'assignee' | 'tag';

export const NATIVE_GROUP_BY: readonly NativeGroupBy[] = ['status', 'priority', 'type', 'assignee', 'tag'];

export const NATIVE_GROUP_BY_LABEL: Record<NativeGroupBy, string> = {
  status: m.lists.fieldStatus,
  priority: m.lists.fieldPriority,
  type: m.lists.fieldType,
  assignee: m.lists.fieldAssignee,
  tag: m.lists.fieldTag,
};

export type ListGroupBy = NativeGroupBy | `field:${string}`;

export type NativeColumn = 'priority' | 'due' | 'estimate' | 'type' | 'tags' | 'assignee' | 'updated-by';

export const NATIVE_COLUMNS: readonly NativeColumn[] = ['priority', 'due', 'estimate', 'type', 'tags', 'assignee', 'updated-by'];

export const NATIVE_COLUMN_LABEL: Record<NativeColumn, string> = {
  priority: m.lists.fieldPriority,
  due: m.lists.fieldDue,
  estimate: m.lists.fieldEstimate,
  type: m.lists.fieldType,
  tags: m.lists.fieldTags,
  assignee: m.lists.fieldAssignee,
  'updated-by': m.lists.fieldUpdatedBy,
};

export type ListColumnId = NativeColumn | `field:${string}`;

export const DEFAULT_COLUMNS: readonly ListColumnId[] = ['priority', 'due', 'estimate', 'type', 'tags', 'updated-by'];

export interface ListViewOptions {
  sort: SortMode;
  groupBy: ListGroupBy;
  columns: ListColumnId[];
  priorities: Priority[];
  types: TaskType[];
  showClosed: boolean;
  tagIds: string[];
  cardFieldIds: string[];
  query: string;
  filter: FilterGroup | null;
}

export const CLEARED_FILTERS = {
  priorities: [],
  types: [],
  tagIds: [],
  showClosed: true,
  query: '',
  filter: null,
} satisfies Partial<ListViewOptions>;

export function isFilteredView(view: ListViewOptions): boolean {
  return (
    view.priorities.length > 0 ||
    view.types.length > 0 ||
    view.tagIds.length > 0 ||
    view.query.trim() !== '' ||
    view.filter !== null ||
    !view.showClosed
  );
}

export interface TaskGroup {
  status: Status;
  tasks: TaskSummary[];
}

export interface PriorityGroup {
  priority: Priority;
  tasks: TaskSummary[];
}

export interface ListPagination {
  loaded: number;
  total: number;
  status: 'idle' | 'loading' | 'error';
}

export interface TaskReorder {
  taskId: string;
  ref: string;
  beforeId: string | null;
  afterId: string | null;
}

export interface LocatedTask {
  task: TaskSummary;
  location: string;
  statuses: Status[];
}

export interface WorkStatusGroup {
  key: string;
  status: Status;
  tasks: TaskSummary[];
}

export interface WorkListGroup {
  key: string;
  name: string;
  statuses: Status[];
  count: number;
  statusGroups: WorkStatusGroup[];
}

export interface WorkSpaceGroup {
  key: string;
  name: string;
  count: number;
  lists: WorkListGroup[];
}

export type WorkBlockKey = 'overdue' | 'week' | 'done';

export interface WorkBlock {
  spaces: WorkSpaceGroup[];
  count: number;
  total: number;
}
