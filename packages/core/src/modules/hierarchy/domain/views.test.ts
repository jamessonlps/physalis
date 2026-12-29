import { ViewOptions } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { DomainFailure } from '../../../shared/domain/index.ts';
import {
  fieldIdOfRef,
  normalizeCreateViewInput,
  normalizeDeleteViewInput,
  normalizeListViewsInput,
  normalizeSaveOriginViewInput,
  normalizeUpdateViewInput,
  normalizeViewName,
  normalizeViewOptions,
  pruneFieldFromOptions,
  pruneTagFromOptions,
  referenceIssues,
  viewReferences,
} from './views.ts';

const LIST = '019a0000-0000-7000-8000-000000001100';
const VIEW = '019a0000-0000-7000-8000-000000007001';
const TAG_A = '019a0000-0000-7000-8000-000000004001';
const TAG_B = '019a0000-0000-7000-8000-000000004002';
const FIELD_A = '019a0000-0000-7000-8000-000000006001';
const FIELD_B = '019a0000-0000-7000-8000-000000006002';

const BASE = {
  version: 1,
  sort: 'manual',
  groupBy: 'status',
  columns: ['priority', 'due'],
  priorities: [],
  types: [],
  showClosed: true,
  tagIds: [],
  cardFieldIds: [],
  query: '',
  filter: null,
};
const options = (patch: Record<string, unknown> = {}): ViewOptions => ViewOptions.parse({ ...BASE, ...patch });

function failureOf(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should refuse the request');
}

const validation = (...issues: { path: (string | number)[]; code: string }[]) => ({ kind: 'validation', issues });

