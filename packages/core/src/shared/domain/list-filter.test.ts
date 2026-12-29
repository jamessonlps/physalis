import {
  FILTER_JSON_MAX,
  FILTER_MAX_DEPTH,
  FILTER_NODES_MAX,
  FILTER_TEXT_MAX,
  FILTER_VALUES_MAX,
  type FilterCombinator,
  type FilterCondition,
  type FilterFieldId,
  type FilterGroup,
  type FilterNode,
  type FilterOperator,
  type FilterValue,
} from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { DomainFailure } from './errors.ts';
import { fieldTypeOperators, nativeFilterOperators, normalizeListFilter, operatorNeedsValue, validateViewFilter } from './list-filter.ts';
import { normalizeListTasksInput } from '../../modules/tasks/index.ts';

const LIST_ID = '019a0000-0000-7000-8000-000000001100';
const STATUS_A = '019a0000-0000-7000-8000-000000001101';
const STATUS_B = '019a0000-0000-7000-8000-000000001102';
const TAG_A = '019a0000-0000-7000-8000-000000005001';
const FIELD_A = '019a0000-0000-7000-8000-000000004001';
const FIELD_REF: FilterFieldId = `field:${FIELD_A}`;
const TODAY = '2026-11-18';

let counter = 0;
function cond(field: FilterFieldId, operator: FilterOperator, value: FilterValue = null): FilterCondition {
  counter += 1;
  return { kind: 'condition', id: `c${String(counter)}`, field, operator, value };
}
function group(combinator: FilterCombinator, ...children: FilterNode[]): FilterGroup {
  counter += 1;
  return { kind: 'group', id: `g${String(counter)}`, combinator, children };
}

function failureOf(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should refuse the filter');
}

const issue = (path: (string | number)[], code: string) => ({ kind: 'validation', issues: [{ path, code }] });
const LIST_PATH = ['filters', 'filter'];
const normalize = (filter: FilterGroup | null | undefined, today: string | null = null) =>
  normalizeListFilter(filter, { path: LIST_PATH, today, requireToday: true });
const failAt = (child: FilterNode, today: string | null = TODAY) => failureOf(() => normalize(group('and', child), today));
const valueIssue = (field: FilterFieldId, operator: FilterOperator, value: FilterValue, code: string): void => {
  expect(failAt(cond(field, operator, value))).toEqual(issue([...LIST_PATH, 'children', 0, 'value'], code));
};

function nested(depth: number): FilterGroup {
  let node: FilterGroup = group('and', cond('priority', 'in', ['high']));
  for (let level = 0; level < depth; level += 1) node = group(level % 2 === 0 ? 'or' : 'and', node);
  return node;
}

