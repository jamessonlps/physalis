import { ErrorResponse, SearchTasksPage, TaskOutput } from '@physalis/contracts';
import { createCore } from '@physalis/core';
import {
  activityTraceIds,
  createCoreFixture,
  openTestDb,
  seedSynthetic,
  TEST_USER_PASSWORD,
  workspaceSnapshot,
  type CoreFixture,
  type SeededWorkspace,
  type TestDb,
} from '@physalis/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createContractApp, JSON_HEADERS, loginOverHttp, type ContractApp } from '../../../test-kit/contract-kit.ts';
import { movableClock } from '../../../test-kit/fake-core.ts';

const DEV_EMAIL = 'dev@physalis.local';
const clock = movableClock(new Date('2026-11-06T12:00:00.000Z'));

let testDb: TestDb;
let app: ContractApp;
let token: string;
let aurora: SeededWorkspace;
let breeze: SeededWorkspace;
let stranger: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb();
  app = createContractApp(createCore(testDb.db), clock);
  token = await loginOverHttp(app, DEV_EMAIL, TEST_USER_PASSWORD);
  [aurora, breeze] = (await seedSynthetic(testDb)).workspaces;
  stranger = await createCoreFixture(testDb.db, "Someone else's workspace");
});

afterAll(async () => {
  await testDb.dispose();
});

const auth = () => ({ Authorization: `Bearer ${token}` });
const tasksUrl = (workspaceId: string) => `/workspaces/${workspaceId}/tasks`;
const listOf = (workspace: SeededWorkspace) => workspace.lists[0]?.id ?? '';

async function create(workspace: { id: string }, body: unknown, key: string | undefined, extra: Record<string, string> = {}): Promise<Response> {
  return await app.request(tasksUrl(workspace.id), {
    method: 'POST',
    headers: { ...JSON_HEADERS, ...auth(), ...(key === undefined ? {} : { 'Idempotency-Key': key }), ...extra },
    body: JSON.stringify(body),
  });
}

async function get(url: string): Promise<Response> {
  return await app.request(url, { headers: auth() });
}

async function errorOf(response: Response) {
  return ErrorResponse.parse(await response.json()).error;
}

describe('[api:create-task] create, read and find in search', () => {
  it('[api:create-task] creates with 201, and the same task is read by id and by ref and found in search', async () => {
    const response = await create(aurora, { listId: listOf(aurora), title: 'Plan the trip in the field', descriptionMd: 'Bookings and script.', priority: 'high', dueDate: '2026-12-01' }, 'create-1');

    expect(response.status).toBe(201);
    const created = TaskOutput.parse(await response.json());
    expect(created).toMatchObject({ title: 'Plan the trip in the field', descriptionMd: 'Bookings and script.', priority: 'high', dueDate: '2026-12-01', workspaceId: aurora.id, revision: 1, archivedAt: null });
    const byId = TaskOutput.parse(await (await get(`${tasksUrl(aurora.id)}/${created.id}`)).json());
    const byRef = TaskOutput.parse(await (await get(`${tasksUrl(aurora.id)}/${created.ref.toLowerCase()}`)).json());
    expect(byId).toEqual(created);
    expect(byRef).toEqual(created);
    const search = SearchTasksPage.parse(await (await get(`/workspaces/${aurora.id}/search/tasks?q=trip`)).json());
    expect(search.items.map((hit) => hit.id)).toEqual([created.id]);
  });

  it('[api:create-task] the response’s trace_id is recorded on the creation activity', async () => {
    const response = await create(aurora, { listId: listOf(aurora), title: 'Task with trail' }, 'create-trace');

    const traceId = response.headers.get('X-Trace-Id');
    expect(response.status).toBe(201);
    expect(traceId).toMatch(/^[0-9a-f]{32}$/);
    expect((await activityTraceIds(testDb.db, aurora.id)).at(-1)).toBe(traceId);
  });

  it('[api:create-task] the new task’s ref follows the workspace’s numbering', async () => {
    const first = TaskOutput.parse(await (await create(breeze, { listId: listOf(breeze), title: 'First new' }, 'ref-1')).json());
    const second = TaskOutput.parse(await (await create(breeze, { listId: listOf(breeze), title: 'Second new' }, 'ref-2')).json());

    expect(Number(second.ref.slice('TASK-'.length))).toBe(Number(first.ref.slice('TASK-'.length)) + 1);
  });

  it('[api:create-task] a violated domain rule (start after due date) returns 422 with the path, and nothing is written', async () => {
    const before = await workspaceSnapshot(testDb.db, aurora.id);

    const response = await create(aurora, { listId: listOf(aurora), title: 'Dates swapped', startDate: '2026-12-10', dueDate: '2026-12-01' }, 'create-dates');

    expect(response.status).toBe(422);
    expect((await errorOf(response)).details).toEqual({ issues: [{ path: ['startDate'], code: 'start_after_due' }] });
    expect(await workspaceSnapshot(testDb.db, aurora.id)).toEqual(before);
  });
});

