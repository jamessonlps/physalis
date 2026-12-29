import { m } from '@physalis/i18n';

import {
  DEFAULT_COLUMNS,
  NATIVE_COLUMN_LABEL,
  NATIVE_COLUMNS,
  NATIVE_GROUP_BY,
  NATIVE_GROUP_BY_LABEL,
  PRIORITIES,
  PRIORITY_LABEL,
  SORT_MODE_LABEL,
  TASK_TYPE_LABEL,
  TASK_TYPES,
  type Actor,
  type BucketMove,
  type CustomFieldDef,
  type ListColumnId,
  type ListGroupBy,
  type ListViewOptions,
  type MoveDestination,
  type MoveSubject,
  type MutationPlan,
  type NativeColumn,
  type NativeGroupBy,
  type Status,
  type StatusGroup,
  type Tag,
  type TaskBucket,
  type TaskPatch,
  type TaskSummary,
} from '#lib/domain';
import { describeFilter, sameFilter } from '#lib/filter';
import { formatList } from './format';

export const NO_BUCKET = 'none';

const FIELD_PREFIX = 'field:';

export function fieldColumn(fieldId: string): ListColumnId {
  return `field:${fieldId}`;
}

export function fieldGroupBy(fieldId: string): ListGroupBy {
  return `field:${fieldId}`;
}

export function fieldIdOf(value: string): string | null {
  return value.startsWith(FIELD_PREFIX) ? value.slice(FIELD_PREFIX.length) : null;
}

export function isNativeColumn(value: string): value is NativeColumn {
  return NATIVE_COLUMNS.some((column) => column === value);
}

export function isNativeGroupBy(value: string): value is NativeGroupBy {
  return NATIVE_GROUP_BY.some((group) => group === value);
}

export function resolveColumns(columns: readonly ListColumnId[], fields: readonly CustomFieldDef[]): ListColumnId[] {
  const seen = new Set<string>();
  return columns.filter((column) => {
    if (seen.has(column)) return false;
    seen.add(column);
    const fieldId = fieldIdOf(column);
    return fieldId === null ? isNativeColumn(column) : fields.some((field) => field.id === fieldId);
  });
}

export function defaultColumnsFor(fields: readonly CustomFieldDef[]): ListColumnId[] {
  const fieldColumns = fields.map((field) => fieldColumn(field.id));
  return DEFAULT_COLUMNS.flatMap((column) => (column === 'updated-by' ? [...fieldColumns, column] : [column]));
}

export function columnLabel(column: ListColumnId, fields: readonly CustomFieldDef[]): string {
  const fieldId = fieldIdOf(column);
  if (fieldId !== null) return fields.find((field) => field.id === fieldId)?.name ?? m.lists.removedField;
  return isNativeColumn(column) ? NATIVE_COLUMN_LABEL[column] : column;
}

export function groupableFields(fields: readonly CustomFieldDef[]): CustomFieldDef[] {
  return fields.filter((field) => field.type === 'dropdown');
}

export interface GroupByOption {
  value: ListGroupBy;
  label: string;
  custom: boolean;
}

export function groupByOptions(fields: readonly CustomFieldDef[]): GroupByOption[] {
  return [
    ...NATIVE_GROUP_BY.map((value) => ({ value, label: NATIVE_GROUP_BY_LABEL[value], custom: false })),
    ...groupableFields(fields).map((field) => ({ value: fieldGroupBy(field.id), label: field.name, custom: true })),
  ];
}

export function groupByLabel(groupBy: ListGroupBy, fields: readonly CustomFieldDef[]): string {
  if (isNativeGroupBy(groupBy)) return NATIVE_GROUP_BY_LABEL[groupBy];
  const fieldId = fieldIdOf(groupBy);
  return fields.find((field) => field.id === fieldId)?.name ?? m.lists.removedField;
}

export function usesBuckets(groupBy: ListGroupBy): boolean {
  return groupBy !== 'status';
}