describe('[core:view-rules] normalized name and options', () => {
  it('[core:view-rules] the name goes to NFC, repeating another view\'s name is allowed, and NUL or more than 100 characters is refused', () => {
    expect(normalizeViewName('Café')).toBe('Café');
    expect(normalizeViewName('List')).toBe('List');
    expect(failureOf(() => normalizeViewName('a\u0000b'))).toEqual(validation({ path: ['name'], code: 'invalid_character' }));
    expect(failureOf(() => normalizeViewName('a'.repeat(101)))).toEqual(validation({ path: ['name'], code: 'too_big' }));
  });

  it('[core:view-rules] the search goes to NFC and NUL in it is refused, because jsonb does not store it', () => {
    expect(normalizeViewOptions(options({ query: 'café' })).query).toBe('café');
    expect(failureOf(() => normalizeViewOptions(options({ query: 'a\u0000' })))).toEqual(validation({ path: ['options', 'query'], code: 'invalid_character' }));
  });

  it('[core:filter-rules] the view\'s advanced filter goes through the static rules, on the options.filter path, and is stored as it came (ids and incomplete condition included)', () => {
    const filter = {
      kind: 'group',
      id: 'root',
      combinator: 'or',
      children: [
        { kind: 'condition', id: 'a', field: 'due', operator: 'overdue', value: null },
        { kind: 'condition', id: 'b', field: 'tag', operator: 'in', value: [] },
        { kind: 'condition', id: 'c', field: `field:${FIELD_A}`, operator: 'equals', value: 'x' },
      ],
    };
    expect(normalizeViewOptions(options({ filter })).filter).toEqual(filter);
    const broken = { ...filter, children: [{ kind: 'condition', id: 'a', field: 'title', operator: 'yes', value: null }] };
    expect(failureOf(() => normalizeViewOptions(options({ filter: broken })))).toEqual(
      validation({ path: ['options', 'filter', 'children', 0, 'operator'], code: 'invalid_operator' }),
    );
    expect(failureOf(() => normalizeCreateViewInput(LIST, { kind: 'list', name: 'x', options: options({ filter: broken }) }))).toEqual(
      validation({ path: ['options', 'filter', 'children', 0, 'operator'], code: 'invalid_operator' }),
    );
  });

  it('[core:view-rules] a repeated value in columns, card fields, tags, priorities and types is duplicate_value at the index of the repetition', () => {
    const dup = (patch: Record<string, unknown>) => failureOf(() => normalizeViewOptions(options(patch)));

    expect(dup({ columns: ['due', 'priority', 'due'] })).toEqual(validation({ path: ['options', 'columns', 2], code: 'duplicate_value' }));
    expect(dup({ cardFieldIds: [FIELD_A, FIELD_A] })).toEqual(validation({ path: ['options', 'cardFieldIds', 1], code: 'duplicate_value' }));
    expect(dup({ tagIds: [TAG_A, TAG_B, TAG_A] })).toEqual(validation({ path: ['options', 'tagIds', 2], code: 'duplicate_value' }));
    expect(dup({ priorities: ['high', 'high'] })).toEqual(validation({ path: ['options', 'priorities', 1], code: 'duplicate_value' }));
    expect(dup({ types: ['bug', 'task', 'bug'] })).toEqual(validation({ path: ['options', 'types', 2], code: 'duplicate_value' }));
    expect(normalizeViewOptions(options({ columns: ['due', 'priority'], tagIds: [TAG_A, TAG_B] })).columns).toEqual(['due', 'priority']);
  });

  it('[core:view-rules] create normalizes the name and options and validates the list; update without name nor options is empty_update', () => {
    expect(normalizeCreateViewInput(LIST, { kind: 'board', name: 'Café', options: BASE })).toEqual({ listId: LIST, kind: 'board', name: 'Café', options: BASE });
    expect(failureOf(() => normalizeCreateViewInput('x', { kind: 'board', name: 'a', options: BASE }))).toEqual(validation({ path: ['listId'], code: 'invalid_format' }));
    expect(failureOf(() => normalizeCreateViewInput(LIST, { kind: 'board', name: 'a', options: { ...BASE, version: 3 } }))).toEqual(
      validation({ path: ['options', 'version'], code: 'invalid_value' }),
    );
    expect(failureOf(() => normalizeUpdateViewInput(LIST, VIEW, { expectedRevision: 1 }))).toEqual(validation({ path: [], code: 'empty_update' }));
    expect(failureOf(() => normalizeUpdateViewInput(LIST, 'x', { expectedRevision: 1, name: 'a' }))).toEqual(validation({ path: ['viewId'], code: 'invalid_format' }));
  });

  it('[core:view-rules] update takes all the fields present (null when omitted), and saving the origin accepts a null revision', () => {
    expect(normalizeUpdateViewInput(LIST, VIEW, { expectedRevision: 2, name: 'New' })).toEqual({ listId: LIST, viewId: VIEW, expectedRevision: 2, name: 'New', options: null });
    expect(normalizeUpdateViewInput(LIST, VIEW, { expectedRevision: 2, options: BASE })).toEqual({ listId: LIST, viewId: VIEW, expectedRevision: 2, name: null, options: BASE });
    expect(normalizeSaveOriginViewInput(LIST, { kind: 'list', expectedRevision: null, options: BASE })).toEqual({ listId: LIST, kind: 'list', expectedRevision: null, options: BASE });
    expect(failureOf(() => normalizeSaveOriginViewInput(LIST, { kind: 'list', options: BASE }))).toEqual(validation({ path: ['expectedRevision'], code: 'invalid_type' }));
    expect(normalizeDeleteViewInput(LIST, VIEW)).toEqual({ listId: LIST, viewId: VIEW });
    expect(failureOf(() => normalizeDeleteViewInput(LIST, 'x'))).toEqual(validation({ path: ['viewId'], code: 'invalid_format' }));
    expect(normalizeListViewsInput(LIST)).toEqual({ listId: LIST });
    expect(failureOf(() => normalizeListViewsInput('x'))).toEqual(validation({ path: ['listId'], code: 'invalid_format' }));
  });
});