describe('[api:task-type] task type and priority', () => {
  it('[api:task-type] POST with a type returns the type, and reading by id carries the same type', async () => {
    const response = await create(aurora, { listId: listOf(aurora), title: 'Fix the login', taskType: 'bug', priority: 'urgent' }, 'type-bug');

    expect(response.status).toBe(201);
    const created = TaskOutput.parse(await response.json());
    expect(created).toMatchObject({ taskType: 'bug', priority: 'urgent' });
    const read = TaskOutput.parse(await (await get(`${tasksUrl(aurora.id)}/${created.id}`)).json());
    expect(read.taskType).toBe('bug');
  });

  it('[api:task-type] POST without a type, or with type null, returns task', async () => {
    const absent = TaskOutput.parse(await (await create(aurora, { listId: listOf(aurora), title: 'No type given' }, 'type-absent')).json());
    const nulled = TaskOutput.parse(await (await create(aurora, { listId: listOf(aurora), title: 'Type null given', taskType: null, priority: null }, 'type-null')).json());

    expect(absent).toMatchObject({ taskType: 'task', priority: null });
    expect(nulled).toMatchObject({ taskType: 'task', priority: null });
  });

  it('[api:task-type] an invalid type and priority low return 422 with the field path, and nothing is written', async () => {
    const before = await workspaceSnapshot(testDb.db, aurora.id);

    const badType = await create(aurora, { listId: listOf(aurora), title: 'Type invalid', taskType: 'epico' }, 'type-invalid');
    const lowPriority = await create(aurora, { listId: listOf(aurora), title: 'Priority low', priority: 'low' }, 'priority-low');

    expect(badType.status).toBe(422);
    expect((await errorOf(badType)).details).toEqual({ issues: [{ path: ['body', 'taskType'], code: 'invalid_value' }] });
    expect(lowPriority.status).toBe(422);
    expect((await errorOf(lowPriority)).details).toEqual({ issues: [{ path: ['body', 'priority'], code: 'invalid_value' }] });
    expect(await workspaceSnapshot(testDb.db, aurora.id)).toEqual(before);
  });
});

describe('[api:idempotency-required] Idempotency-Key header', () => {
  it('[api:idempotency-required] without the header, or with an invalid key, returns 422 and nothing is written', async () => {
    const before = await workspaceSnapshot(testDb.db, aurora.id);

    const missing = await create(aurora, { listId: listOf(aurora), title: 'No key' }, undefined);
    const tooLong = await create(aurora, { listId: listOf(aurora), title: 'Long key' }, 'k'.repeat(201));

    expect(missing.status).toBe(422);
    expect((await errorOf(missing)).details).toEqual({ issues: [{ path: ['header', 'idempotency-key'], code: 'invalid_type' }] });
    expect(tooLong.status).toBe(422);
    expect(await workspaceSnapshot(testDb.db, aurora.id)).toEqual(before);
  });
});

