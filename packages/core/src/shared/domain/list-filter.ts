import {
  FILTER_FIELD_PREFIX,
  FILTER_JSON_MAX,
  FILTER_MAX_DEPTH,
  FILTER_NODES_MAX,
  FILTER_TEXT_MAX,
  FILTER_VALUES_MAX,
  FieldId,
  IsoDate,
  PRIORITY_FILTER_VALUES,
  STATUS_GROUPS,
  TASK_TYPES,
  validation,
  type FieldType,
  type FilterCombinator,
  type FilterFieldId,
  type FilterGroup,
  type FilterNode,
  type FilterOperator,
  type FilterValue,
  type ValidationIssue,
} from '@physalis/contracts';
import { z } from 'zod';
import { DomainFailure } from './errors.ts';
import { hasNul } from './text.ts';

export type CanonicalCondition = {
  readonly kind: 'condition';
  readonly field: FilterFieldId;
  readonly operator: FilterOperator;
  readonly value: FilterValue;
};

export type CanonicalGroup = {
  readonly kind: 'group';
  readonly combinator: FilterCombinator;
  readonly children: readonly CanonicalNode[];
};

export type CanonicalNode = CanonicalCondition | CanonicalGroup;

export interface FieldCheck {
  readonly fieldId: FieldId;
  readonly operator: FilterOperator;
  readonly path: readonly (string | number)[];
}

export interface NormalizedListFilter {
  readonly tree: CanonicalGroup;
  readonly usesToday: boolean;
  readonly fieldChecks: readonly FieldCheck[];
}

const NATIVE_OPERATORS: Record<string, readonly FilterOperator[]> = {
  status: ['in', 'not-in'],
  'status-group': ['in', 'not-in'],
  priority: ['in', 'not-in'],
  type: ['in', 'not-in'],
  assignee: ['in', 'not-in', 'empty', 'not-empty'],
  tag: ['in', 'not-in', 'empty', 'not-empty'],
  due: ['on', 'before', 'after', 'overdue', 'empty', 'not-empty'],
  start: ['on', 'before', 'after', 'empty', 'not-empty'],
  estimate: ['eq', 'gt', 'lt', 'empty', 'not-empty'],
  title: ['contains', 'not-contains', 'equals'],
  blocked: ['yes', 'no'],
};

const FIELD_TYPE_OPERATORS: Record<FieldType, readonly FilterOperator[]> = {
  dropdown: ['in', 'not-in', 'empty', 'not-empty'],
  text: ['contains', 'not-contains', 'equals', 'empty', 'not-empty'],
  number: ['eq', 'gt', 'lt', 'empty', 'not-empty'],
  date: ['on', 'before', 'after', 'empty', 'not-empty'],
};

export function nativeFilterOperators(field: string): readonly FilterOperator[] | undefined {
  return NATIVE_OPERATORS[field];
}

export function fieldTypeOperators(type: FieldType): readonly FilterOperator[] {
  return FIELD_TYPE_OPERATORS[type];
}

const NO_VALUE_OPERATORS: readonly FilterOperator[] = ['overdue', 'empty', 'not-empty', 'yes', 'no'];

export function operatorNeedsValue(operator: FilterOperator): boolean {
  return !NO_VALUE_OPERATORS.includes(operator);
}

const TEXT_OPERATORS: readonly FilterOperator[] = ['contains', 'not-contains', 'equals'];
const NUMBER_OPERATORS: readonly FilterOperator[] = ['eq', 'gt', 'lt'];
const DATE_OPERATORS: readonly FilterOperator[] = ['on', 'before', 'after'];

type ValueShape =
  | { readonly kind: 'ids' }
  | { readonly kind: 'enum'; readonly allowed: readonly string[] }
  | { readonly kind: 'text' }
  | { readonly kind: 'number' }
  | { readonly kind: 'date' };

