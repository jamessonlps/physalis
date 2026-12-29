import { m } from '@physalis/i18n';

import {
  PRIORITIES,
  PRIORITY_LABEL,
  STATUS_GROUPS,
  STATUS_GROUP_LABEL,
  TASK_TYPES,
  TASK_TYPE_LABEL,
  type Actor,
  type CustomFieldDef,
  type FilterCombinator,
  type FilterCondition,
  type FilterFieldId,
  type FilterGroup,
  type FilterNode,
  type FilterOperator,
  type FilterValue,
  type Status,
  type Tag,
  type TaskSummary,
} from '#lib/domain';
import { formatDate, formatEstimate, formatNumber } from '#lib/format';

export const MAX_FILTER_DEPTH = 3;

export interface FilterContext {
  statuses: readonly Status[];
  assignees: readonly Actor[];
  tags: readonly Tag[];
  fields: readonly CustomFieldDef[];
}

export type FilterFieldKind = 'select' | 'tags' | 'text' | 'number' | 'estimate' | 'date' | 'boolean';

export interface FilterOption {
  value: string;
  label: string;
}

export const NATIVE_FILTER_FIELDS: readonly FilterFieldId[] = [
  'status-group',
  'status',
  'priority',
  'type',
  'assignee',
  'tag',
  'due',
  'start',
  'estimate',
  'title',
  'blocked',
];

const NATIVE_FIELD_LABEL: Record<string, string> = {
  status: m.lists.fieldStatus,
  'status-group': m.lists.fieldStatusGroup,
  priority: m.lists.fieldPriority,
  type: m.lists.fieldType,
  assignee: m.lists.fieldAssignee,
  tag: m.lists.fieldTag,
  due: m.lists.fieldDue,
  start: m.lists.fieldStart,
  estimate: m.lists.fieldEstimate,
  title: m.lists.fieldTitle,
  blocked: m.lists.fieldBlocked,
};

function customField(field: FilterFieldId, fields: readonly CustomFieldDef[]): CustomFieldDef | undefined {
  if (!field.startsWith('field:')) return undefined;
  const id = field.slice('field:'.length);
  return fields.find((item) => item.id === id);
}

export function filterFieldIds(fields: readonly CustomFieldDef[]): FilterFieldId[] {
  return [...NATIVE_FILTER_FIELDS, ...fields.map((field): FilterFieldId => `field:${field.id}`)];
}

export function filterFieldLabel(field: FilterFieldId, fields: readonly CustomFieldDef[]): string {
  return NATIVE_FIELD_LABEL[field] ?? customField(field, fields)?.name ?? m.lists.removedField;
}

export function filterFieldKind(field: FilterFieldId, fields: readonly CustomFieldDef[]): FilterFieldKind {
  switch (field) {
    case 'status':
    case 'status-group':
    case 'priority':
    case 'type':
    case 'assignee':
      return 'select';
    case 'tag':
      return 'tags';
    case 'due':
    case 'start':
      return 'date';
    case 'estimate':
      return 'estimate';
    case 'title':
      return 'text';
    case 'blocked':
      return 'boolean';
    default: {
      const custom = customField(field, fields);
      if (!custom) return 'text';
      switch (custom.type) {
        case 'dropdown':
          return 'select';
        case 'number':
          return 'number';
        case 'date':
          return 'date';
        case 'text':
          return 'text';
      }
    }
  }
}

export function filterOptions(field: FilterFieldId, context: FilterContext): FilterOption[] {
  switch (field) {
    case 'status':
      return context.statuses.map((status) => ({ value: status.id, label: status.name }));
    case 'status-group':
      return STATUS_GROUPS.map((group) => ({ value: group, label: STATUS_GROUP_LABEL[group] }));
    case 'priority':
      return PRIORITIES.map((priority) => ({ value: priority, label: PRIORITY_LABEL[priority] }));
    case 'type':
      return TASK_TYPES.map((type) => ({ value: type, label: TASK_TYPE_LABEL[type] }));
    case 'assignee':
      return context.assignees.map((actor) => ({
        value: actor.id,
        label: actor.isCurrentUser === true ? m.lists.you : actor.name,
      }));
    case 'tag':
      return context.tags.map((tag) => ({ value: tag.id, label: tag.name }));
    case 'due':
    case 'start':
    case 'estimate':
    case 'title':
    case 'blocked':
      return [];
    default:
      return (customField(field, context.fields)?.options ?? []).map((option) => ({ value: option.id, label: option.label }));
  }
}

export function filterOperators(field: FilterFieldId, fields: readonly CustomFieldDef[]): FilterOperator[] {
  const kind = filterFieldKind(field, fields);
  const nullable = field === 'assignee' || kind === 'tags' || customField(field, fields) !== undefined;
  switch (kind) {
    case 'select':
      return nullable ? ['in', 'not-in', 'empty', 'not-empty'] : ['in', 'not-in'];
    case 'tags':
      return ['in', 'not-in', 'empty', 'not-empty'];
    case 'text':
      return field === 'title'
        ? ['contains', 'not-contains', 'equals']
        : ['contains', 'not-contains', 'equals', 'empty', 'not-empty'];
    case 'number':
    case 'estimate':
      return ['eq', 'gt', 'lt', 'empty', 'not-empty'];
    case 'date':
      return field === 'due'
        ? ['on', 'before', 'after', 'overdue', 'empty', 'not-empty']
        : ['on', 'before', 'after', 'empty', 'not-empty'];
    case 'boolean':
      return ['yes', 'no'];
  }
}