describe('[api:idempotent-repeat] repeating the request with the same key', () => {
  it('[api:idempotent-repeat] the repeat returns 200 with Idempotency-Replayed and the same task, without creating another', async () => {
    const body = { listId: listOf(aurora), title: 'Created only once' };
    const first = await create(aurora, body, 'repeats-1');
    const before = await workspaceSnapshot(testDb.db, aurora.id);

    const second = await create(aurora, body, 'repeats-1');

    expect(first.status).toBe(201);
    expect(first.headers.get('Idempotency-Replayed')).toBeNull();
    expect(second.status).toBe(200);
    expect(second.headers.get('Idempotency-Replayed')).toBe('true');
    expect(TaskOutput.parse(await second.json())).toEqual(TaskOutput.parse(await first.json()));
    expect(await workspaceSnapshot(testDb.db, aurora.id)).toEqual(before);
  });

  it('[api:idempotent-repeat] five simultaneous requests with the same key create only one task: one 201 and four 200', async () => {
    const before = await workspaceSnapshot(testDb.db, aurora.id);
    const body = { listId: listOf(aurora), title: 'Race of repeats' };

    const responses = await Promise.all(Array.from({ length: 5 }, () => create(aurora, body, 'repeats-race')));

    expect(responses.map((response) => response.status).sort()).toEqual([200, 200, 200, 200, 201]);
    const tasks = await Promise.all(responses.map(async (response) => TaskOutput.parse(await response.json())));
    expect(new Set(tasks.map((task) => task.id)).size).toBe(1);
    expect((await workspaceSnapshot(testDb.db, aurora.id)).tasks).toBe(before.tasks + 1);
  });

  it('[api:idempotent-repeat] the same key in another workspace is another request and creates another task', async () => {
    const inAurora = await create(aurora, { listId: listOf(aurora), title: 'Same key' }, 'key-per-workspace');
    const inBreeze = await create(breeze, { listId: listOf(breeze), title: 'Same key' }, 'key-per-workspace');

    expect([inAurora.status, inBreeze.status]).toEqual([201, 201]);
  });
});

describe('[api:idempotency-conflict] the same key with another request', () => {
  it('[api:idempotency-conflict] returns 409 with the idempotency reason and neither creates nor changes anything', async () => {
    const first = await create(aurora, { listId: listOf(aurora), title: 'Original request' }, 'conflict-1');
    const before = await workspaceSnapshot(testDb.db, aurora.id);

    const second = await create(aurora, { listId: listOf(aurora), title: 'Request different' }, 'conflict-1');

    expect(first.status).toBe(201);
    expect(second.status).toBe(409);
    expect(await errorOf(second)).toMatchObject({ code: 'conflict', details: { reason: 'idempotency' } });
    expect(await workspaceSnapshot(testDb.db, aurora.id)).toEqual(before);
  });
});

describe('[api:read-task] read by id and by ref', () => {
  it('[api:read-task] reads the seed task by ref and by id, with the contract’s fields', async () => {
    const [first] = aurora.tasks;

    const byRef = await get(`${tasksUrl(aurora.id)}/${first?.ref ?? ''}`);
    const byId = await get(`${tasksUrl(aurora.id)}/${first?.id ?? ''}`);

    expect(byRef.status).toBe(200);
    const task = TaskOutput.parse(await byRef.json());
    expect(task).toMatchObject({ id: first?.id, ref: first?.ref, title: 'Review the launch action', workspaceId: aurora.id });
    expect(TaskOutput.parse(await byId.json())).toEqual(task);
  });

  it('[api:read-task] the archived task stays readable, with archivedAt', async () => {
    const archived = aurora.tasks.find((task) => task.archived);

    const response = await get(`${tasksUrl(aurora.id)}/${archived?.ref ?? ''}`);

    expect(TaskOutput.parse(await response.json()).archivedAt).toBe('2026-10-01T12:00:00.000Z');
  });

  it('[api:read-task] a nonexistent ref returns 404 not_found of task; a locator that is neither an id nor a ref returns 422', async () => {
    const missing = await get(`${tasksUrl(aurora.id)}/TASK-9999`);
    const invalid = await get(`${tasksUrl(aurora.id)}/anything-at-all`);

    expect(missing.status).toBe(404);
    expect(await errorOf(missing)).toMatchObject({ code: 'not_found', details: { resource: 'task' } });
    expect(invalid.status).toBe(422);
    expect((await errorOf(invalid)).details).toEqual({ issues: [{ path: ['task'], code: 'invalid_locator' }] });
  });

  it('[api:read-task] the same ref in each workspace is that workspace’s task', async () => {
    const inAurora = TaskOutput.parse(await (await get(`${tasksUrl(aurora.id)}/TASK-1`)).json());
    const inBreeze = TaskOutput.parse(await (await get(`${tasksUrl(breeze.id)}/TASK-1`)).json());

    expect(inAurora.title).toBe('Review the launch action');
    expect(inBreeze.title).toBe('Organize the cooperation meeting');
  });
});

