import { it, expect, describe, vi } from 'vitest';
import { DEFAULT_COLUMNS, type ListViewOptions, type FilterGroup, type CustomFieldDef } from '@physalis/ui';
import { View } from '@physalis/contracts';

import { createViewDrafts } from '../browser-state/view-drafts';
import { createApiClient } from '../core/client';
import { toViewOptions, toListViewOptions, openEntryOf } from '../mappers/views';
import { keysAffectedByFieldWrite } from '../query-keys/field';
import { queryKeys } from '../query-keys/index';
import { keysAffectedByTagWrite } from '../query-keys/tag';
import { viewKeys, keysAffectedByViewWrite } from '../query-keys/view';
import {
  performViewWrite,
  buildViewEntries,
  resolveViewState,
  planSave,
  ORIGIN_VIEW_IDS,
  virtualOrigin,
  effectiveOptions,
  planSaveAsNew,
  planCreate,
  planDuplicate,
  planRename,
  planDelete,
  NO_SUCH_VIEW,
  runViewAction,
} from './views';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const LIST = '00000000-0000-4000-8000-000000000d01';
const OTHER_LIST = '00000000-0000-4000-8000-000000000d02';
const VIEW_A = '00000000-0000-4000-8000-000000000a01';
const VIEW_B = '00000000-0000-4000-8000-000000000a02';
const ORIGIN_ROW = '00000000-0000-4000-8000-000000000a0f';
const TAG = '00000000-0000-4000-8000-000000000b01';
const DROPDOWN = '00000000-0000-4000-8000-000000000c01';
const TEXT_FIELD = '00000000-0000-4000-8000-000000000c02';
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';

const FIELDS: CustomFieldDef[] = [
  { id: DROPDOWN, name: 'Urgency', type: 'dropdown', options: [{ id: '00000000-0000-4000-8000-000000000e01', label: 'High', color: 'red' }], listIds: [LIST] },
  { id: TEXT_FIELD, name: 'Client', type: 'text', options: [], listIds: [LIST] },
];

const BASE: ListViewOptions = {
  sort: 'manual',
  groupBy: 'status',
  columns: [...DEFAULT_COLUMNS],
  priorities: [],
  types: [],
  showClosed: true,
  tagIds: [],
  cardFieldIds: [],
  query: '',
  filter: null,
};

const optionsJson = (patch: Record<string, unknown> = {}) => ({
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
  ...patch,
});
const row = (id: string, name: string, patch: Record<string, unknown> = {}) =>
  View.parse({ id, kind: 'list', name, builtIn: false, options: optionsJson(), revision: 3, ...patch });

interface Call {
  method: string;
  url: string;
  body: unknown;
  key: string | null;
}