const OPERATOR_LABEL: Record<FilterOperator, string> = {
  in: m.lists.operatorIs,
  'not-in': m.lists.operatorIsNot,
  contains: m.lists.operatorContains,
  'not-contains': m.lists.operatorNotContains,
  equals: m.lists.operatorEquals,
  eq: m.lists.operatorEqualsNumber,
  gt: m.lists.operatorGreater,
  lt: m.lists.operatorLess,
  on: m.lists.operatorOn,
  before: m.lists.operatorBefore,
  after: m.lists.operatorAfter,
  overdue: m.lists.operatorOverdue,
  empty: m.lists.operatorEmpty,
  'not-empty': m.lists.operatorNotEmpty,
  yes: m.lists.operatorYes,
  no: m.lists.operatorNo,
};

const TAG_OPERATOR_LABEL: Partial<Record<FilterOperator, string>> = {
  in: m.lists.operatorIncludes,
  'not-in': m.lists.operatorNotIncludes,
  empty: m.lists.operatorNoTags,
  'not-empty': m.lists.operatorHasTags,
};

export function operatorLabel(operator: FilterOperator, field: FilterFieldId): string {
  if (field === 'tag') return TAG_OPERATOR_LABEL[operator] ?? OPERATOR_LABEL[operator];
  return OPERATOR_LABEL[operator];
}

export function operatorNeedsValue(operator: FilterOperator): boolean {
  return !['overdue', 'empty', 'not-empty', 'yes', 'no'].includes(operator);
}

export function defaultValue(field: FilterFieldId, operator: FilterOperator, fields: readonly CustomFieldDef[]): FilterValue {
  if (!operatorNeedsValue(operator)) return null;
  const kind = filterFieldKind(field, fields);
  return kind === 'select' || kind === 'tags' ? [] : null;
}

let counter = 0;

export function newFilterId(): string {
  counter += 1;
  return `f${Date.now().toString(36)}${String(counter)}`;
}

export function newCondition(field: FilterFieldId, fields: readonly CustomFieldDef[]): FilterCondition {
  const operator = filterOperators(field, fields)[0] ?? 'in';
  return { kind: 'condition', id: newFilterId(), field, operator, value: defaultValue(field, operator, fields) };
}

export function newGroup(combinator: FilterCombinator = 'and', children: FilterNode[] = []): FilterGroup {
  return { kind: 'group', id: newFilterId(), combinator, children };
}

export function starterFilter(fields: readonly CustomFieldDef[]): FilterGroup {
  return newGroup('and', [newCondition('priority', fields)]);
}

export function isCompleteCondition(condition: FilterCondition): boolean {
  if (!operatorNeedsValue(condition.operator)) return true;
  const { value } = condition;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'string') return value.trim() !== '';
  return value !== null;
}

export function countConditions(node: FilterNode): number {
  if (node.kind === 'condition') return isCompleteCondition(node) ? 1 : 0;
  return node.children.reduce((total, child) => total + countConditions(child), 0);
}

function normalize(text: string): string {
  return text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
}

function asList(value: FilterValue): string[] {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string' && value !== '') return [value];
  return [];
}

function compare(actual: number, operator: FilterOperator, expected: number): boolean {
  if (operator === 'gt') return actual > expected;
  if (operator === 'lt') return actual < expected;
  return actual === expected;
}

function matchesCondition(condition: FilterCondition, task: TaskSummary, today: string, fields: readonly CustomFieldDef[]): boolean {
  const { operator, value } = condition;
  const kind = filterFieldKind(condition.field, fields);

  let held: string[] = [];
  let scalar: string | number | null = null;
  switch (condition.field) {
    case 'status':
      held = [task.status.id];
      break;
    case 'status-group':
      held = [task.status.group];
      break;
    case 'priority':
      held = [task.priority];
      break;
    case 'type':
      held = [task.type];
      break;
    case 'assignee':
      held = task.assignee ? [task.assignee.id] : [];
      break;
    case 'tag':
      held = task.tags.map((tag) => tag.id);
      break;
    case 'due':
      scalar = task.dueDate;
      break;
    case 'start':
      scalar = task.startDate;
      break;
    case 'estimate':
      scalar = task.estimateMinutes;
      break;
    case 'title':
      scalar = task.title;
      break;
    case 'blocked':
      return operator === 'yes' ? task.blockedBy > 0 : task.blockedBy === 0;
    default: {
      const raw = task.fields[condition.field.slice('field:'.length)] ?? null;
      if (kind === 'select') held = raw === null ? [] : [String(raw)];
      else scalar = raw;
    }
  }

  if (operator === 'empty') return kind === 'select' || kind === 'tags' ? held.length === 0 : scalar === null || scalar === '';
  if (operator === 'not-empty') return kind === 'select' || kind === 'tags' ? held.length > 0 : scalar !== null && scalar !== '';
  if (operator === 'overdue') return task.dueDate !== null && task.dueDate < today && task.status.group !== 'closed';

  if (kind === 'select' || kind === 'tags') {
    const wanted = asList(value);
    const hit = held.some((id) => wanted.includes(id));
    return operator === 'not-in' ? !hit : hit;
  }
  if (kind === 'text') {
    const text = normalize(String(scalar ?? ''));
    const needle = normalize(typeof value === 'string' ? value.trim() : '');
    if (operator === 'equals') return text === needle;
    return operator === 'not-contains' ? !text.includes(needle) : text.includes(needle);
  }
  if (kind === 'date') {
    if (typeof scalar !== 'string' || typeof value !== 'string') return false;
    if (operator === 'before') return scalar < value;
    if (operator === 'after') return scalar > value;
    return scalar === value;
  }
  if (typeof scalar !== 'number' || typeof value !== 'number') return false;
  return compare(scalar, operator, value);
}

