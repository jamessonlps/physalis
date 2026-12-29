import './zod-runtime.ts';
import { z } from 'zod';

export const FILTER_MAX_DEPTH = 3;
export const FILTER_NODES_MAX = 30;
export const FILTER_VALUES_MAX = 50;
export const FILTER_TEXT_MAX = 200;
export const FILTER_JSON_MAX = 6000;
export const FILTER_ID_MAX = 64;

export const FILTER_COMBINATORS = ['and', 'or'] as const;
export type FilterCombinator = (typeof FILTER_COMBINATORS)[number];

export const FILTER_NATIVE_FIELDS = [
  'status',
  'status-group',
  'priority',
  'type',
  'assignee',
  'tag',
  'due',
  'start',
  'estimate',
  'title',
  'blocked',
] as const;

export const FILTER_FIELD_PREFIX = 'field:';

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

export const FILTER_OPERATORS = [
  'in',
  'not-in',
  'contains',
  'not-contains',
  'equals',
  'eq',
  'gt',
  'lt',
  'on',
  'before',
  'after',
  'overdue',
  'empty',
  'not-empty',
  'yes',
  'no',
] as const;
export type FilterOperator = (typeof FILTER_OPERATORS)[number];

export type FilterValue = string[] | string | number | null;

export type FilterCondition = {
  kind: 'condition';
  id: string;
  field: FilterFieldId;
  operator: FilterOperator;
  value: FilterValue;
};

export type FilterGroup = {
  kind: 'group';
  id: string;
  combinator: FilterCombinator;
  children: FilterNode[];
};

export type FilterNode = FilterCondition | FilterGroup;

const FilterNodeId = z.string().min(1).max(FILTER_ID_MAX);

const FilterField = z.union([z.enum(FILTER_NATIVE_FIELDS), z.templateLiteral([FILTER_FIELD_PREFIX, z.uuid()])]);

const FilterConditionSchema: z.ZodType<FilterCondition> = z.strictObject({
  kind: z.literal('condition'),
  id: FilterNodeId,
  field: FilterField,
  operator: z.enum(FILTER_OPERATORS),
  value: z.union([z.array(z.string()), z.string(), z.number(), z.null()]),
}).meta({ id: 'FilterCondition' });

const FilterGroupSchema: z.ZodType<FilterGroup> = z.strictObject({
  kind: z.literal('group'),
  id: FilterNodeId,
  combinator: z.enum(FILTER_COMBINATORS),
  children: z.array(z.lazy(() => FilterNodeSchema)),
}).meta({ id: 'FilterGroup' });

const FilterNodeSchema: z.ZodType<FilterNode> = z.union([FilterConditionSchema, FilterGroupSchema]).meta({ id: 'FilterNode' });

export const FilterGroup: z.ZodType<FilterGroup> = FilterGroupSchema;
export const FilterCondition: z.ZodType<FilterCondition> = FilterConditionSchema;
export const FilterNode: z.ZodType<FilterNode> = FilterNodeSchema;