export function dragRule(groupBy: ListGroupBy, screen: 'list' | 'board', fields: readonly CustomFieldDef[]): string {
  if (screen === 'list') {
    if (groupBy === 'status') return m.lists.dragRuleListStatus;
    return groupBy === 'tag' ? m.lists.dragRuleListTag : m.lists.dragRuleListOther;
  }
  switch (groupBy) {
    case 'status':
      return m.lists.dragRuleBoardStatus;
    case 'priority':
      return m.lists.dragRuleBoardPriority;
    case 'type':
      return m.lists.dragRuleBoardType;
    case 'assignee':
      return m.lists.dragRuleBoardAssignee;
    case 'tag':
      return m.lists.dragRuleBoardTag;
    default:
      return m.lists.dragRuleBoardField({ field: groupByLabel(groupBy, fields) });
  }
}

export function bucketMovePatch(groupBy: ListGroupBy, task: TaskSummary, move: BucketMove): TaskPatch | null {
  const none = move.toKey === NO_BUCKET;
  if (groupBy === 'priority') {
    const priority = PRIORITIES.find((value) => value === move.toKey);
    return priority ? { priority } : null;
  }
  if (groupBy === 'type') {
    const type = TASK_TYPES.find((value) => value === move.toKey);
    return type ? { type } : null;
  }
  if (groupBy === 'assignee') return { assigneeId: none ? null : move.toKey };
  if (groupBy === 'tag') {
    const kept = task.tags.map((tag) => tag.id).filter((id) => id !== move.fromKey && id !== move.toKey);
    return { tagIds: none ? kept : [move.toKey, ...kept] };
  }
  const fieldId = fieldIdOf(groupBy);
  if (fieldId !== null) return { fields: { [fieldId]: none ? null : move.toKey } };
  return null;
}

export function bucketCreatePatch(groupBy: ListGroupBy, key: string): TaskPatch | null {
  return bucketMovePatch(groupBy, EMPTY_TASK, { taskId: '', ref: '', fromKey: NO_BUCKET, toKey: key, beforeId: null, afterId: null });
}

const EMPTY_TASK: TaskSummary = {
  id: '',
  ref: '',
  title: '',
  status: { id: '', name: '', group: 'not-started' },
  priority: 'none',
  type: 'task',
  startDate: null,
  dueDate: null,
  estimateMinutes: null,
  subtasks: { total: 0, closed: 0 },
  tags: [],
  checklist: { total: 0, closed: 0 },
  fields: {},
  assignee: null,
  blockedBy: 0,
  blocking: 0,
  updatedBy: { id: '', name: '', kind: 'human' },
  updatedAt: '',
  revision: 0,
};

export interface BucketContext {
  tags: readonly Tag[];
  fields: readonly CustomFieldDef[];
  people: readonly Actor[];
  firstTagOnly: boolean;
}

export function bucketTasks(tasks: readonly TaskSummary[], groupBy: ListGroupBy, context: BucketContext): TaskBucket[] {
  if (groupBy === 'priority') {
    return PRIORITIES.map((priority) => ({
      key: priority,
      label: PRIORITY_LABEL[priority],
      mark: { kind: 'priority' as const, priority },
      tasks: tasks.filter((task) => task.priority === priority),
    }));
  }
  if (groupBy === 'type') {
    return TASK_TYPES.map((type) => ({
      key: type,
      label: TASK_TYPE_LABEL[type],
      mark: { kind: 'type' as const, type },
      tasks: tasks.filter((task) => task.type === type),
    }));
  }
  if (groupBy === 'assignee') {
    return [
      ...context.people.map((person) => ({
        key: person.id,
        label: person.isCurrentUser ? m.lists.you : person.name,
        mark: { kind: 'actor' as const, actor: person },
        tasks: tasks.filter((task) => task.assignee?.id === person.id),
      })),
      {
        key: NO_BUCKET,
        label: m.lists.noAssignee,
        mark: { kind: 'actor' as const, actor: null },
        tasks: tasks.filter((task) => task.assignee === null),
      },
    ];
  }
  if (groupBy === 'tag') {
    return [
      ...context.tags.map((tag) => ({
        key: tag.id,
        label: tag.name,
        mark: { kind: 'category' as const, color: tag.color },
        tasks: tasks.filter((task) =>
          context.firstTagOnly ? task.tags[0]?.id === tag.id : task.tags.some((item) => item.id === tag.id),
        ),
      })),
      {
        key: NO_BUCKET,
        label: m.lists.noTag,
        mark: { kind: 'category' as const, color: null },
        tasks: tasks.filter((task) => task.tags.length === 0),
      },
    ];
  }
  const fieldId = fieldIdOf(groupBy);
  const field = context.fields.find((item) => item.id === fieldId);
  if (!field) return [];
  return [
    ...field.options.map((option) => ({
      key: option.id,
      label: option.label,
      mark: { kind: 'category' as const, color: option.color },
      tasks: tasks.filter((task) => task.fields[field.id] === option.id),
    })),
    {
      key: NO_BUCKET,
      label: m.lists.noValue,
      mark: { kind: 'category' as const, color: null },
      tasks: tasks.filter((task) => {
        const value = task.fields[field.id] ?? null;
        return value === null || !field.options.some((option) => option.id === value);
      }),
    },
  ];
}