describe('[core:view-rules] what the options cite', () => {
  it('[core:view-rules] fieldIdOfRef returns the field id from field:<id> and null for the native ones', () => {
    expect(fieldIdOfRef(`field:${FIELD_A}`)).toBe(FIELD_A);
    expect(fieldIdOfRef('priority')).toBeNull();
  });

  it('[core:view-rules] viewReferences gathers tags and fields of columns, card and grouping, without repeats and in id order', () => {
    const refs = viewReferences(
      options({ tagIds: [TAG_B, TAG_A], columns: ['priority', `field:${FIELD_B}`], cardFieldIds: [FIELD_A, FIELD_B], groupBy: `field:${FIELD_A}` }),
    );

    expect(refs).toEqual({ tagIds: [TAG_A, TAG_B], fieldIds: [FIELD_A, FIELD_B] });
    expect(viewReferences(options())).toEqual({ tagIds: [], fieldIds: [] });
  });

  it('[core:view-rules] referenceIssues finds unknown_tag, unknown_field (column, card and grouping) and invalid_group_by (field that is not a dropdown), each at the right index', () => {
    const known = new Map<string, 'text' | 'dropdown'>([
      [FIELD_A, 'dropdown'],
      [FIELD_B, 'text'],
    ]);
    const ghost = '019a0000-0000-7000-8000-00000000dead';

    expect(referenceIssues(options({ tagIds: [TAG_A, ghost], columns: ['priority', `field:${ghost}`], cardFieldIds: [FIELD_A, ghost] }), new Set([TAG_A]), known)).toEqual([
      { path: ['options', 'tagIds', 1], code: 'unknown_tag' },
      { path: ['options', 'columns', 1], code: 'unknown_field' },
      { path: ['options', 'cardFieldIds', 1], code: 'unknown_field' },
    ]);
    expect(referenceIssues(options({ groupBy: `field:${ghost}` }), new Set(), known)).toEqual([{ path: ['options', 'groupBy'], code: 'unknown_field' }]);
    expect(referenceIssues(options({ groupBy: `field:${FIELD_B}` }), new Set(), known)).toEqual([{ path: ['options', 'groupBy'], code: 'invalid_group_by' }]);
    expect(referenceIssues(options({ groupBy: `field:${FIELD_A}`, columns: [`field:${FIELD_B}`] }), new Set(), known)).toEqual([]);
    expect(referenceIssues(options({ groupBy: 'tag' }), new Set(), new Map())).toEqual([]);
  });
});

describe('[core:view-rules] the prunes', () => {
  it('[core:view-rules] pruneTagFromOptions removes the id from tagIds, leaves groupBy tag and returns the same object when the tag is not cited', () => {
    const cited = options({ tagIds: [TAG_A, TAG_B], groupBy: 'tag' });
    const other = options({ tagIds: [TAG_B] });

    expect(pruneTagFromOptions(cited, TAG_A)).toEqual({ ...cited, tagIds: [TAG_B] });
    expect(pruneTagFromOptions(cited, TAG_A).groupBy).toBe('tag');
    expect(pruneTagFromOptions(other, TAG_A)).toBe(other);
    expect(pruneTagFromOptions(options({ groupBy: 'tag' }), TAG_A).groupBy).toBe('tag');
  });

  it('[core:view-rules] pruneFieldFromOptions removes the column and the card field and sets the grouping by that field back to status', () => {
    const cited = options({ columns: ['priority', `field:${FIELD_A}`, `field:${FIELD_B}`], cardFieldIds: [FIELD_A, FIELD_B], groupBy: `field:${FIELD_A}` });

    expect(pruneFieldFromOptions(cited, FIELD_A)).toEqual({ ...cited, columns: ['priority', `field:${FIELD_B}`], cardFieldIds: [FIELD_B], groupBy: 'status' });
  });

  it('[core:view-rules] pruneFieldFromOptions keeps the grouping by another field and the native one, prunes only by card or only by column, and does not touch what does not cite the field', () => {
    const grouped = options({ groupBy: `field:${FIELD_B}`, columns: [`field:${FIELD_A}`] });
    const byCard = options({ cardFieldIds: [FIELD_A] });
    const byGroup = options({ groupBy: `field:${FIELD_A}` });
    const untouched = options({ groupBy: 'priority', columns: ['due'], cardFieldIds: [FIELD_B] });

    expect(pruneFieldFromOptions(grouped, FIELD_A).groupBy).toBe(`field:${FIELD_B}`);
    expect(pruneFieldFromOptions(grouped, FIELD_A).columns).toEqual([]);
    expect(pruneFieldFromOptions(byCard, FIELD_A).cardFieldIds).toEqual([]);
    expect(pruneFieldFromOptions(byGroup, FIELD_A).groupBy).toBe('status');
    expect(pruneFieldFromOptions(untouched, FIELD_A)).toBe(untouched);
  });
});