function recordingClient(...replies: Response[]) {
  const calls: Call[] = [];
  const api = createApiClient({
    createKey: () => 'key-1',
    wait: () => Promise.resolve(),
    fetch: (input, init) => {
      calls.push({
        method: init?.method ?? 'GET',
        url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
        key: new Headers(init?.headers).get('Idempotency-Key'),
      });
      const reply = replies.shift();
      return reply === undefined ? Promise.reject(new Error('request beyond what was expected')) : Promise.resolve(reply);
    },
  });
  return { api, calls };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const errorBody = (status: number, code: string, details: Record<string, unknown> = {}) => json(status, { error: { code, message: 'x', traceId: TRACE, details } });

describe('[web-api:views] the views client, the options conversion and the keys', () => {

  it('[web-api:views] each write builds the right request (method, route, body with version 1 and a null filter) and carries the idempotency key', async () => {
    const created = row(VIEW_A, 'New', { kind: 'board' });
    const { api, calls } = recordingClient(json(201, created), json(200, created), json(200, created), json(200, { id: VIEW_A }));
    const options: ListViewOptions = { ...BASE, columns: ['priority', 'due'], tagIds: [TAG], sort: 'due' };

    const made = await performViewWrite(api, WS, LIST, { kind: 'create', viewKind: 'board', name: 'New', options });
    const renamed = await performViewWrite(api, WS, LIST, { kind: 'update', viewId: VIEW_A, expectedRevision: 3, name: 'Other', options: null });
    await performViewWrite(api, WS, LIST, { kind: 'update', viewId: VIEW_A, expectedRevision: 4, name: null, options });
    const origin = recordingClient(json(200, created));
    await performViewWrite(origin.api, WS, LIST, { kind: 'save-origin', viewKind: 'list', expectedRevision: null, options });
    const removed = await performViewWrite(api, WS, LIST, { kind: 'delete', viewId: VIEW_A });

    const sent = toViewOptions(options);
    expect(sent).toMatchObject({ version: 1, filter: null, tagIds: [TAG], sort: 'due' });
    expect(calls).toEqual([
      { method: 'POST', url: `/api/workspaces/${WS}/lists/${LIST}/views`, body: { kind: 'board', name: 'New', options: sent }, key: 'key-1' },
      { method: 'PATCH', url: `/api/workspaces/${WS}/lists/${LIST}/views/${VIEW_A}`, body: { expectedRevision: 3, name: 'Other' }, key: 'key-1' },
      { method: 'PATCH', url: `/api/workspaces/${WS}/lists/${LIST}/views/${VIEW_A}`, body: { expectedRevision: 4, options: sent }, key: 'key-1' },
      { method: 'DELETE', url: `/api/workspaces/${WS}/lists/${LIST}/views/${VIEW_A}`, body: undefined, key: 'key-1' },
    ]);
    expect(origin.calls).toEqual([
      { method: 'PUT', url: `/api/workspaces/${WS}/lists/${LIST}/origin-views`, body: { kind: 'list', expectedRevision: null, options: sent }, key: 'key-1' },
    ]);
    expect(made?.name).toBe('New');
    expect(renamed?.id).toBe(VIEW_A);
    expect(removed).toBeNull();
  });

  it('[web-api:view-filter] toViewOptions and toListViewOptions carry the filter both ways, and a draft with a filter counts as changed', () => {
    const filter: FilterGroup = {
      kind: 'group',
      id: 'root',
      combinator: 'or',
      children: [
        { kind: 'condition', id: 'a', field: 'priority', operator: 'in', value: ['urgent', 'none'] },
        { kind: 'group', id: 'b', combinator: 'and', children: [{ kind: 'condition', id: 'c', field: 'due', operator: 'overdue', value: null }] },
      ],
    };
    const saved = row(VIEW_A, 'With filter', { options: optionsJson({ filter }) });

    const forScreen = toListViewOptions(saved.options);

    expect(forScreen.filter).toEqual(filter);
    const sent = toViewOptions(forScreen);
    expect(sent).toEqual({ version: 1, ...forScreen });
    expect(sent.filter).toEqual(filter);
    expect(toViewOptions({ ...forScreen, filter: null }).filter).toBeNull();
    expect(toListViewOptions(row(VIEW_B, 'No filter').options).filter).toBeNull();
    expect(View.parse({ ...saved, options: sent }).options.filter).toEqual(filter);

    const entries = buildViewEntries([saved], FIELDS, BASE);
    const entry = entries.all[2];
    if (entry === undefined) throw new Error('the view is missing');
    expect(resolveViewState({ entries, entry, draft: undefined, fields: FIELDS }).dirty).toBe(false);
    expect(resolveViewState({ entries, entry, draft: { ...entry.view.options, filter: null }, fields: FIELDS }).dirty).toBe(true);
    const incomplete: FilterGroup = { ...filter, id: 'other', children: [...filter.children, { kind: 'condition', id: 'x', field: 'title', operator: 'contains', value: '  ' }] };
    expect(resolveViewState({ entries, entry, draft: { ...entry.view.options, filter: incomplete }, fields: FIELDS }).dirty).toBe(false);
    const changed: FilterGroup = { ...filter, children: [{ kind: 'condition', id: 'a', field: 'priority', operator: 'in', value: ['urgent'] }, ...filter.children.slice(1)] };
    expect(resolveViewState({ entries, entry, draft: { ...entry.view.options, filter: changed }, fields: FIELDS })).toMatchObject({ dirty: true, options: { filter: changed } });
    expect(planSave(entry, { ...entry.view.options, filter: changed })?.write).toMatchObject({ kind: 'update', options: { filter: changed } });
  });

  it('[web-api:views] the keys are per workspace and per list, and pruning a tag or a field invalidates all the workspace’s views', () => {
    expect(viewKeys.all(WS).slice(0, 2)).toEqual(queryKeys.workspace(WS));
    expect(viewKeys.list(WS, LIST)).toEqual([...viewKeys.all(WS), LIST]);
    expect(viewKeys.list(WS, LIST)).not.toEqual(viewKeys.list(WS, OTHER_LIST));
    expect(viewKeys.list('other', LIST)).not.toEqual(viewKeys.list(WS, LIST));
    expect(keysAffectedByViewWrite(WS, LIST)).toEqual([viewKeys.list(WS, LIST)]);
    expect(keysAffectedByTagWrite(WS)).toContainEqual(viewKeys.all(WS));
    expect(keysAffectedByFieldWrite(WS)).toContainEqual(viewKeys.all(WS));
  });
});

describe('[web-api:views-origin] the screen’s views: virtual origins, origin row and effective options', () => {
  it('[web-api:views-origin] without rows, the Board and the List are virtual, with stable ids and the active fields’ columns before "Updated by"', () => {
    const entries = buildViewEntries([], FIELDS, BASE);

    expect(entries.all.map((entry) => [entry.view.id, entry.view.name, entry.view.kind, entry.view.builtIn, entry.remote])).toEqual([
      ['board', 'Board', 'board', true, null],
      ['list', 'List', 'list', true, null],
    ]);
    expect(ORIGIN_VIEW_IDS).toEqual({ list: 'list', board: 'board' });
    expect(entries.origins.list.view.options.columns).toEqual(['priority', 'due', 'estimate', 'type', 'tags', `field:${DROPDOWN}`, `field:${TEXT_FIELD}`, 'updated-by']);
    expect(buildViewEntries(null, [], BASE).all.map((entry) => entry.view.id)).toEqual(['board', 'list']);
    expect(buildViewEntries(null, [], BASE).origins.board.view.options.columns).toEqual([...DEFAULT_COLUMNS]);
    expect(virtualOrigin('board', FIELDS, BASE).view.options).toEqual(entries.origins.board.view.options);
  });

  it('[web-api:views-origin] the origin row replaces the virtual one, keeps the screen id, stores the revision and uses the saved options; the order is Board, List and then the others', () => {
    const rows = [
      row(VIEW_A, 'First'),
      row(ORIGIN_ROW, 'List', { builtIn: true, revision: 5, options: optionsJson({ sort: 'due', columns: ['type'] }) }),
      row(VIEW_B, 'Second', { kind: 'board' }),
    ];

    const entries = buildViewEntries(rows, FIELDS, BASE);

    expect(entries.all.map((entry) => entry.view.id)).toEqual(['board', 'list', VIEW_A, VIEW_B]);
    expect(entries.origins.list.remote).toEqual({ id: ORIGIN_ROW, revision: 5 });
    expect(entries.origins.list.view.options).toMatchObject({ sort: 'due', columns: ['type'] });
    expect(entries.origins.board.remote).toBeNull();
    expect(entries.all[2]).toMatchObject({ remote: { id: VIEW_A, revision: 3 }, view: { name: 'First', builtIn: false } });
    expect(entries.all[3]?.view.kind).toBe('board');
  });

  it('[web-api:views-origin] the effective options drop the column and the card field of an inactive field, and return grouping by an inactive (or non-dropdown) field to status, without changing what is stored', () => {
    const ghost = '00000000-0000-4000-8000-000000000c99';
    const stored = row(VIEW_A, 'With fields', {
      options: optionsJson({ columns: ['priority', `field:${DROPDOWN}`, `field:${ghost}`], cardFieldIds: [DROPDOWN, ghost], groupBy: `field:${ghost}` }),
    });

    const [, , entry] = buildViewEntries([stored], FIELDS, BASE).all;

    expect(entry?.view.options).toMatchObject({ columns: ['priority', `field:${DROPDOWN}`], cardFieldIds: [DROPDOWN], groupBy: 'status' });
    expect(stored.options.groupBy).toBe(`field:${ghost}`);
    expect(effectiveOptions({ ...BASE, groupBy: `field:${DROPDOWN}` }, FIELDS).groupBy).toBe(`field:${DROPDOWN}`);
    expect(effectiveOptions({ ...BASE, groupBy: `field:${TEXT_FIELD}` }, FIELDS).groupBy).toBe('status');
    expect(effectiveOptions({ ...BASE, groupBy: 'tag' }, []).groupBy).toBe('tag');
    expect(effectiveOptions({ ...BASE, groupBy: `field:${DROPDOWN}` }, []).groupBy).toBe('status');
  });

  it('[web-api:views-origin] the open view is the requested one if it exists; otherwise (or while loading, or for another unknown type) it is the origin of the screen’s type', () => {
    const entries = buildViewEntries([row(VIEW_A, 'Mine', { kind: 'board' })], FIELDS, BASE);

    expect(openEntryOf(entries, true, VIEW_A, 'board').view.id).toBe(VIEW_A);
    expect(openEntryOf(entries, true, VIEW_A, 'list').view.id).toBe(VIEW_A);
    expect(openEntryOf(entries, true, 'nonexistent', 'board').view.id).toBe('board');
    expect(openEntryOf(entries, true, undefined, 'list').view.id).toBe('list');
    expect(openEntryOf(entries, false, VIEW_A, 'list').view.id).toBe('list');
  });

  it('[web-api:views-origin] the virtual origin view is not born dirty; with a different draft it is dirty, and going back to the saved one clears it', () => {
    const entries = buildViewEntries([], FIELDS, BASE);
    const entry = entries.origins.list;

    expect(resolveViewState({ entries, entry, draft: undefined, fields: FIELDS })).toMatchObject({ dirty: false, options: entry.view.options });
    expect(resolveViewState({ entries, entry, draft: { ...entry.view.options }, fields: FIELDS }).dirty).toBe(false);
    const dirty = resolveViewState({ entries, entry, draft: { ...entry.view.options, sort: 'due' }, fields: FIELDS });
    expect(dirty).toMatchObject({ dirty: true, options: { sort: 'due' } });
    expect(dirty.views.map((view) => view.id)).toEqual(['board', 'list']);
    const withGhost = { ...entry.view.options, columns: [...entry.view.options.columns, 'field:00000000-0000-4000-8000-000000000c99' as const] };
    expect(resolveViewState({ entries, entry, draft: withGhost, fields: FIELDS }).dirty).toBe(false);
  });
});

describe('[web-api:default-board] the order of the origin views in the API', () => {
  it('[web-api:default-board] the Board comes before the List, with or without a stored row, and the saved views come after both', () => {
    const idsOf = (rows: Parameters<typeof buildViewEntries>[0]) => buildViewEntries(rows, FIELDS, BASE).all.map((entry) => entry.view.id);

    expect(idsOf(null)).toEqual(['board', 'list']);
    expect(idsOf([])).toEqual(['board', 'list']);
    expect(idsOf([row(ORIGIN_ROW, 'List', { builtIn: true })])).toEqual(['board', 'list']);
    expect(idsOf([row(VIEW_A, 'First'), row(ORIGIN_ROW, 'Board', { builtIn: true, kind: 'board' }), row(VIEW_B, 'Second')])).toEqual(['board', 'list', VIEW_A, VIEW_B]);
  });
});

describe('[web-api:views-write] the plan of each action and the result', () => {
  const entries = buildViewEntries(
    [row(ORIGIN_ROW, 'List', { builtIn: true, revision: 5 }), row(VIEW_A, 'My view', { revision: 7 })],
    FIELDS,
    BASE,
  );
  const options: ListViewOptions = { ...BASE, sort: 'due' };

  it('[web-api:views-write] saving: the origin without a row goes in PUT expecting no revision, with a row in PUT with the revision, and the common one in PATCH with the revision', () => {
    expect(planSave(entries.origins.board, options)).toEqual({
      write: { kind: 'save-origin', viewKind: 'board', expectedRevision: null, options },
      dropDraftOf: 'board',
    });
    expect(planSave(entries.origins.list, options)).toEqual({
      write: { kind: 'save-origin', viewKind: 'list', expectedRevision: 5, options },
      dropDraftOf: 'list',
    });
    expect(planSave(entries.all[2] ?? entries.origins.list, options)).toEqual({
      write: { kind: 'update', viewId: VIEW_A, expectedRevision: 7, name: null, options },
      dropDraftOf: VIEW_A,
    });
    expect(planSave({ view: { ...entries.origins.list.view, id: 'x', builtIn: false }, remote: null }, options)).toBeNull();
  });

  it('[web-api:views-write] saving as new, creating and duplicating create by POST; duplicating uses the name from copyName; creating uses the origin options with the active fields', () => {
    expect(planSaveAsNew(entries.origins.board, 'By type', options)).toEqual({
      write: { kind: 'create', viewKind: 'board', name: 'By type', options },
      dropDraftOf: 'board',
    });
    expect(planCreate('list', 'New', FIELDS, BASE)).toEqual({
      write: { kind: 'create', viewKind: 'list', name: 'New', options: virtualOrigin('list', FIELDS, BASE).view.options },
      dropDraftOf: null,
    });
    const source = entries.all[2];
    if (source === undefined) throw new Error('the view is missing');
    expect(planDuplicate(source, entries, options)).toEqual({ write: { kind: 'create', viewKind: 'list', name: 'My view (copy)', options }, dropDraftOf: null });
    const withCopy = buildViewEntries([row(VIEW_A, 'My view'), row(VIEW_B, 'My view (copy)')], FIELDS, BASE);
    expect(planDuplicate(withCopy.all[2] ?? source, withCopy, options).write).toMatchObject({ name: 'My view (copy 2)' });
  });

  it('[web-api:views-write] renaming and deleting are only valid for the common view, with the revision and the row id; the deleted view’s draft goes along', () => {
    const common = entries.all[2];
    if (common === undefined) throw new Error('the view is missing');

    expect(planRename(common, 'Another')).toEqual({ write: { kind: 'update', viewId: VIEW_A, expectedRevision: 7, name: 'Another', options: null }, dropDraftOf: null });
    expect(planDelete(common)).toEqual({ write: { kind: 'delete', viewId: VIEW_A }, dropDraftOf: VIEW_A });
    expect(planRename(entries.origins.list, 'Another')).toBeNull();
    expect(planDelete(entries.origins.list)).toBeNull();
    expect(planRename({ ...common, remote: null }, 'Another')).toBeNull();
    expect(planDelete({ ...common, remote: null })).toBeNull();
    expect(NO_SUCH_VIEW).toEqual({ ok: false, reason: 'not-found' });
  });

  it('[web-api:views-write] when it succeeds, the action deletes the draft, re-reads the views and returns the created view (only when it creates)', async () => {
    const drafts = createViewDrafts();
    drafts.change(LIST, 'list', BASE, { sort: 'due' });
    const reload = vi.fn(() => Promise.resolve());
    const { api } = recordingClient(json(200, row(ORIGIN_ROW, 'List', { builtIn: true })), json(201, row(VIEW_B, 'By type')));
    const context = { client: api, workspaceId: WS, listId: LIST, drafts, reload };

    const saved = await runViewAction(context, planSave(entries.origins.list, options) ?? NO_ACTION);
    const asNew = await runViewAction(context, planSaveAsNew(entries.origins.list, 'By type', options));

    expect(saved).toEqual({ ok: true, created: null });
    expect(drafts.get(LIST, 'list')).toBeUndefined();
    expect(asNew).toMatchObject({ ok: true, created: { id: VIEW_B, name: 'By type' } });
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('[web-api:views-write] conflict (409 revision) re-reads the views and keeps the draft; the view that disappeared and the API failure also keep it, with the trace', async () => {
    const drafts = createViewDrafts();
    drafts.change(LIST, 'list', BASE, { sort: 'due' });
    const reload = vi.fn(() => Promise.resolve());
    const action = planSave(entries.origins.list, options) ?? NO_ACTION;
    const run = (reply: Response) => runViewAction({ client: recordingClient(reply).api, workspaceId: WS, listId: LIST, drafts, reload }, action);

    const conflict = await run(errorBody(409, 'conflict', { reason: 'revision' }));
    const gone = await run(errorBody(404, 'not_found', { resource: 'view' }));
    const failed = await run(errorBody(422, 'validation', { issues: [{ path: ['kind'], code: 'too_many_views' }] }));
    const idempotency = await run(errorBody(409, 'conflict', { reason: 'idempotency' }));

    expect(conflict).toEqual({ ok: false, reason: 'conflict' });
    expect(gone).toEqual({ ok: false, reason: 'not-found' });
    expect(failed).toEqual({ ok: false, reason: 'failed', traceId: TRACE });
    expect(idempotency).toEqual({ ok: false, reason: 'failed', traceId: TRACE });
    expect(drafts.get(LIST, 'list')).toMatchObject({ sort: 'due' });
    expect(reload).toHaveBeenCalledTimes(4);
  });

  it('[web-api:views-write] deleting deletes the deleted view’s draft without returning a view; renaming and duplicating do not touch the draft', async () => {
    const drafts = createViewDrafts();
    drafts.change(LIST, VIEW_A, BASE, { sort: 'due' });
    drafts.change(LIST, 'list', BASE, { sort: 'priority' });
    const reload = vi.fn(() => Promise.resolve());
    const { api } = recordingClient(json(200, row(VIEW_A, 'Another')), json(200, { id: VIEW_A }));
    const common = entries.all[2];
    if (common === undefined) throw new Error('the view is missing');
    const context = { client: api, workspaceId: WS, listId: LIST, drafts, reload };

    const renamed = await runViewAction(context, planRename(common, 'Another') ?? NO_ACTION);
    expect(drafts.get(LIST, VIEW_A)).toMatchObject({ sort: 'due' });
    const removed = await runViewAction(context, planDelete(common) ?? NO_ACTION);

    expect(renamed).toEqual({ ok: true, created: null });
    expect(removed).toEqual({ ok: true, created: null });
    expect(drafts.get(LIST, VIEW_A)).toBeUndefined();
    expect(drafts.get(LIST, 'list')).toMatchObject({ sort: 'priority' });
  });
});

const NO_ACTION = { write: { kind: 'delete', viewId: 'null-plan' }, dropDraftOf: null } as const;