export function sameOptions(a: ListViewOptions, b: ListViewOptions): boolean {
  return changedSettings(a, b).length === 0;
}

function sameList<T>(a: readonly T[], b: readonly T[], ordered: boolean): boolean {
  if (a.length !== b.length) return false;
  if (ordered) return a.every((item, index) => item === b[index]);
  return a.every((item) => b.includes(item));
}

export function changedSettings(saved: ListViewOptions, current: ListViewOptions): string[] {
  const changed: string[] = [];
  if (saved.groupBy !== current.groupBy) changed.push(m.lists.changedGrouping);
  if (saved.sort !== current.sort) changed.push(m.lists.changedSorting);
  if (!sameList(saved.columns, current.columns, true)) changed.push(m.lists.columns);
  if (!sameList(saved.cardFieldIds, current.cardFieldIds, true)) changed.push(m.lists.cardFields);
  if (!sameList(saved.priorities, current.priorities, false)) changed.push(m.lists.changedPriorityFilter);
  if (!sameList(saved.types, current.types, false)) changed.push(m.lists.changedTypeFilter);
  if (!sameList(saved.tagIds, current.tagIds, false)) changed.push(m.lists.changedTagFilter);
  if (saved.showClosed !== current.showClosed) changed.push(m.lists.closedTasks);
  if (saved.query.trim() !== current.query.trim()) changed.push(m.lists.changedTextFilter);
  if (!sameFilter(saved.filter, current.filter)) changed.push(m.lists.advancedFilter);
  return changed;
}

export interface ViewSetting {
  label: string;
  value: string;
  set: boolean;
}

export function describeView(
  view: ListViewOptions,
  context: {
    kind: 'list' | 'board';
    fields: readonly CustomFieldDef[];
    tags: readonly Tag[];
    statuses?: readonly Status[];
    assignees?: readonly Actor[];
  },
): ViewSetting[] {
  const { fields, tags } = context;
  const tagNames = view.tagIds.map((id) => tags.find((tag) => tag.id === id)?.name ?? m.lists.removedTag);
  const cardFields = view.cardFieldIds.map((id) => fields.find((field) => field.id === id)?.name ?? m.lists.removedFieldLower);
  const advanced =
    view.filter === null
      ? null
      : describeFilter(view.filter, {
          statuses: context.statuses ?? [],
          assignees: context.assignees ?? [],
          tags,
          fields,
        });
  const rows: ViewSetting[] = [
    { label: m.lists.groupBy, value: groupByLabel(view.groupBy, fields), set: view.groupBy !== 'status' },
    { label: m.lists.settingSortBy, value: SORT_MODE_LABEL[view.sort], set: view.sort !== 'manual' },
  ];
  if (context.kind === 'list') {
    rows.push({
      label: m.lists.columns,
      value: view.columns.length === 0 ? m.lists.titleOnly : formatList(view.columns.map((column) => columnLabel(column, fields))),
      set: !sameList(view.columns, DEFAULT_COLUMNS, true),
    });
  } else {
    rows.push({
      label: m.lists.cardFields,
      value: cardFields.length === 0 ? m.lists.noneValue : formatList(cardFields),
      set: cardFields.length > 0,
    });
  }
  rows.push(
    {
      label: m.lists.priority,
      value: view.priorities.length === 0 ? m.lists.allPriorities : formatList(view.priorities.map((priority) => PRIORITY_LABEL[priority])),
      set: view.priorities.length > 0,
    },
    {
      label: m.lists.type,
      value: view.types.length === 0 ? m.lists.allTypes : formatList(view.types.map((type) => TASK_TYPE_LABEL[type])),
      set: view.types.length > 0,
    },
    {
      label: m.lists.settingTags,
      value: tagNames.length === 0 ? m.lists.allTags : m.lists.anyTagOf({ names: formatList(tagNames) }),
      set: tagNames.length > 0,
    },
    { label: m.lists.closedTasks, value: view.showClosed ? m.lists.closedShown : m.lists.closedHidden, set: !view.showClosed },
    { label: m.lists.settingText, value: view.query.trim() === '' ? m.lists.noFilter : m.lists.contains({ text: view.query.trim() }), set: view.query.trim() !== '' },
    { label: m.lists.advancedFilter, value: advanced ?? m.lists.noFilter, set: advanced !== null },
  );
  return rows;
}

