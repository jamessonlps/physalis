import { ErrorResponse, ListTasksOutput, notFound, type ValidationIssue } from '@physalis/contracts';
import { DomainFailure, type Core } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { ACTOR_ID, BEARER, OTHER_WORKSPACE_ID, SUMMARY, TASK, WORKSPACE_ID, createTestApp } from '../../../test-kit/fake-core.ts';

const BASE = `/workspaces/${WORKSPACE_ID}`;
const LIST_ID = TASK.listId;
const LIST_TASKS = `${BASE}/lists/${LIST_ID}/tasks`;
const PAGE = { items: [SUMMARY], nextCursor: null, total: 1 };
const EMPTY_WORK = {
  weekStart: '2026-11-08',
  weekEnd: '2026-11-14',
  overdue: { items: [], total: 0 },
  week: { items: [SUMMARY], total: 1 },
  done: { items: [], total: 0 },
};

function listApp(overrides: Partial<Core> = {}) {
  const listTasks = vi.fn<Core['listTasks']>(() => Promise.resolve(PAGE));
  return { ...createTestApp({ core: { listTasks, ...overrides } }), listTasks };
}

async function issuesOf(response: Response): Promise<ValidationIssue[]> {
  expect(response.status).toBe(422);
  const { error } = ErrorResponse.parse(await response.json());
  expect(error.code).toBe('validation');
  return error.details?.issues ?? [];
}