describe('[api:search] lexical search', () => {
  const search = async (workspace: { id: string }, query: string) =>
    SearchTasksPage.parse(await (await get(`/workspaces/${workspace.id}/search/tasks?${query}`)).json());

  it('[api:search] finds regardless of accents and case, only in the route’s workspace, and leaves the archived ones out', async () => {
    const found = await search(aurora, `q=${encodeURIComponent('RÉPORT')}`);
    const other = await search(breeze, 'q=report');
    const archived = await search(aurora, `q=${encodeURIComponent('Old winter café campaign')}`);

    expect(found.items.map((hit) => hit.title).sort()).toEqual(['Check numbers in the report', 'Prepare production report']);
    expect(other.items).toEqual([]);
    expect(archived.items).toEqual([]);
  });

  it('[api:search] the exact ref comes first, and limit cuts the results', async () => {
    const byRef = await search(aurora, 'q=TASK-3');
    const limited = await search(aurora, 'q=report&limit=1');

    expect(byRef.items[0]?.ref).toBe('TASK-3');
    expect(limited.items).toHaveLength(1);
  });

  it('[api:search] a term with no results returns the empty list, with 200', async () => {
    const response = await get(`/workspaces/${aurora.id}/search/tasks?q=zzzxyznada`);

    expect(response.status).toBe(200);
    expect(SearchTasksPage.parse(await response.json())).toEqual({ items: [], nextCursor: null });
  });
});

describe('[api:full-search-and-pagination] search with the task fields and by cursor, for real', () => {
  const page = async (workspace: { id: string }, query: string) => {
    const response = await get(`/workspaces/${workspace.id}/search/tasks?${query}`);
    expect(response.status).toBe(200);
    return SearchTasksPage.parse(await response.json());
  };

  it('[api:full-search-and-pagination] each result carries the task summary fields as the list shows them', async () => {
    const created = TaskOutput.parse(
      await (
        await create(aurora, { listId: listOf(aurora), title: 'Calendar zqfield', priority: 'urgent', taskType: 'bug', startDate: '2026-11-02', dueDate: '2026-11-20', estimateMinutes: 45 }, 'fields-1')
      ).json(),
    );

    const { items } = await page(aurora, 'q=zqfield');

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: created.id,
      ref: created.ref,
      statusGroup: 'not_started',
      priority: 'urgent',
      taskType: 'bug',
      startDate: '2026-11-02',
      dueDate: '2026-11-20',
      assigneeActorId: null,
      estimateMinutes: 45,
      revision: 1,
      updatedByActorId: aurora.userActorId,
      updatedAt: created.updatedAt,
      subtasks: { total: 0, closed: 0 },
      snippet: null,
    });
  });

  it('[api:full-search-and-pagination] the pages follow nextCursor without repeating or losing results, and the last one carries null', async () => {
    for (const index of [1, 2, 3, 4, 5]) await create(aurora, { listId: listOf(aurora), title: `Inventory zqpage ${String(index)}` }, `page-${String(index)}`);
    const all = await page(aurora, 'q=zqpage&limit=50');

    const first = await page(aurora, 'q=zqpage&limit=2');
    const second = await page(aurora, `q=zqpage&limit=2&cursor=${first.nextCursor ?? ''}`);
    const third = await page(aurora, `q=zqpage&limit=2&cursor=${second.nextCursor ?? ''}`);

    expect(all.items).toHaveLength(5);
    expect(all.nextCursor).toBeNull();
    expect([first, second, third].map((result) => result.items.length)).toEqual([2, 2, 1]);
    expect([first.nextCursor === null, second.nextCursor === null, third.nextCursor === null]).toEqual([false, false, true]);
    expect([...first.items, ...second.items, ...third.items].map((hit) => hit.ref)).toEqual(all.items.map((hit) => hit.ref));
  });

  it('[api:full-search-and-pagination] a cursor from another term is 422 at cursor, and so is an invented cursor', async () => {
    const first = await page(aurora, 'q=zqpage&limit=1');

    const otherTerm = await get(`/workspaces/${aurora.id}/search/tasks?q=report&cursor=${first.nextCursor ?? ''}`);
    const invented = await get(`/workspaces/${aurora.id}/search/tasks?q=zqpage&cursor=made-up`);

    for (const [response, code] of [[otherTerm, 'cursor_query_mismatch'], [invented, 'invalid_cursor']] as const) {
      expect(response.status).toBe(422);
      expect((await errorOf(response)).details?.issues).toEqual([{ path: ['cursor'], code }]);
    }
  });
});