function shapeOf(field: string, operator: FilterOperator): ValueShape {
  switch (field) {
    case 'status-group':
      return { kind: 'enum', allowed: STATUS_GROUPS.map((group) => group.replace('_', '-')) };
    case 'priority':
      return { kind: 'enum', allowed: PRIORITY_FILTER_VALUES };
    case 'type':
      return { kind: 'enum', allowed: TASK_TYPES };
    case 'title':
      return { kind: 'text' };
    case 'estimate':
      return { kind: 'number' };
    case 'due':
    case 'start':
      return { kind: 'date' };
    case 'status':
    case 'assignee':
    case 'tag':
      return { kind: 'ids' };
  }
  if (TEXT_OPERATORS.includes(operator)) return { kind: 'text' };
  if (NUMBER_OPERATORS.includes(operator)) return { kind: 'number' };
  if (DATE_OPERATORS.includes(operator)) return { kind: 'date' };
  return { kind: 'ids' };
}

const Uuid = z.uuid();
const NUMBER_LIMIT = 1e15;

type Path = readonly (string | number)[];

type Checked = { readonly kind: 'dropped' } | { readonly kind: 'kept'; readonly condition: CanonicalCondition };

function listValue(shape: ValueShape, value: readonly string[]): string[] | null {
  const items = value.map((item) => (shape.kind === 'ids' ? item.toLowerCase() : item));
  const valid = items.every((item) => (shape.kind === 'enum' ? shape.allowed.includes(item) : Uuid.safeParse(item).success));
  return valid ? [...new Set(items)].sort((a, b) => (a < b ? -1 : 1)) : null;
}

function checkCondition(node: Extract<FilterNode, { kind: 'condition' }>, path: Path, issues: ValidationIssue[]): Checked {
  const { field, operator, value } = node;
  const operatorOk = field.startsWith(FILTER_FIELD_PREFIX)
    ? !['yes', 'no', 'overdue'].includes(operator)
    : NATIVE_OPERATORS[field]?.includes(operator) === true;
  if (!operatorOk) {
    issues.push({ path: [...path, 'operator'], code: 'invalid_operator' });
    return { kind: 'dropped' };
  }
  const valuePath = [...path, 'value'];
  const asCondition = (normalized: FilterValue): Checked => ({ kind: 'kept', condition: { kind: 'condition', field, operator, value: normalized } });
  if (!operatorNeedsValue(operator)) {
    if (value !== null) {
      issues.push({ path: valuePath, code: 'invalid_value' });
      return { kind: 'dropped' };
    }
    return asCondition(null);
  }
  if (value === null) return { kind: 'dropped' };
  const shape = shapeOf(field, operator);
  if (shape.kind === 'ids' || shape.kind === 'enum') {
    if (!Array.isArray(value)) {
      issues.push({ path: valuePath, code: 'invalid_value' });
      return { kind: 'dropped' };
    }
    if (value.length > FILTER_VALUES_MAX || value.some((item) => item.length > FILTER_TEXT_MAX)) {
      issues.push({ path: valuePath, code: 'filter_too_large' });
      return { kind: 'dropped' };
    }
    const list = listValue(shape, value);
    if (list === null) {
      issues.push({ path: valuePath, code: 'invalid_value' });
      return { kind: 'dropped' };
    }
    return list.length === 0 ? { kind: 'dropped' } : asCondition(list);
  }
  if (shape.kind === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > NUMBER_LIMIT) {
      issues.push({ path: valuePath, code: 'invalid_value' });
      return { kind: 'dropped' };
    }
    return asCondition(value);
  }
  if (typeof value !== 'string') {
    issues.push({ path: valuePath, code: 'invalid_value' });
    return { kind: 'dropped' };
  }
  if (value.length > FILTER_TEXT_MAX) {
    issues.push({ path: valuePath, code: 'filter_too_large' });
    return { kind: 'dropped' };
  }
  if (shape.kind === 'date') {
    if (!IsoDate.safeParse(value).success) {
      issues.push({ path: valuePath, code: 'invalid_value' });
      return { kind: 'dropped' };
    }
    return asCondition(value);
  }
  const text = value.normalize('NFC').trim();
  if (hasNul(text)) {
    issues.push({ path: valuePath, code: 'invalid_character' });
    return { kind: 'dropped' };
  }
  return text === '' ? { kind: 'dropped' } : asCondition(text);
}