describe('[api:list-query] the list query reaches the core as the request', () => {
  it('[api:list-query] without parameters, the core receives only the list and empty filters, so its defaults apply', async () => {
    const { app, listTasks } = listApp();

    const response = await app.request(LIST_TASKS, { headers: BEARER });

    expect(response.status).toBe(200);
    expect(ListTasksOutput.parse(await response.json())).toEqual(PAGE);
    const ctx = { workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: response.headers.get('X-Trace-Id') };
    expect(listTasks).toHaveBeenCalledWith(ctx, { listId: LIST_ID, filters: {} });
  });

  it('[api:list-query] repeated parameters become lists, and a single parameter also becomes a one-item list', async () => {
    const { app, listTasks } = listApp();

    await app.request(`${LIST_TASKS}?priority=urgent&priority=none&type=bug&type=milestone&type=task`, { headers: BEARER });
    await app.request(`${LIST_TASKS}?priority=high&type=research`, { headers: BEARER });

    expect(listTasks.mock.calls.map((call) => call[1].filters)).toEqual([
      { priorities: ['urgent', 'none'], taskTypes: ['bug', 'milestone', 'task'] },
      { priorities: ['high'], taskTypes: ['research'] },
    ]);
  });

  it('[api:list-tag-filter] a repeatable ?tag= becomes filters.tagIds (a single parameter also becomes a list), together with the other filters', async () => {
    const { app, listTasks } = listApp();
    const first = '019a0000-0000-7000-8000-000000004001';
    const second = '019a0000-0000-7000-8000-000000004002';

    await app.request(`${LIST_TASKS}?tag=${first}&tag=${second}&priority=urgent`, { headers: BEARER });
    await app.request(`${LIST_TASKS}?tag=${second}`, { headers: BEARER });
    await app.request(LIST_TASKS, { headers: BEARER });

    expect(listTasks.mock.calls.map((call) => call[1].filters)).toEqual([{ priorities: ['urgent'], tagIds: [first, second] }, { tagIds: [second] }, {}]);
  });

  it('[api:list-tag-filter] an invalid tag id returns 422 at query.tag, alone or repeated, and so do more than 50 tags, without calling the core', async () => {
    const { app, listTasks } = listApp();
    const valid = '019a0000-0000-7000-8000-000000004001';

    const single = await issuesOf(await app.request(`${LIST_TASKS}?tag=not-an-id`, { headers: BEARER }));
    const repeated = await issuesOf(await app.request(`${LIST_TASKS}?tag=${valid}&tag=not-an-id`, { headers: BEARER }));
    const many = await issuesOf(await app.request(`${LIST_TASKS}?${Array.from({ length: 51 }, () => `tag=${valid}`).join('&')}`, { headers: BEARER }));

    expect(single.map((issue) => issue.path)).toEqual([['query', 'tag']]);
    expect(repeated.map((issue) => issue.path)).toEqual([['query', 'tag', '1']]);
    expect(many.map((issue) => issue.path)).toEqual([['query', 'tag']]);
    expect(listTasks).not.toHaveBeenCalled();
  });

  it('[api:list-query] showClosed true and false arrive as booleans, and the assignee, the text, the sort, the cursor and the limit arrive as they came', async () => {
    const { app, listTasks } = listApp();
    const query = new URLSearchParams({ showClosed: 'false', assignee: ACTOR_ID, q: 'production report', sort: 'due', cursor: 'abc_-123', limit: '25' });

    await app.request(`${LIST_TASKS}?${query.toString()}`, { headers: BEARER });
    await app.request(`${LIST_TASKS}?showClosed=true&limit=100`, { headers: BEARER });

    expect(listTasks.mock.calls.map((call) => call[1])).toEqual([
      {
        listId: LIST_ID,
        sort: 'due',
        cursor: 'abc_-123',
        limit: 25,
        filters: { assigneeActorId: ACTOR_ID, showClosed: false, q: 'production report' },
      },
      { listId: LIST_ID, limit: 100, filters: { showClosed: true } },
    ]);
  });

  it.each([
    ['sort=none', ['query', 'sort'], 'invalid_value'],
    ['showClosed=sim', ['query', 'showClosed'], 'invalid_value'],
    ['assignee=not-a-uuid', ['query', 'assignee'], 'invalid_format'],
    ['limit=0', ['query', 'limit'], 'too_small'],
    ['limit=101', ['query', 'limit'], 'too_big'],
    ['limit=3.5', ['query', 'limit'], 'invalid_type'],
    ['limit=many', ['query', 'limit'], 'invalid_type'],
    ['cursor=', ['query', 'cursor'], 'too_small'],
    [`cursor=${'c'.repeat(1001)}`, ['query', 'cursor'], 'too_big'],
    [`q=${'q'.repeat(201)}`, ['query', 'q'], 'too_big'],
  ])('[api:list-query] %s returns 422 pointing at the field, without calling the core', async (query, path, code) => {
    const { app, listTasks } = listApp();

    const response = await app.request(`${LIST_TASKS}?${query}`, { headers: BEARER });

    expect(await issuesOf(response)).toEqual([{ path, code }]);
    expect(listTasks).not.toHaveBeenCalled();
  });

  it('[api:list-query] a priority or type outside the list returns 422 at query.priority and query.type, both alone and repeated', async () => {
    const { app, listTasks } = listApp();

    const single = await issuesOf(await app.request(`${LIST_TASKS}?priority=low`, { headers: BEARER }));
    const repeated = await issuesOf(await app.request(`${LIST_TASKS}?priority=urgent&priority=low&type=epico&type=bug`, { headers: BEARER }));

    expect(single.map((issue) => issue.path)).toEqual([['query', 'priority']]);
    expect(repeated.map((issue) => issue.path).sort()).toEqual([['query', 'priority'], ['query', 'type']]);
    expect(listTasks).not.toHaveBeenCalled();
  });

  it('[api:list-query] a route list that is not a UUID returns 422 at path.listId', async () => {
    const { app } = listApp();

    const response = await app.request(`${BASE}/lists/not-a-uuid/tasks`, { headers: BEARER });

    expect(await issuesOf(response)).toEqual([{ path: ['path', 'listId'], code: 'invalid_format' }]);
  });

  it('[api:list-query] the core’s domain error (a cursor from another query) comes out as 422 at the cursor path, and a list that is not the person’s as 404 of list', async () => {
    const mismatch = new DomainFailure({ kind: 'validation', issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }] });
    const first = listApp({ listTasks: () => Promise.reject(mismatch) });
    const second = listApp({ listTasks: () => Promise.reject(new DomainFailure(notFound('list'))) });

    const stale = await first.app.request(`${LIST_TASKS}?cursor=x`, { headers: BEARER });
    const foreign = await second.app.request(LIST_TASKS, { headers: BEARER });

    expect(await issuesOf(stale)).toEqual([{ path: ['cursor'], code: 'cursor_query_mismatch' }]);
    expect(foreign.status).toBe(404);
    expect(ErrorResponse.parse(await foreign.json()).error.details).toEqual({ resource: 'list' });
  });
});

