import { describe, expect, it } from 'vitest';
import {
  CreateViewInput,
  DeleteViewResponse,
  DomainError,
  ListViewsOutput,
  SaveOriginViewInput,
  UpdateViewInput,
  VIEW_CARD_FIELDS_MAX,
  VIEW_COLUMNS_MAX,
  VIEW_NAME_MAX,
  VIEW_OPERATIONS,
  VIEWS_PER_LIST_MAX,
  View,
  ViewOptions,
} from './index.ts';

const FIELD = '019a0000-0000-7000-8000-000000004001';
const TAG = '019a0000-0000-7000-8000-000000005001';
const VIEW = '019a0000-0000-7000-8000-000000006001';

const OPTIONS = {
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
} as const;

describe('saved views contracts', () => {
  it('[contracts:views] the four operations exist and the limits are the ones from the brief', () => {
    expect(VIEW_OPERATIONS).toEqual(['create_view', 'update_view', 'delete_view', 'save_origin_view']);
    expect([VIEW_NAME_MAX, VIEW_COLUMNS_MAX, VIEW_CARD_FIELDS_MAX, VIEWS_PER_LIST_MAX]).toEqual([100, 60, 50, 50]);
    expect(DomainError.parse({ kind: 'not_found', resource: 'view' })).toEqual({ kind: 'not_found', resource: 'view' });
  });

  it('[contracts:views] ViewOptions accepts grouping by field and field column, and returns what it received', () => {
    const options = { ...OPTIONS, groupBy: `field:${FIELD}`, columns: ['priority', `field:${FIELD}`], tagIds: [TAG], cardFieldIds: [FIELD], query: 'abc' };
    expect(ViewOptions.parse(options)).toEqual(options);
    for (const groupBy of ['status', 'priority', 'type', 'assignee', 'tag']) expect(ViewOptions.safeParse({ ...OPTIONS, groupBy }).success).toBe(true);
    for (const sort of ['manual', 'due', 'priority']) expect(ViewOptions.safeParse({ ...OPTIONS, sort }).success).toBe(true);
  });

  it('[contracts:views] ViewOptions refuses a malformed version, grouping, column and id', () => {
    const bad = (patch: Record<string, unknown>) => ViewOptions.safeParse({ ...OPTIONS, ...patch }).success;
    expect(bad({ version: 2 })).toBe(false);
    expect(bad({ sort: 'title' })).toBe(false);
    expect(bad({ groupBy: 'field:abc' })).toBe(false);
    expect(bad({ groupBy: 'field' })).toBe(false);
    expect(bad({ groupBy: 'project' })).toBe(false);
    expect(bad({ columns: ['field:abc'] })).toBe(false);
    expect(bad({ columns: ['title'] })).toBe(false);
    expect(bad({ priorities: ['low'] })).toBe(false);
    expect(bad({ types: ['epic'] })).toBe(false);
    expect(bad({ tagIds: ['x'] })).toBe(false);
    expect(bad({ cardFieldIds: ['x'] })).toBe(false);
    expect(bad({ showClosed: 'sim' })).toBe(false);
  });

  it('[contracts:views] ViewOptions checks the limits of columns, card fields, tags and search', () => {
    const ok = (patch: Record<string, unknown>) => ViewOptions.safeParse({ ...OPTIONS, ...patch }).success;
    const ids = (n: number) => Array.from({ length: n }, (_, i) => `019a0000-0000-7000-8000-${String(i).padStart(12, '0')}`);
    const columns = (n: number) => Array.from({ length: n }, () => 'priority');
    expect(ok({ columns: columns(VIEW_COLUMNS_MAX) })).toBe(true);
    expect(ok({ columns: columns(VIEW_COLUMNS_MAX + 1) })).toBe(false);
    expect(ok({ cardFieldIds: ids(VIEW_CARD_FIELDS_MAX) })).toBe(true);
    expect(ok({ cardFieldIds: ids(VIEW_CARD_FIELDS_MAX + 1) })).toBe(false);
    expect(ok({ tagIds: ids(50) })).toBe(true);
    expect(ok({ tagIds: ids(51) })).toBe(false);
    expect(ok({ query: 'a'.repeat(200) })).toBe(true);
    expect(ok({ query: 'a'.repeat(201) })).toBe(false);
    expect(ViewOptions.parse({ ...OPTIONS, query: '  text  ' }).query).toBe('text');
  });

  it('[contracts:views] filter only accepts null, all fields are required and an extra field is refused', () => {
    expect(ViewOptions.safeParse({ ...OPTIONS, filter: { op: 'and', items: [] } }).success).toBe(false);
    expect(ViewOptions.safeParse({ ...OPTIONS, extra: 1 }).success).toBe(false);
    for (const key of Object.keys(OPTIONS)) {
      const without = Object.fromEntries(Object.entries(OPTIONS).filter(([name]) => name !== key));
      expect(ViewOptions.safeParse(without).success, key).toBe(false);
    }
  });

  it('[contracts:views] the view and the list of views require all fields', () => {
    const view = { id: VIEW, kind: 'list', name: 'List', builtIn: true, options: OPTIONS, revision: 1 };
    expect(View.parse(view)).toEqual(view);
    expect(ListViewsOutput.parse({ items: [view] }).items).toHaveLength(1);
    expect(ListViewsOutput.parse({ items: [] })).toEqual({ items: [] });
    expect(View.safeParse({ ...view, kind: 'doc' }).success).toBe(false);
    expect(View.safeParse({ ...view, revision: 0 }).success).toBe(false);
    expect(View.safeParse({ ...view, builtIn: undefined }).success).toBe(false);
    expect(DeleteViewResponse.parse({ id: VIEW })).toEqual({ id: VIEW });
    expect(DeleteViewResponse.safeParse({ id: 'x' }).success).toBe(false);
  });

  it('[contracts:views] create requires a type, a name of 1 to 100 without leading or trailing spaces, and the options', () => {
    expect(CreateViewInput.parse({ kind: 'board', name: '  Mine  ', options: OPTIONS }).name).toBe('Mine');
    expect(CreateViewInput.safeParse({ kind: 'board', name: ' ', options: OPTIONS }).success).toBe(false);
    expect(CreateViewInput.safeParse({ kind: 'board', name: 'a'.repeat(101), options: OPTIONS }).success).toBe(false);
    expect(CreateViewInput.safeParse({ kind: 'board', name: 'a'.repeat(100), options: OPTIONS }).success).toBe(true);
    expect(CreateViewInput.safeParse({ kind: 'grid', name: 'a', options: OPTIONS }).success).toBe(false);
    expect(CreateViewInput.safeParse({ kind: 'list', name: 'a' }).success).toBe(false);
  });

  it('[contracts:views] update requires the revision and accepts name, options or both (the core refuses neither)', () => {
    expect(UpdateViewInput.safeParse({ expectedRevision: 1, name: 'New' }).success).toBe(true);
    expect(UpdateViewInput.safeParse({ expectedRevision: 3, options: OPTIONS }).success).toBe(true);
    expect(UpdateViewInput.safeParse({ expectedRevision: 3, name: 'a', options: OPTIONS }).success).toBe(true);
    expect(UpdateViewInput.safeParse({ expectedRevision: 3 }).success).toBe(true);
    expect(UpdateViewInput.safeParse({ name: 'New' }).success).toBe(false);
    expect(UpdateViewInput.safeParse({ expectedRevision: 0, name: 'New' }).success).toBe(false);
    expect(UpdateViewInput.safeParse({ expectedRevision: 1, name: '' }).success).toBe(false);
  });

  it('[contracts:views] saving the source accepts a null revision (it does not exist yet) or an integer and refuses the rest', () => {
    expect(SaveOriginViewInput.parse({ kind: 'list', expectedRevision: null, options: OPTIONS }).expectedRevision).toBeNull();
    expect(SaveOriginViewInput.parse({ kind: 'board', expectedRevision: 4, options: OPTIONS }).expectedRevision).toBe(4);
    expect(SaveOriginViewInput.safeParse({ kind: 'list', options: OPTIONS }).success).toBe(false);
    expect(SaveOriginViewInput.safeParse({ kind: 'list', expectedRevision: 0, options: OPTIONS }).success).toBe(false);
    expect(SaveOriginViewInput.safeParse({ kind: 'list', expectedRevision: 1.5, options: OPTIONS }).success).toBe(false);
    expect(SaveOriginViewInput.safeParse({ kind: 'table', expectedRevision: null, options: OPTIONS }).success).toBe(false);
  });
});