function measure(group: FilterGroup): { depth: number; nodes: number } {
  let depth = 0;
  let nodes = 1;
  for (const child of group.children) {
    if (child.kind === 'condition') {
      nodes += 1;
      continue;
    }
    const inner = measure(child);
    depth = Math.max(depth, inner.depth + 1);
    nodes += inner.nodes;
  }
  return { depth, nodes };
}

function deepGroupPath(group: FilterGroup, path: Path, depth: number): Path | null {
  if (depth > FILTER_MAX_DEPTH) return path;
  for (const [index, child] of group.children.entries()) {
    if (child.kind === 'group') {
      const found = deepGroupPath(child, [...path, 'children', index], depth + 1);
      if (found !== null) return found;
    }
  }
  return null;
}

interface Walk {
  readonly issues: ValidationIssue[];
  readonly checks: FieldCheck[];
  usesToday: boolean;
}

function walk(group: FilterGroup, path: Path, state: Walk): CanonicalGroup | null {
  const children: CanonicalNode[] = [];
  if (hasNul(group.id)) state.issues.push({ path: [...path, 'id'], code: 'invalid_character' });
  for (const [index, child] of group.children.entries()) {
    const childPath = [...path, 'children', index];
    if (child.kind === 'condition' && hasNul(child.id)) state.issues.push({ path: [...childPath, 'id'], code: 'invalid_character' });
    if (child.kind === 'group') {
      const inner = walk(child, childPath, state);
      if (inner !== null) children.push(inner);
      continue;
    }
    const checked = checkCondition(child, childPath, state.issues);
    if (checked.kind === 'dropped') continue;
    const { condition } = checked;
    if (condition.operator === 'overdue') state.usesToday = true;
    if (condition.field.startsWith(FILTER_FIELD_PREFIX)) {
      const fieldId = FieldId.parse(condition.field.slice(FILTER_FIELD_PREFIX.length).toLowerCase());
      state.checks.push({ fieldId, operator: condition.operator, path: [...childPath, 'operator'] });
      children.push({ ...condition, field: `${FILTER_FIELD_PREFIX}${fieldId}` });
      continue;
    }
    children.push(condition);
  }
  return children.length === 0 ? null : { kind: 'group', combinator: group.combinator, children };
}

export function normalizeListFilter(
  filter: FilterGroup | null | undefined,
  options: { readonly path: Path; readonly today: string | null | undefined; readonly requireToday: boolean },
): NormalizedListFilter | null {
  if (filter === null || filter === undefined) return null;
  const { path } = options;
  const fail = (code: string, at: Path): never => {
    throw new DomainFailure(validation([{ path: [...at], code }]));
  };
  if (JSON.stringify(filter).length > FILTER_JSON_MAX) return fail('filter_too_large', path);
  const deep = deepGroupPath(filter, path, 0);
  if (deep !== null) return fail('filter_too_deep', deep);
  if (measure(filter).nodes > FILTER_NODES_MAX) return fail('filter_too_large', path);
  const state: Walk = { issues: [], checks: [], usesToday: false };
  const tree = walk(filter, path, state);
  if (options.requireToday && state.usesToday && (options.today === null || options.today === undefined)) {
    state.issues.push({ path: ['today'], code: 'today_required' });
  }
  if (state.issues.length > 0) throw new DomainFailure(validation(state.issues));
  return tree === null ? null : { tree, usesToday: state.usesToday, fieldChecks: state.checks };
}

export function validateViewFilter(filter: FilterGroup | null, path: Path): void {
  normalizeListFilter(filter, { path, today: null, requireToday: false });
}
