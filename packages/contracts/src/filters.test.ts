import { describe, expect, it } from 'vitest';
import {
  FILTER_FIELD_PREFIX,
  FILTER_ID_MAX,
  FILTER_JSON_MAX,
  FILTER_MAX_DEPTH,
  FILTER_NATIVE_FIELDS,
  FILTER_NODES_MAX,
  FILTER_OPERATORS,
  FILTER_TEXT_MAX,
  FILTER_VALUES_MAX,
  FilterGroup,
  ListTasksInput,
  SaveOriginViewInput,
  ViewOptions,
  type FilterGroup as FilterGroupType,
} from './index.ts';

const LIST = '019a0000-0000-7000-8000-000000001100';
const FIELD = '019a0000-0000-7000-8000-000000004001';
const STATUS = '019a0000-0000-7000-8000-000000001101';

const FILTER: FilterGroupType = {
  kind: 'group',
  id: 'root',
  combinator: 'and',
  children: [
    { kind: 'condition', id: 'a', field: 'priority', operator: 'in', value: ['urgent', 'none'] },
    {
      kind: 'group',
      id: 'b',
      combinator: 'or',
      children: [
        { kind: 'condition', id: 'c', field: 'tag', operator: 'empty', value: null },
        { kind: 'condition', id: 'd', field: `field:${FIELD}`, operator: 'contains', value: 'text' },
        { kind: 'condition', id: 'e', field: 'estimate', operator: 'gt', value: 30 },
        { kind: 'condition', id: 'f', field: 'status', operator: 'not-in', value: [STATUS] },
        { kind: 'group', id: 'g', combinator: 'and', children: [] },
      ],
    },
  ],
};

const OPTIONS = {
  version: 1,
  sort: 'manual',
  groupBy: 'status',
  columns: [],
  priorities: [],
  types: [],
  showClosed: false,
  tagIds: [],
  cardFieldIds: [],
  query: '',
  filter: null,
} as const;

describe('advanced filter contract', () => {
  it('[contracts:advanced-filter] the filter with nested groups passes as it is, without conversion, and comes out the same', () => {
    expect(FilterGroup.parse(FILTER)).toEqual(FILTER);
  });

  it('[contracts:advanced-filter] the limits and the lists of fields and operators are the ones from the brief', () => {
    expect([FILTER_MAX_DEPTH, FILTER_NODES_MAX, FILTER_VALUES_MAX, FILTER_TEXT_MAX, FILTER_JSON_MAX, FILTER_ID_MAX]).toEqual([3, 30, 50, 200, 6000, 64]);
    expect(FILTER_FIELD_PREFIX).toBe('field:');
    expect(FILTER_NATIVE_FIELDS).toHaveLength(11);
    expect(FILTER_OPERATORS).toHaveLength(16);
  });

  it('[contracts:advanced-filter] a field, operator and value outside the contract, an empty or too large id, and an extra field are refused', () => {
    const condition = FILTER.children[0];
    const withCondition = (patch: Record<string, unknown>) => ({ ...FILTER, children: [{ ...condition, ...patch }] });
    expect(FilterGroup.safeParse(withCondition({ field: 'status-x' })).success).toBe(false);
    expect(FilterGroup.safeParse(withCondition({ field: 'field:not-a-uuid' })).success).toBe(false);
    expect(FilterGroup.safeParse(withCondition({ field: `field:${FIELD}` })).success).toBe(true);
    expect(FilterGroup.safeParse(withCondition({ operator: 'starts-with' })).success).toBe(false);
    expect(FilterGroup.safeParse(withCondition({ value: { a: 1 } })).success).toBe(false);
    expect(FilterGroup.safeParse(withCondition({ value: [1] })).success).toBe(false);
    expect(FilterGroup.safeParse(withCondition({ value: undefined })).success).toBe(false);
    expect(FilterGroup.safeParse(withCondition({ id: '' })).success).toBe(false);
    expect(FilterGroup.safeParse(withCondition({ id: 'x'.repeat(FILTER_ID_MAX + 1) })).success).toBe(false);
    expect(FilterGroup.safeParse(withCondition({ id: 'x'.repeat(FILTER_ID_MAX) })).success).toBe(true);
    expect(FilterGroup.safeParse(withCondition({ extra: true })).success).toBe(false);
    expect(FilterGroup.safeParse({ ...FILTER, combinator: 'xor' }).success).toBe(false);
    expect(FilterGroup.safeParse({ ...FILTER, extra: 1 }).success).toBe(false);
    expect(FilterGroup.safeParse({ ...FILTER, kind: 'condition' }).success).toBe(false);
    expect(FilterGroup.safeParse({ kind: 'group', id: 'x', combinator: 'and' }).success).toBe(false);
    const innerBroken = { ...FILTER, children: [{ ...FILTER.children[1], children: [{ kind: 'condition', id: 'z', field: 'priority', operator: 'in' }] }] };
    expect(FilterGroup.safeParse(innerBroken).success).toBe(false);
  });

  it('[contracts:advanced-filter] ViewOptions accepts the filter and null, and keeps refusing an object that is not a group and a missing field', () => {
    expect(ViewOptions.parse({ ...OPTIONS, filter: FILTER }).filter).toEqual(FILTER);
    expect(ViewOptions.parse(OPTIONS).filter).toBeNull();
    expect(ViewOptions.safeParse({ ...OPTIONS, filter: { a: 1 } }).success).toBe(false);
    expect(ViewOptions.safeParse({ ...OPTIONS, filter: {} }).success).toBe(false);
    expect(ViewOptions.safeParse({ ...OPTIONS, filter: undefined }).success).toBe(false);
    const withoutFilter = Object.fromEntries(Object.entries(OPTIONS).filter(([key]) => key !== 'filter'));
    expect(ViewOptions.safeParse(withoutFilter).success).toBe(false);
    expect(SaveOriginViewInput.parse({ kind: 'list', expectedRevision: null, options: { ...OPTIONS, filter: FILTER } }).options.filter).toEqual(FILTER);
  });

  it('[contracts:advanced-filter] ListTasksInput accepts filter and today; without them it still holds, and today must be a date', () => {
    const parsed = ListTasksInput.parse({ listId: LIST, today: '2026-11-18', filters: { filter: FILTER } });
    expect(parsed.filters.filter).toEqual(FILTER);
    expect(parsed.today).toBe('2026-11-18');
    expect(ListTasksInput.parse({ listId: LIST, filters: { filter: null }, today: null })).toMatchObject({ today: null, filters: { filter: null } });
    expect(ListTasksInput.parse({ listId: LIST }).filters.filter).toBeUndefined();
    expect(ListTasksInput.safeParse({ listId: LIST, today: '18/11/2026' }).success).toBe(false);
    expect(ListTasksInput.safeParse({ listId: LIST, filters: { filter: { kind: 'group' } } }).success).toBe(false);
  });
});
