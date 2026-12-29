import { m } from '@physalis/i18n';

export type FilterCombinator = 'and' | 'or';

export const FILTER_COMBINATOR_LABEL: Record<FilterCombinator, string> = { and: m.lists.combinatorAnd, or: m.lists.combinatorOr };

export type FilterFieldId =
  | 'status'
  | 'status-group'
  | 'priority'
  | 'type'
  | 'assignee'
  | 'tag'
  | 'due'
  | 'start'
  | 'estimate'
  | 'title'
  | 'blocked'
  | `field:${string}`;

export type FilterOperator =
  | 'in'
  | 'not-in'
  | 'contains'
  | 'not-contains'
  | 'equals'
  | 'eq'
  | 'gt'
  | 'lt'
  | 'on'
  | 'before'
  | 'after'
  | 'overdue'
  | 'empty'
  | 'not-empty'
  | 'yes'
  | 'no';

export type FilterValue = string[] | string | number | null;

export interface FilterCondition {
  kind: 'condition';
  id: string;
  field: FilterFieldId;
  operator: FilterOperator;
  value: FilterValue;
}

export interface FilterGroup {
  kind: 'group';
  id: string;
  combinator: FilterCombinator;
  children: FilterNode[];
}

export type FilterNode = FilterCondition | FilterGroup;