describe('[core:filter-rules] normalization of the advanced filter', () => {
  it('[core:filter-rules] no filter, empty filter or one with only an incomplete condition is "no filter" (null)', () => {
    expect(normalize(undefined)).toBeNull();
    expect(normalize(null)).toBeNull();
    expect(normalize(group('and'))).toBeNull();
    const incomplete = group(
      'or',
      cond('priority', 'in', []),
      cond('title', 'contains', '   '),
      cond('estimate', 'gt', null),
      group('and', cond('status', 'in', [])),
    );
    expect(normalize(incomplete)).toBeNull();
  });

  it('[core:filter-rules] incomplete condition and group without a complete condition are dropped; the node ids too', () => {
    const filter = group(
      'and',
      cond('priority', 'in', ['high']),
      cond('title', 'contains', ''),
      group('or', cond('assignee', 'in', [])),
      group('or', cond('due', 'empty'), group('and')),
    );
    expect(normalize(filter)?.tree).toEqual({
      kind: 'group',
      combinator: 'and',
      children: [
        { kind: 'condition', field: 'priority', operator: 'in', value: ['high'] },
        { kind: 'group', combinator: 'or', children: [{ kind: 'condition', field: 'due', operator: 'empty', value: null }] },
      ],
    });
  });

  it('[core:filter-rules] value lists are dropped without repetition, in fixed order and with the ids in lowercase; the text is trimmed and in NFC', () => {
    const upper = STATUS_B.toUpperCase();
    const filter = group(
      'and',
      cond('status', 'in', [upper, STATUS_A, STATUS_B, STATUS_A]),
      cond('priority', 'not-in', ['none', 'urgent', 'none']),
      cond('title', 'contains', '  Café  '),
      cond(FIELD_REF, 'equals', ' Café'),
    );
    expect(normalize(filter)?.tree.children).toEqual([
      { kind: 'condition', field: 'status', operator: 'in', value: [STATUS_A, STATUS_B] },
      { kind: 'condition', field: 'priority', operator: 'not-in', value: ['none', 'urgent'] },
      { kind: 'condition', field: 'title', operator: 'contains', value: 'Café' },
      { kind: 'condition', field: FIELD_REF, operator: 'equals', value: 'Café' },
    ]);
  });

  it('[core:filter-rules] the table field x operator x value accepts each combination of the contract', () => {
    const accepted: FilterCondition[] = [
      cond('status', 'not-in', [STATUS_A]),
      cond('status-group', 'in', ['not-started', 'active', 'closed']),
      cond('priority', 'in', ['urgent', 'high', 'normal', 'none']),
      cond('type', 'in', ['task', 'bug', 'improvement', 'research', 'milestone']),
      cond('assignee', 'not-empty'),
      cond('tag', 'in', [TAG_A]),
      cond('tag', 'empty'),
      cond('due', 'before', '2026-11-18'),
      cond('due', 'overdue'),
      cond('start', 'after', '2026-02-28'),
      cond('estimate', 'eq', 90),
      cond('estimate', 'gt', 0.5),
      cond('title', 'equals', 'Review it'),
      cond('blocked', 'yes'),
      cond('blocked', 'no'),
      cond(FIELD_REF, 'in', [STATUS_A]),
      cond(FIELD_REF, 'contains', 'x'),
      cond(FIELD_REF, 'not-contains', 'x'),
      cond(FIELD_REF, 'eq', 1),
      cond(FIELD_REF, 'gt', 1),
      cond(FIELD_REF, 'lt', -3),
      cond(FIELD_REF, 'on', '2026-11-18'),
      cond(FIELD_REF, 'before', '2026-11-18'),
      cond(FIELD_REF, 'after', '2026-11-18'),
      cond(FIELD_REF, 'not-in', [STATUS_A]),
      cond(FIELD_REF, 'empty'),
      cond(FIELD_REF, 'not-empty'),
    ];
    const result = normalize(group('or', ...accepted), TODAY);
    expect(result?.tree.children).toHaveLength(accepted.length);
  });

  it('[core:filter-rules] field and operator outside the table are invalid_operator at operator, with the node path', () => {
    const at = (...indexes: number[]) => [...LIST_PATH, ...indexes.flatMap((index) => ['children', index]), 'operator'];
    expect(failAt(cond('status', 'contains', 'x'))).toEqual(issue(at(0), 'invalid_operator'));
    expect(failAt(cond('priority', 'empty'))).toEqual(issue(at(0), 'invalid_operator'));
    expect(failAt(cond('title', 'empty'))).toEqual(issue(at(0), 'invalid_operator'));
    expect(failAt(cond('start', 'overdue'))).toEqual(issue(at(0), 'invalid_operator'));
    expect(failAt(cond('blocked', 'in', []))).toEqual(issue(at(0), 'invalid_operator'));
    expect(failAt(cond(FIELD_REF, 'yes'))).toEqual(issue(at(0), 'invalid_operator'));
    expect(failAt(cond(FIELD_REF, 'overdue'))).toEqual(issue(at(0), 'invalid_operator'));
    expect(failureOf(() => normalize(group('and', group('or', cond('tag', 'contains', ''))), TODAY))).toEqual(
      issue(at(0, 0), 'invalid_operator'),
    );
  });

  it('[core:filter-rules] value that does not match the field shape is invalid_value at value', () => {
    valueIssue('status', 'in', 'x', 'invalid_value');
    valueIssue('status', 'in', ['not-a-uuid'], 'invalid_value');
    valueIssue('assignee', 'in', ['\u0000'], 'invalid_value');
    valueIssue('priority', 'in', ['low'], 'invalid_value');
    valueIssue('status-group', 'in', ['not_started'], 'invalid_value');
    valueIssue('type', 'in', ['epic'], 'invalid_value');
    valueIssue('due', 'on', '2026-02-30', 'invalid_value');
    valueIssue('due', 'on', 5, 'invalid_value');
    valueIssue('due', 'on', ['2026-11-18'], 'invalid_value');
    valueIssue('estimate', 'gt', '5', 'invalid_value');
    valueIssue('estimate', 'gt', 1e15 + 1, 'invalid_value');
    valueIssue('estimate', 'gt', Number.POSITIVE_INFINITY, 'invalid_value');
    valueIssue('title', 'contains', 5, 'invalid_value');
    valueIssue('title', 'contains', [], 'invalid_value');
    valueIssue(FIELD_REF, 'gt', 'abc', 'invalid_value');
    valueIssue(FIELD_REF, 'in', 'abc', 'invalid_value');
    valueIssue(FIELD_REF, 'on', '2026-13-01', 'invalid_value');
    valueIssue('assignee', 'empty', [], 'invalid_value');
    valueIssue('due', 'overdue', '2026-11-18', 'invalid_value');
    valueIssue('blocked', 'yes', 'sim', 'invalid_value');
    expect(normalize(group('and', cond('estimate', 'eq', 1e15)))).not.toBeNull();
    expect(normalize(group('and', cond('estimate', 'eq', -1e15)))).not.toBeNull();
  });

  it('[core:filter-rules] NUL in the text, in node id and text too long are rejected', () => {
    valueIssue('title', 'contains', 'a\u0000b', 'invalid_character');
    valueIssue(FIELD_REF, 'equals', '\u0000', 'invalid_character');
    expect(failAt({ ...cond('title', 'contains', 'x'), id: 'a\u0000' })).toEqual(
      issue([...LIST_PATH, 'children', 0, 'id'], 'invalid_character'),
    );
    expect(failureOf(() => normalize({ ...group('and', cond('title', 'contains', 'x')), id: '\u0000' }))).toEqual(
      issue([...LIST_PATH, 'id'], 'invalid_character'),
    );
    valueIssue('title', 'contains', 'a'.repeat(FILTER_TEXT_MAX + 1), 'filter_too_large');
    valueIssue('status', 'in', [STATUS_A.padEnd(FILTER_TEXT_MAX + 1, '0')], 'filter_too_large');
    valueIssue('status', 'in', Array.from({ length: FILTER_VALUES_MAX + 1 }, () => STATUS_A), 'filter_too_large');
    expect(normalize(group('and', cond('title', 'contains', 'a'.repeat(FILTER_TEXT_MAX))))).not.toBeNull();
  });

  it('[core:filter-rules] filter_too_deep: three group levels inside the root pass and four are rejected, at the path of the group that goes over the limit', () => {
    expect(FILTER_MAX_DEPTH).toBe(3);
    expect(normalize(nested(3))).not.toBeNull();
    const four = nested(4);
    expect(failureOf(() => normalize(four))).toEqual(
      issue([...LIST_PATH, 'children', 0, 'children', 0, 'children', 0, 'children', 0], 'filter_too_deep'),
    );
  });

  it('[core:filter-rules] filter_too_large: nodes, values and JSON above the limits', () => {
    const conditions = (count: number) => Array.from({ length: count }, () => cond('priority', 'in', ['high']));
    expect(normalize(group('and', ...conditions(FILTER_NODES_MAX - 1)))).not.toBeNull();
    expect(failureOf(() => normalize(group('and', ...conditions(FILTER_NODES_MAX))))).toEqual(issue(LIST_PATH, 'filter_too_large'));
    const json = group('and', cond('title', 'contains', 'x'.repeat(FILTER_TEXT_MAX)), cond('title', 'contains', 'y'.repeat(FILTER_TEXT_MAX)));
    const wide = group('and', ...Array.from({ length: 20 }, () => json));
    expect(JSON.stringify(wide).length).toBeGreaterThan(FILTER_JSON_MAX);
    expect(failureOf(() => normalize(wide))).toEqual(issue(LIST_PATH, 'filter_too_large'));
    const hugeAndBroken = group('and', ...Array.from({ length: 200 }, () => cond('status', 'contains', 'x')));
    expect(failureOf(() => normalize(hugeAndBroken))).toEqual(issue(LIST_PATH, 'filter_too_large'));
  });

  it('[core:filter-rules] today_required: a complete overdue without today is rejected at ["today"]; with today, or without overdue, it passes and an unused today is ignored', () => {
    const overdue = group('and', cond('due', 'overdue'));
    expect(failureOf(() => normalize(overdue, null))).toEqual(issue(['today'], 'today_required'));
    expect(normalize(overdue, TODAY)?.usesToday).toBe(true);
    const plain = group('and', cond('due', 'on', TODAY));
    expect(normalize(plain, null)?.usesToday).toBe(false);
    expect(normalize(plain, TODAY)?.usesToday).toBe(false);
    expect(normalize(group('and', cond('priority', 'in', [])), null)).toBeNull();
    expect(normalize(group('and', group('or', cond('title', 'contains', 'a'), cond('due', 'overdue'))), TODAY)?.usesToday).toBe(true);
  });

  it('[core:filter-rules] custom field conditions stay in fieldChecks, with the path of the operator in the original request', () => {
    const filter = group('and', cond('priority', 'in', ['high']), group('or', cond(FIELD_REF, 'contains', 'x'), cond(FIELD_REF, 'in', [])));
    expect(normalize(filter)?.fieldChecks).toEqual([
      { fieldId: FIELD_A, operator: 'contains', path: [...LIST_PATH, 'children', 1, 'children', 0, 'operator'] },
    ]);
  });

  it('[core:filter-rules] the operator table is the interface one: native, field types and operators without a value', () => {
    expect(nativeFilterOperators('status')).toEqual(['in', 'not-in']);
    expect(nativeFilterOperators('due')).toEqual(['on', 'before', 'after', 'overdue', 'empty', 'not-empty']);
    expect(nativeFilterOperators('field:x')).toBeUndefined();
    expect(fieldTypeOperators('dropdown')).toEqual(['in', 'not-in', 'empty', 'not-empty']);
    expect(fieldTypeOperators('date')).toEqual(['on', 'before', 'after', 'empty', 'not-empty']);
    expect(operatorNeedsValue('overdue')).toBe(false);
    expect(operatorNeedsValue('equals')).toBe(true);
  });
});