export function copyName(name: string, existing: readonly string[]): string {
  const base = m.lists.withoutCopySuffix({ name });
  const first = m.lists.copyName({ base });
  if (!existing.includes(first)) return first;
  let n = 2;
  while (existing.includes(m.lists.copyNumberedName({ base, number: String(n) }))) n += 1;
  return m.lists.copyNumberedName({ base, number: String(n) });
}

export function moveItem<T>(items: readonly T[], from: number, to: number): T[] {
  const next = [...items];
  const [item] = next.splice(from, 1);
  if (item === undefined || to < 0 || to > items.length - 1) return [...items];
  next.splice(to, 0, item);
  return next;
}

const GROUP_ORDER: readonly StatusGroup[] = ['not-started', 'active', 'closed'];

export function movingStatuses(subjects: readonly MoveSubject[]): { status: Status; count: number }[] {
  const counts = new Map<string, { status: Status; count: number }>();
  for (const subject of subjects) {
    for (const status of [subject.status, ...subject.subtasks.map((subtask) => subtask.status)]) {
      const current = counts.get(status.id);
      counts.set(status.id, { status, count: (current?.count ?? 0) + 1 });
    }
  }
  return [...counts.values()].sort((a, b) => GROUP_ORDER.indexOf(a.status.group) - GROUP_ORDER.indexOf(b.status.group));
}

export function defaultTargetStatus(source: Status, destination: MoveDestination): Status | null {
  return (
    destination.statuses.find((status) => status.id === source.id) ??
    destination.statuses.find((status) => status.group === source.group) ??
    null
  );
}

export function defaultStatusMap(subjects: readonly MoveSubject[], destination: MoveDestination): Record<string, string> {
  const map: Record<string, string> = {};
  for (const { status } of movingStatuses(subjects)) {
    const target = defaultTargetStatus(status, destination);
    if (target) map[status.id] = target.id;
  }
  return map;
}

export function sameStatuses(subjects: readonly MoveSubject[], destination: MoveDestination): boolean {
  return movingStatuses(subjects).every(({ status }) => destination.statuses.some((item) => item.id === status.id));
}

export interface PlanCounts {
  operations: number;
  tasks: number;
  fields: number;
  conflicts: number;
}

export function planCounts(plan: MutationPlan): PlanCounts {
  return {
    operations: plan.operations.length,
    tasks: new Set(plan.operations.map((operation) => operation.ref)).size,
    fields: plan.operations.reduce((sum, operation) => sum + operation.changes.length, 0),
    conflicts: plan.operations.filter((operation) => operation.conflict !== null).length,
  };
}

export function planSummary(plan: MutationPlan): string {
  const counts = planCounts(plan);
  return m.organize.planSummary({ operations: counts.operations, tasks: counts.tasks });
}

export function isPlanExpired(plan: MutationPlan, now: string): boolean {
  return plan.state === 'pending' && Date.parse(plan.expiresAt) <= Date.parse(now);
}

export function effectivePlanState(plan: MutationPlan, now: string): MutationPlan['state'] {
  return isPlanExpired(plan, now) ? 'expired' : plan.state;
}
