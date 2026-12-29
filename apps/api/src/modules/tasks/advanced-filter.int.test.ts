import { ErrorResponse, ListTasksOutput, ListViewsOutput, TaskOutput, View, type FilterGroup } from '@physalis/contracts';
import { createCore } from '@physalis/core';
import { openTestDb, seedSynthetic, TEST_USER_PASSWORD, type SeededWorkspace, type TestDb } from '@physalis/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClient, createContractApp, loginOverHttp, type ContractClient } from '../../../test-kit/contract-kit.ts';
import { movableClock } from '../../../test-kit/fake-core.ts';

const clock = movableClock(new Date('2026-11-17T12:00:00.000Z'));
const TODAY = '2026-11-18';

let testDb: TestDb;
let api: ContractClient;
let aurora: SeededWorkspace;
let listId: string;

beforeAll(async () => {
  testDb = await openTestDb();
  const app = createContractApp(createCore(testDb.db), clock);
  api = createClient(app, await loginOverHttp(app, 'dev@physalis.local', TEST_USER_PASSWORD));
  [aurora] = (await seedSynthetic(testDb)).workspaces;
  listId = aurora.lists[0]?.id ?? '';
});

afterAll(async () => {
  await testDb.dispose();
});

const base = () => `/workspaces/${aurora.id}`;
const tasksUrl = () => `${base()}/lists/${listId}/tasks`;

let counter = 0;
const cond = (field: string, operator: string, value: unknown = null) => {
  counter += 1;
  return { kind: 'condition', id: `c${String(counter)}`, field, operator, value };
};
const group = (combinator: 'and' | 'or', ...children: unknown[]) => {
  counter += 1;
  return { kind: 'group', id: `g${String(counter)}`, combinator, children };
};

async function errorOf(response: Response) {
  return ErrorResponse.parse(await response.json()).error;
}

async function createTask(title: string, extra: Record<string, unknown>): Promise<TaskOutput> {
  counter += 1;
  const response = await api.post(`${base()}/tasks`, `filter-task-${String(counter)}`, { listId, title, ...extra });
  expect(response.status).toBe(201);
  return TaskOutput.parse(await response.json());
}

const get = (filter: unknown, extra = ''): Promise<Response> =>
  api.get(`${tasksUrl()}?filter=${encodeURIComponent(typeof filter === 'string' ? filter : JSON.stringify(filter))}&today=${TODAY}&showClosed=true${extra}`);

async function page(filter: unknown, extra = ''): Promise<ListTasksOutput> {
  const response = await get(filter, extra);
  expect(response.status).toBe(200);
  return ListTasksOutput.parse(await response.json());
}

const options = (filter: unknown) => ({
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
  filter,
});