describe('[core:filter-rules] the filter in the list query and in the cursor hash', () => {
  const query = (filter: FilterGroup | null | undefined, today?: string | null, extra: Record<string, unknown> = {}) =>
    normalizeListTasksInput({ listId: LIST_ID, today, filters: { filter, ...extra } });

  it('[core:filter-rules] without a filter or without a complete condition the hash is the usual one, and today does not count', () => {
    const base = normalizeListTasksInput({ listId: LIST_ID });
    expect(base.filters.advanced).toBeNull();
    expect(base.today).toBeNull();
    for (const filter of [null, undefined, group('and'), group('or', cond('priority', 'in', []))]) {
      expect(query(filter, TODAY).queryHash).toBe(base.queryHash);
    }
  });

  it('[core:filter-rules] equivalent filters give the same hash: other order of values, node ids and an extra incomplete condition', () => {
    const base = query(group('and', cond('status', 'in', [STATUS_A, STATUS_B]), cond('title', 'contains', 'Café')));
    const equivalent = query(
      group('and', cond('status', 'in', [STATUS_B, STATUS_A, STATUS_B]), cond('tag', 'in', []), cond('title', 'contains', ' Café '), group('or')),
    );
    expect(equivalent.queryHash).toBe(base.queryHash);
    const swapped = query(group('and', cond('title', 'contains', 'Café'), cond('status', 'in', [STATUS_A, STATUS_B])));
    expect(swapped.queryHash).not.toBe(base.queryHash);
    expect(base.filters.advanced?.tree.children).toHaveLength(2);
  });

  it('[core:filter-rules] different filters give different hashes (field, operator, value, combinator and depth)', () => {
    const filters = [
      group('and', cond('status', 'in', [STATUS_A])),
      group('and', cond('status', 'not-in', [STATUS_A])),
      group('and', cond('status', 'in', [STATUS_B])),
      group('or', cond('status', 'in', [STATUS_A])),
      group('and', group('and', cond('status', 'in', [STATUS_A]))),
      group('and', cond('assignee', 'in', [STATUS_A])),
    ];
    const hashes = new Set([normalizeListTasksInput({ listId: LIST_ID }).queryHash, ...filters.map((filter) => query(filter).queryHash)]);
    expect(hashes.size).toBe(filters.length + 1);
  });

  it('[core:filter-rules] today only enters the hash and the query when the filter uses overdue', () => {
    const overdue = group('and', cond('due', 'overdue'));
    const a = query(overdue, '2026-11-18');
    const b = query(overdue, '2026-11-19');
    expect(a.today).toBe('2026-11-18');
    expect(a.queryHash).not.toBe(b.queryHash);
    const plain = group('and', cond('priority', 'in', ['high']));
    expect(query(plain, '2026-11-18').queryHash).toBe(query(plain, '2026-11-19').queryHash);
    expect(query(plain, '2026-11-18').today).toBeNull();
    expect(failureOf(() => query(overdue))).toEqual(issue(['today'], 'today_required'));
  });

  it('[core:filter-rules] the filter comes in filters.filter and the errors come out on that path; today outside the format is rejected', () => {
    expect(failureOf(() => query(group('and', cond('status', 'contains', 'x'))))).toEqual(
      issue(['filters', 'filter', 'children', 0, 'operator'], 'invalid_operator'),
    );
    expect(failureOf(() => normalizeListTasksInput({ listId: LIST_ID, today: '18/11/2026' }))).toEqual(issue(['today'], 'invalid_format'));
  });
});

describe('[core:filter-rules] the same rules in the saved view', () => {
  it('[core:filter-rules] validateViewFilter accepts null and a valid filter (with overdue, without today) and does not check ids', () => {
    expect(() => {
      validateViewFilter(null, ['options', 'filter']);
    }).not.toThrow();
    expect(() => {
      validateViewFilter(group('and', cond('due', 'overdue'), cond('tag', 'in', [TAG_A]), cond(FIELD_REF, 'equals', 'x')), ['options', 'filter']);
    }).not.toThrow();
  });

  it('[core:filter-rules] validateViewFilter rejects at the options.filter path', () => {
    const run = (filter: FilterGroup) =>
      failureOf(() => {
        validateViewFilter(filter, ['options', 'filter']);
      });
    expect(run(group('and', cond('title', 'in', ['x'])))).toEqual(issue(['options', 'filter', 'children', 0, 'operator'], 'invalid_operator'));
    expect(run(nested(4))).toEqual(
      issue(['options', 'filter', 'children', 0, 'children', 0, 'children', 0, 'children', 0], 'filter_too_deep'),
    );
  });
});