describe('[api:search-with-excerpt] description excerpt in search', () => {
  const search = async (workspace: { id: string }, query: string) => {
    const response = await get(`/workspaces/${workspace.id}/search/tasks?${query}`);
    expect(response.status).toBe(200);
    return await response.json();
  };

  it('[api:search-with-excerpt] the route returns the description excerpt with the matching part marked, in the response schema', async () => {
    const body = await search(aurora, 'q=SPREADSHEET');

    expect(body).toMatchObject({
      items: [
        {
          ref: 'TASK-3',
          snippet: [
            { text: 'Compare with the ', match: false },
            { text: 'spreadsheet', match: true },
            { text: '.', match: false },
          ],
        },
      ],
    });
    expect(SearchTasksPage.parse(body).items[0]?.snippet).toHaveLength(3);
  });

  it('[api:search-with-excerpt] the excerpt is null when the term is only in the title or the ref', async () => {
    const byTitle = SearchTasksPage.parse(await search(aurora, 'q=launch'));
    const byRef = SearchTasksPage.parse(await search(aurora, 'q=TASK-2'));

    expect(byTitle.items.map((hit) => [hit.ref, hit.snippet])).toEqual([['TASK-1', null]]);
    expect(byRef.items[0]).toMatchObject({ ref: 'TASK-2', snippet: null });
  });

  it('[api:search-with-excerpt] another workspace’s description never appears in the excerpt, and the limit still applies', async () => {
    const aurorasOnly = SearchTasksPage.parse(await search(aurora, 'q=budgets'));
    const breezes = SearchTasksPage.parse(await search(breeze, 'q=budgets'));
    const limited = SearchTasksPage.parse(await search(aurora, 'q=report&limit=1'));

    expect(aurorasOnly.items).toEqual([]);
    expect(breezes.items.map((hit) => hit.snippet?.filter((part) => part.match).map((part) => part.text))).toEqual([['budgets']]);
    expect(limited.items).toHaveLength(1);
  });
});

describe('[api:cross-workspace] a workspace the user is not a member of', () => {
  const missingWorkspace = '019a0000-0000-7000-8000-00000000ffff';

  it('[api:cross-workspace] all workspace routes return the same 404 for a workspace that is not the user’s and for one that does not exist, without writing anything', async () => {
    const before = await workspaceSnapshot(testDb.db, stranger.workspaceId);
    const calls = (workspaceId: string) => [
      get(`${tasksUrl(workspaceId)}/TASK-1`),
      get(`/workspaces/${workspaceId}/search/tasks?q=any`),
      create({ id: workspaceId }, { listId: stranger.listId, title: 'Intrusion' }, `crosswise-${workspaceId}`),
    ];

    const [foreign, absent] = await Promise.all([Promise.all(calls(stranger.workspaceId)), Promise.all(calls(missingWorkspace))]);

    for (const response of [...foreign, ...absent]) {
      expect(response.status).toBe(404);
      expect(await errorOf(response)).toMatchObject({ code: 'not_found', message: 'Not found.', details: { resource: 'workspace' } });
    }
    expect(await workspaceSnapshot(testDb.db, stranger.workspaceId)).toEqual(before);
  });

  it('[api:cross-workspace] a task from one of the user’s workspaces does not appear through the other’s route, and a list that is not the user’s returns 404 of list', async () => {
    const inBreeze = breeze.tasks[0];

    const read = await get(`${tasksUrl(aurora.id)}/${inBreeze?.id ?? ''}`);
    const wrongList = await create(aurora, { listId: listOf(breeze), title: 'List of other workspace' }, 'crosswise-list');

    expect(read.status).toBe(404);
    expect(await errorOf(read)).toMatchObject({ details: { resource: 'task' } });
    expect(wrongList.status).toBe(404);
    expect(await errorOf(wrongList)).toMatchObject({ details: { resource: 'list' } });
  });
});