describe('[api:filter-end-to-end] the advanced filter over HTTP, against the real core', () => {
  it('[api:filter-end-to-end] GET with filter and today: pages, total, a cursor tied to the filter, and the refusal of the JSON and of the contract with 422', async () => {
    for (let index = 1; index <= 5; index += 1) {
      await createTask(`Aurora Filter ${String(index)}`, { priority: 'urgent', dueDate: `2026-11-1${String(index)}`, taskType: index % 2 === 0 ? 'bug' : 'task' });
    }
    await createTask('Aurora Filter without deadline', { priority: 'high' });
    await createTask('Something else', { priority: 'urgent', dueDate: '2026-11-01' });
    const filter = group('and', cond('title', 'contains', 'AURORA filter'), group('or', cond('priority', 'in', ['urgent']), cond('due', 'overdue')), cond('type', 'in', []));

    const first = await page(filter, '&limit=2');
    expect(first.total).toBe(5);
    expect(first.items).toHaveLength(2);
    expect(first.nextCursor).not.toBeNull();
    const titles = [...first.items.map((item) => item.title)];
    let cursor = first.nextCursor;
    while (cursor !== null) {
      const next = await page(filter, `&limit=2&cursor=${encodeURIComponent(cursor)}`);
      titles.push(...next.items.map((item) => item.title));
      cursor = next.nextCursor;
    }
    expect(titles.sort()).toEqual(['Aurora Filter 1', 'Aurora Filter 2', 'Aurora Filter 3', 'Aurora Filter 4', 'Aurora Filter 5']);
  });

  it('[api:filter-end-to-end] another filter with the cursor is 422 at the cursor; overdue without today is 422 today_required; unreadable JSON and a filter outside the contract are 422', async () => {
    const filter = group('and', cond('title', 'contains', 'aurora'));
    const first = await page(filter, '&limit=1');
    expect(first.nextCursor).not.toBeNull();

    const otherFilter = group('and', cond('title', 'contains', 'filter'));
    const mismatch = await get(otherFilter, `&limit=1&cursor=${encodeURIComponent(first.nextCursor ?? '')}`);
    expect(mismatch.status).toBe(422);
    expect((await errorOf(mismatch)).details).toEqual({ issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }] });

    const noToday = await api.get(`${tasksUrl()}?filter=${encodeURIComponent(JSON.stringify(group('and', cond('due', 'overdue'))))}`);
    expect(noToday.status).toBe(422);
    expect((await errorOf(noToday)).details).toEqual({ issues: [{ path: ['today'], code: 'today_required' }] });

    const unreadable = await get('{"kind":');
    expect(unreadable.status).toBe(422);
    expect((await errorOf(unreadable)).details).toEqual({ issues: [{ path: ['filter'], code: 'invalid_json' }] });

    const badContract = await get(group('and', cond('status', 'contains', 'x')));
    expect(badContract.status).toBe(422);
    expect((await errorOf(badContract)).details).toEqual({ issues: [{ path: ['filters', 'filter', 'children', 0, 'operator'], code: 'invalid_operator' }] });

    const wrongShape = await get({ kind: 'group', id: 'r', combinator: 'xor', children: [] });
    expect(wrongShape.status).toBe(422);
    const issues = (await errorOf(wrongShape)).details?.issues ?? [];
    expect(issues.length).toBeGreaterThan(0);
    for (const issue of issues) expect(issue.path.slice(0, 2)).toEqual(['filters', 'filter']);
  });

  it('[api:filter-end-to-end] the saved view with a filter is read back the same, and the invalid filter is 422 at options.filter without writing', async () => {
    const filter: FilterGroup = {
      kind: 'group',
      id: 'root',
      combinator: 'or',
      children: [
        { kind: 'condition', id: 'a', field: 'priority', operator: 'in', value: ['urgent', 'none'] },
        { kind: 'group', id: 'b', combinator: 'and', children: [{ kind: 'condition', id: 'c', field: 'due', operator: 'overdue', value: null }] },
      ],
    };
    const url = `${base()}/lists/${listId}/views`;

    const created = await api.post(url, 'filter-view-1', { kind: 'list', name: 'Urgent and overdue', options: options(filter) });
    expect(created.status).toBe(201);
    const view = View.parse(await created.json());
    expect(view.options.filter).toEqual(filter);
    const read = ListViewsOutput.parse(await (await api.get(url)).json());
    expect(read.items.find((item) => item.id === view.id)?.options.filter).toEqual(filter);

    const broken = { ...filter, children: [{ kind: 'condition', id: 'a', field: 'title', operator: 'yes', value: null }] };
    const refused = await api.post(url, 'filter-view-2', { kind: 'list', name: 'Broken', options: options(broken) });
    expect(refused.status).toBe(422);
    expect((await errorOf(refused)).details).toEqual({ issues: [{ path: ['options', 'filter', 'children', 0, 'operator'], code: 'invalid_operator' }] });
    const updated = await api.patch(`${url}/${view.id}`, 'filter-view-3', { expectedRevision: 1, options: options(null) });
    expect(View.parse(await updated.json())).toMatchObject({ revision: 2, options: { filter: null } });
    expect(ListViewsOutput.parse(await (await api.get(url)).json()).items.map((item) => item.name)).toEqual(['Urgent and overdue']);
  });
});