describe('screen reads: what the API passes to the core', () => {
  it('[api:my-work-week] the hierarchy and "My work" use the route’s workspace context, and today and weekStart go to the core as they were sent', async () => {
    const hierarchy = { spaces: [] };
    const getHierarchy = vi.fn<Core['getHierarchy']>(() => Promise.resolve(hierarchy));
    const getMyWork = vi.fn<Core['getMyWork']>(() => Promise.resolve(EMPTY_WORK));
    const { app } = createTestApp({ core: { getHierarchy, getMyWork } });

    const hierarchyResponse = await app.request(`${BASE}/hierarchy`, { headers: BEARER });
    const workResponse = await app.request(`${BASE}/my-work?today=2026-11-10&weekStart=2026-11-08`, { headers: BEARER });

    expect(await hierarchyResponse.json()).toEqual(hierarchy);
    expect(await workResponse.json()).toEqual(EMPTY_WORK);
    const ctx = (response: Response) => ({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: response.headers.get('X-Trace-Id') });
    expect(getHierarchy).toHaveBeenCalledWith(ctx(hierarchyResponse));
    expect(getMyWork).toHaveBeenCalledWith(ctx(workResponse), '2026-11-10', '2026-11-08');
  });

  it('[api:my-work-week] "My work" requires today and weekStart as a valid YYYY-MM-DD: without them, in another format, or with a day that does not exist, it returns 422 at the query field', async () => {
    const getMyWork = vi.fn<Core['getMyWork']>();
    const { app } = createTestApp({ core: { getMyWork } });
    const get = async (query: string) => issuesOf(await app.request(`${BASE}/my-work${query}`, { headers: BEARER }));

    expect(await get('')).toEqual([
      { path: ['query', 'today'], code: 'invalid_type' },
      { path: ['query', 'weekStart'], code: 'invalid_type' },
    ]);
    expect(await get('?today=2026-11-10')).toEqual([{ path: ['query', 'weekStart'], code: 'invalid_type' }]);
    expect(await get('?weekStart=2026-11-08')).toEqual([{ path: ['query', 'today'], code: 'invalid_type' }]);
    expect((await get('?today=10/11/2026&weekStart=2026-11-08')).map((issue) => issue.path)).toEqual([['query', 'today']]);
    expect((await get('?today=2026-11-10&weekStart=08/11/2026')).map((issue) => issue.path)).toEqual([['query', 'weekStart']]);
    expect((await get('?today=2026-11-10&weekStart=2026-02-30')).map((issue) => issue.path)).toEqual([['query', 'weekStart']]);
    expect(getMyWork).not.toHaveBeenCalled();
  });

  it('[api:my-work-week] a weekStart that is not a Sunday is refused by the core and comes out as 422 at the weekStart field', async () => {
    const refusal = new DomainFailure({ kind: 'validation', issues: [{ path: ['weekStart'], code: 'not_sunday' }] });
    const getMyWork = vi.fn<Core['getMyWork']>(() => Promise.reject(refusal));
    const { app } = createTestApp({ core: { getMyWork } });

    const response = await app.request(`${BASE}/my-work?today=2026-11-10&weekStart=2026-11-09`, { headers: BEARER });

    expect(response.status).toBe(422);
    expect(await issuesOf(response)).toEqual([{ path: ['weekStart'], code: 'not_sunday' }]);
    expect(getMyWork).toHaveBeenCalledWith(expect.anything(), '2026-11-10', '2026-11-09');
  });

  it('subtasks and history pass the route’s ref or id to the core as received, without reading the task first', async () => {
    const getTask = vi.fn<Core['getTask']>(() => Promise.resolve(TASK));
    const listSubtasks = vi.fn<Core['listSubtasks']>(() => Promise.resolve({ items: [SUMMARY] }));
    const listTaskActivity = vi.fn<Core['listTaskActivity']>(() => Promise.resolve({ items: [], nextCursor: null }));
    const { app } = createTestApp({ core: { getTask, listSubtasks, listTaskActivity } });

    const subtasks = await app.request(`${BASE}/tasks/TASK-1/subtasks`, { headers: BEARER });
    const activity = await app.request(`${BASE}/tasks/TASK-1/activity?cursor=abc&limit=10`, { headers: BEARER });
    const byId = await app.request(`${BASE}/tasks/${TASK.id}/activity`, { headers: BEARER });

    expect(await subtasks.json()).toEqual({ items: [SUMMARY] });
    expect(await activity.json()).toEqual({ items: [], nextCursor: null });
    expect(byId.status).toBe(200);
    expect(getTask).not.toHaveBeenCalled();
    expect(listSubtasks).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: WORKSPACE_ID }), 'TASK-1');
    expect(listTaskActivity.mock.calls.map((call) => [call[1], call[2]])).toEqual([
      ['TASK-1', { cursor: 'abc', limit: 10 }],
      [TASK.id, {}],
    ]);
  });

  it('a ref that does not exist returns the core’s 404 of task on subtasks and history, and an invalid history page returns 422 without calling the core', async () => {
    const getTask = vi.fn<Core['getTask']>();
    const listSubtasks = vi.fn<Core['listSubtasks']>(() => Promise.reject(new DomainFailure(notFound('task'))));
    const listTaskActivity = vi.fn<Core['listTaskActivity']>(() => Promise.reject(new DomainFailure(notFound('task'))));
    const { app } = createTestApp({ core: { getTask, listSubtasks, listTaskActivity } });

    const subtasks = await app.request(`${BASE}/tasks/TASK-99/subtasks`, { headers: BEARER });
    const activity = await app.request(`${BASE}/tasks/TASK-99/activity`, { headers: BEARER });
    const badPage = await app.request(`${BASE}/tasks/TASK-1/activity?limit=0&cursor=`, { headers: BEARER });

    expect([subtasks.status, activity.status]).toEqual([404, 404]);
    expect(ErrorResponse.parse(await subtasks.json()).error.details).toEqual({ resource: 'task' });
    expect(await issuesOf(badPage)).toEqual(
      expect.arrayContaining([
        { path: ['query', 'limit'], code: 'too_small' },
        { path: ['query', 'cursor'], code: 'too_small' },
      ]),
    );
    expect(listSubtasks.mock.calls.map((call) => call[1])).toEqual(['TASK-99']);
    expect(listTaskActivity.mock.calls.map((call) => call[1])).toEqual(['TASK-99']);
    expect(getTask).not.toHaveBeenCalled();
  });

  it('a workspace the person is not a member of returns the same 404 on all reads, without calling the core', async () => {
    const refuse = () => Promise.reject(new Error('should not be called'));
    const { app } = createTestApp({
      core: { getHierarchy: refuse, listTasks: refuse, getTask: refuse, listSubtasks: refuse, listTaskActivity: refuse, getMyWork: refuse },
    });
    const stranger = `/workspaces/${OTHER_WORKSPACE_ID}`;

    const responses = [
      await app.request(`${stranger}/hierarchy`, { headers: BEARER }),
      await app.request(`${stranger}/lists/${LIST_ID}/tasks`, { headers: BEARER }),
      await app.request(`${stranger}/tasks/TASK-1/subtasks`, { headers: BEARER }),
      await app.request(`${stranger}/tasks/TASK-1/activity`, { headers: BEARER }),
      await app.request(`${stranger}/my-work?today=2026-11-10&weekStart=2026-11-08`, { headers: BEARER }),
    ];

    for (const response of responses) {
      expect(response.status).toBe(404);
      expect(ErrorResponse.parse(await response.json()).error.details).toEqual({ resource: 'workspace' });
    }
  });

  it('all the reads require a session', async () => {
    const { app } = createTestApp();
    const urls = [
      `${BASE}/hierarchy`,
      LIST_TASKS,
      `${BASE}/tasks/TASK-1/subtasks`,
      `${BASE}/tasks/TASK-1/activity`,
      `${BASE}/my-work?today=2026-11-10&weekStart=2026-11-08`,
    ];

    const statuses = await Promise.all(urls.map(async (url) => (await app.request(url)).status));

    expect(statuses).toEqual([401, 401, 401, 401, 401]);
  });
});