export function matchesFilter(node: FilterNode, task: TaskSummary, today: string, fields: readonly CustomFieldDef[] = []): boolean {
  if (node.kind === 'condition') return !isCompleteCondition(node) || matchesCondition(node, task, today, fields);
  const active = node.children.filter((child) => countConditions(child) > 0);
  if (active.length === 0) return true;
  return node.combinator === 'and'
    ? active.every((child) => matchesFilter(child, task, today, fields))
    : active.some((child) => matchesFilter(child, task, today, fields));
}

function valueText(condition: FilterCondition, context: FilterContext): string {
  const { field, operator, value } = condition;
  if (!operatorNeedsValue(operator)) return '';
  const kind = filterFieldKind(field, context.fields);
  if (kind === 'select' || kind === 'tags') {
    const options = filterOptions(field, context);
    const labels = asList(value).map((id) => options.find((option) => option.value === id)?.label ?? m.lists.removedValue);
    return operator === 'not-in' ? m.lists.noneOf({ items: labels }) : m.lists.anyOf({ items: labels });
  }
  if (kind === 'date') return typeof value === 'string' && value !== '' ? formatDate(value) : '';
  if (kind === 'estimate') return typeof value === 'number' ? formatEstimate(value) : '';
  if (kind === 'number') return typeof value === 'number' ? formatNumber(value) : '';
  return typeof value === 'string' ? `“${value.trim()}”` : '';
}

export function describeCondition(condition: FilterCondition, context: FilterContext): string {
  const label = filterFieldLabel(condition.field, context.fields);
  if (condition.field === 'blocked') return condition.operator === 'yes' ? m.lists.isBlocked : m.lists.isNotBlocked;
  if (condition.field === 'tag' && condition.operator === 'empty') return m.lists.conditionNoTags;
  if (condition.field === 'tag' && condition.operator === 'not-empty') return m.lists.conditionHasTags;
  const operator = operatorLabel(condition.operator, condition.field);
  const value = valueText(condition, context);
  return m.lists.condition({ field: label, operator, value });
}

export function describeFilter(group: FilterGroup, context: FilterContext, depth = 0): string | null {
  const parts = group.children.flatMap((child) => {
    if (countConditions(child) === 0) return [];
    if (child.kind === 'condition') return [describeCondition(child, context)];
    const inner = describeFilter(child, context, depth + 1);
    return inner === null ? [] : [inner];
  });
  if (parts.length === 0) return null;
  const joined = group.combinator === 'and' ? m.lists.allOfConditions({ parts }) : m.lists.anyOfConditions({ parts });
  return depth > 0 && parts.length > 1 ? `(${joined})` : joined;
}

export function updateNode(root: FilterGroup, id: string, update: (node: FilterNode) => FilterNode | null): FilterGroup {
  const visit = (node: FilterNode): FilterNode | null => {
    if (node.id === id) return update(node);
    if (node.kind === 'condition') return node;
    return { ...node, children: node.children.flatMap((child) => visit(child) ?? []) };
  };
  const next = visit(root);
  return next !== null && next.kind === 'group' ? next : root;
}

export function removeNode(root: FilterGroup, id: string): FilterGroup {
  return updateNode(root, id, () => null);
}

export function addChild(root: FilterGroup, groupId: string, child: FilterNode): FilterGroup {
  return updateNode(root, groupId, (node) => (node.kind === 'group' ? { ...node, children: [...node.children, child] } : node));
}

export function sameFilter(a: FilterGroup | null, b: FilterGroup | null): boolean {
  const strip = (node: FilterNode): unknown => {
    if (node.kind === 'condition') return isCompleteCondition(node) ? [node.field, node.operator, node.value] : null;
    return [node.combinator, node.children.map(strip).filter((child) => child !== null)];
  };
  return JSON.stringify(a === null ? null : strip(a)) === JSON.stringify(b === null ? null : strip(b));
}
