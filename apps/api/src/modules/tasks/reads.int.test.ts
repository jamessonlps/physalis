import {
  ErrorResponse,
  ListSubtasksOutput,
  ListTaskActivityOutput,
  ListTasksOutput,
  MyWorkOutput,
  TaskOutput,
  type TaskSummary,
} from '@physalis/contracts';
import { createCore } from '@physalis/core';
import {
  archiveTask,
  createCoreFixture,
  createList,
  openTestDb,
  seedSynthetic,
  TEST_USER_PASSWORD,
  type CoreFixture,
  type SeededWorkspace,
  type TestDb,
} from '@physalis/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClient, createContractApp, loginOverHttp, type ContractClient } from '../../../test-kit/contract-kit.ts';
import { movableClock } from '../../../test-kit/fake-core.ts';

const clock = movableClock(new Date('2026-11-06T12:00:00.000Z'));

let testDb: TestDb;
let api: ContractClient;
let aurora: SeededWorkspace;
let breeze: SeededWorkspace;
let stranger: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb();
  const app = createContractApp(createCore(testDb.db), clock);
  api = createClient(app, await loginOverHttp(app, 'dev@physalis.local', TEST_USER_PASSWORD));
  [aurora, breeze] = (await seedSynthetic(testDb)).workspaces;
  stranger = await createCoreFixture(testDb.db, "Someone else's workspace");
});

afterAll(async () => {
  await testDb.dispose();
});

const base = (workspace: { id: string }) => `/workspaces/${workspace.id}`;

async function errorOf(response: Response) {
  return ErrorResponse.parse(await response.json()).error;
}

let requestCount = 0;
const nextKey = () => `read-${String((requestCount += 1))}`;

async function freshList(workspace: SeededWorkspace, name: string) {
  const { list, notStarted, active, closed } = await createList(testDb.db, { workspaceId: workspace.id, spaceId: workspace.spaceIds[0], name });
  return { id: list.id, statusIds: { notStarted: notStarted.id, active: active.id, closed: closed.id } };
}

type FreshList = Awaited<ReturnType<typeof freshList>>;

async function createTask(workspace: SeededWorkspace, listId: string, title: string, extra: Record<string, unknown> = {}): Promise<TaskOutput> {
  const response = await api.post(`${base(workspace)}/tasks`, nextKey(), { listId, title, ...extra });
  expect(response.status).toBe(201);
  return TaskOutput.parse(await response.json());
}

async function edit(workspace: SeededWorkspace, task: TaskOutput, changes: Record<string, unknown>): Promise<TaskOutput> {
  const response = await api.patch(`${base(workspace)}/tasks/${task.id}`, nextKey(), { expectedRevision: task.revision, changes });
  expect(response.status).toBe(200);
  return TaskOutput.parse(await response.json());
}

async function listPage(workspace: SeededWorkspace, list: { id: string }, query = ''): Promise<ListTasksOutput> {
  const response = await api.get(`${base(workspace)}/lists/${list.id}/tasks${query === '' ? '' : `?${query}`}`);
  expect(response.status).toBe(200);
  return ListTasksOutput.parse(await response.json());
}

const titles = (page: { items: readonly { title: string }[] }): string[] => page.items.map((item) => item.title);

describe('[api:paginated-list] task list with filters and cursor', () => {
  let list: FreshList;
  const byTitle = new Map<string, TaskOutput>();

  beforeAll(async () => {
    list = await freshList(aurora, 'List of the pagination');
    const user = aurora.userActorId;
    const specs: [string, Record<string, unknown>][] = [
      ['Alpha report', { priority: 'urgent', taskType: 'bug', assigneeActorId: user }],
      ['Beta report', { priority: 'high', dueDate: '2027-03-05' }],
      ['Gamma quote', { priority: 'normal', taskType: 'research' }],
      ['Delta quote', { dueDate: '2027-03-01', taskType: 'bug' }],
      ['Epsilon task force', { priority: 'urgent' }],
      ['Zeta task force', { priority: 'high' }],
      ['Eta task force', {}],
    ];
    for (const [title, extra] of specs) byTitle.set(title, await createTask(aurora, list.id, title, extra));
    await edit(aurora, getTask('Gamma quote'), { statusId: list.statusIds.active });
    await edit(aurora, getTask('Zeta task force'), { statusId: list.statusIds.closed });
  });

  const getTask = (title: string): TaskOutput => {
    const task = byTitle.get(title);
    if (task === undefined) throw new Error(`task missing: ${title}`);
    return task;
  };

  it('[api:paginated-list] walks the pages by nextCursor, with the total on all of them, and joins the same tasks in the same order as reading a single page', async () => {
    const everything = await listPage(aurora, list, 'limit=100');
    const pages: ListTasksOutput[] = [];
    let cursor: string | null = null;

    do {
      pages.push(await listPage(aurora, list, `limit=2${cursor === null ? '' : `&cursor=${cursor}`}`));
      cursor = pages.at(-1)?.nextCursor ?? null;
    } while (cursor !== null);

    expect(titles(everything)).toEqual(['Alpha report', 'Beta report', 'Delta quote', 'Epsilon task force', 'Eta task force', 'Gamma quote']);
    expect(everything).toMatchObject({ nextCursor: null, total: 6 });
    expect(pages.map(titles)).toEqual([
      ['Alpha report', 'Beta report'],
      ['Delta quote', 'Epsilon task force'],
      ['Eta task force', 'Gamma quote'],
    ]);
    expect(pages.map((page) => page.total)).toEqual([6, 6, 6]);
    expect(pages.map((page) => page.nextCursor === null)).toEqual([false, false, true]);
    expect(pages.flatMap((page) => page.items)).toEqual(everything.items);
  });

  it('[api:paginated-list] each item carries the status group and the subtask count, and by default the closed group is left out', async () => {
    const page = await listPage(aurora, list);

    expect(page.items.find((item) => item.title === 'Gamma quote')).toMatchObject({ statusGroup: 'active', priority: 'normal', taskType: 'research' });
    expect(page.items.find((item) => item.title === 'Alpha report')).toMatchObject({ statusGroup: 'not_started', subtasks: { total: 0, closed: 0 }, assigneeActorId: aurora.userActorId });
    expect(titles(page)).not.toContain('Zeta task force');
  });

  it('[api:paginated-list] showClosed=true includes the closed group at the end and in the total; showClosed=false is the default', async () => {
    const withClosed = await listPage(aurora, list, 'showClosed=true');
    const without = await listPage(aurora, list, 'showClosed=false');

    expect(titles(withClosed).at(-1)).toBe('Zeta task force');
    expect(withClosed.total).toBe(7);
    expect(without.total).toBe(6);
  });

  it('[api:paginated-list] repeated priority and type filter by any of the values, and none is the task with no priority', async () => {
    const byPriority = await listPage(aurora, list, 'priority=urgent&priority=none');
    const byType = await listPage(aurora, list, 'type=bug&type=research');
    const both = await listPage(aurora, list, 'priority=urgent&type=bug');
    const single = await listPage(aurora, list, 'priority=high');

    expect(titles(byPriority)).toEqual(['Alpha report', 'Delta quote', 'Epsilon task force', 'Eta task force']);
    expect(titles(byType)).toEqual(['Alpha report', 'Delta quote', 'Gamma quote']);
    expect(titles(both)).toEqual(['Alpha report']);
    expect(titles(single)).toEqual(['Beta report']);
    expect(byPriority.total).toBe(4);
  });

  it('[api:paginated-list] assignee, q (accent- and case-insensitive, or the ref) and sort reach the core and change the result', async () => {
    const byAssignee = await listPage(aurora, list, `assignee=${aurora.userActorId}`);
    const byText = await listPage(aurora, list, `q=${encodeURIComponent('RÉPORT')}`);
    const byRef = await listPage(aurora, list, `q=${getTask('Eta task force').ref.toLowerCase()}`);
    const byDue = await listPage(aurora, list, 'sort=due');
    const byPriority = await listPage(aurora, list, 'sort=priority');

    expect(titles(byAssignee)).toEqual(['Alpha report']);
    expect(titles(byText)).toEqual(['Alpha report', 'Beta report']);
    expect(titles(byRef)).toEqual(['Eta task force']);
    expect(titles(byDue)).toEqual(['Delta quote', 'Beta report', 'Alpha report', 'Epsilon task force', 'Eta task force', 'Gamma quote']);
    expect(titles(byPriority)).toEqual(['Alpha report', 'Epsilon task force', 'Beta report', 'Delta quote', 'Eta task force', 'Gamma quote']);
  });

  it('[api:paginated-list] a cursor that is not ours, or that belongs to another query, returns 422 at the cursor path; an invalid filter and limit return 422 at query', async () => {
    const first = await listPage(aurora, list, 'limit=2');

    const garbage = await api.get(`${base(aurora)}/lists/${list.id}/tasks?cursor=garbage`);
    const otherSort = await api.get(`${base(aurora)}/lists/${list.id}/tasks?sort=due&cursor=${first.nextCursor ?? ''}`);
    const otherFilter = await api.get(`${base(aurora)}/lists/${list.id}/tasks?priority=high&cursor=${first.nextCursor ?? ''}`);
    const badFilter = await api.get(`${base(aurora)}/lists/${list.id}/tasks?priority=low&limit=0`);

    expect((await errorOf(garbage)).details).toEqual({ issues: [{ path: ['cursor'], code: 'invalid_cursor' }] });
    expect((await errorOf(otherSort)).details).toEqual({ issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }] });
    expect((await errorOf(otherFilter)).details).toEqual({ issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }] });
    expect(badFilter.status).toBe(422);
    expect((await errorOf(badFilter)).details?.issues?.map((issue) => issue.path.join('.')).sort()).toEqual(['query.limit', 'query.priority']);
  });

  it('[api:paginated-list] a list with no tasks returns the empty page, with total 0 and no cursor', async () => {
    const empty = await freshList(aurora, 'List empty');

    expect(await listPage(aurora, empty)).toEqual({ items: [], nextCursor: null, total: 0 });
  });
});

describe('[api:subtasks-and-history] subtasks and history, by id or by ref', () => {
  it('[api:subtasks-and-history] subtasks come by id and by ref, without the archived ones, and the parent counts the direct and the closed ones', async () => {
    const list = await freshList(aurora, 'List of subtasks');
    const parent = await createTask(aurora, list.id, 'Parent with children');
    const first = await createTask(aurora, list.id, 'Child one', { parentTaskId: parent.id });
    await createTask(aurora, list.id, 'Child two', { parentTaskId: parent.id });
    const hidden = await createTask(aurora, list.id, 'Archived child', { parentTaskId: parent.id });
    await edit(aurora, first, { statusId: list.statusIds.closed });
    await archiveTask(testDb.db, hidden.id);

    const byId = await api.get(`${base(aurora)}/tasks/${parent.id}/subtasks`);
    const byRef = await api.get(`${base(aurora)}/tasks/${parent.ref.toLowerCase()}/subtasks`);

    expect(byId.status).toBe(200);
    const subtasks = ListSubtasksOutput.parse(await byId.json());
    expect(titles(subtasks)).toEqual(['Child one', 'Child two']);
    expect(subtasks.items.map((item) => [item.parentTaskId, item.statusGroup])).toEqual([[parent.id, 'closed'], [parent.id, 'not_started']]);
    expect(ListSubtasksOutput.parse(await byRef.json())).toEqual(subtasks);
    const [row] = (await listPage(aurora, list)).items.filter((item: TaskSummary) => item.id === parent.id);
    expect(row?.subtasks).toEqual({ total: 2, closed: 1 });
  });

  it('[api:subtasks-and-history] the seed task with one subtask returns it, and one without subtasks returns an empty list', async () => {
    const [, withChild, child] = aurora.tasks;

    const parent = ListSubtasksOutput.parse(await (await api.get(`${base(aurora)}/tasks/${withChild?.ref ?? ''}/subtasks`)).json());
    const leaf = ListSubtasksOutput.parse(await (await api.get(`${base(aurora)}/tasks/${child?.ref ?? ''}/subtasks`)).json());

    expect(parent.items.map((item) => [item.id, item.ref, item.title])).toEqual([[child?.id, child?.ref, 'Check numbers in the report']]);
    expect(leaf).toEqual({ items: [] });
  });

  it('[api:subtasks-and-history] the history comes from oldest to newest, with the actor and the field changes of each edit, the same by id and by ref', async () => {
    const list = await freshList(aurora, 'List of the history');
    const created = await createTask(aurora, list.id, 'With history', { priority: 'normal' });
    const edited = await edit(aurora, created, { title: 'With history revised', priority: null });
    await edit(aurora, edited, { dueDate: '2027-01-15' });

    const byId = ListTaskActivityOutput.parse(await (await api.get(`${base(aurora)}/tasks/${created.id}/activity`)).json());
    const byRef = ListTaskActivityOutput.parse(await (await api.get(`${base(aurora)}/tasks/${created.ref}/activity`)).json());

    expect(byRef).toEqual(byId);
    expect(byId.nextCursor).toBeNull();
    expect(byId.items.map((entry) => [entry.operation, entry.revision])).toEqual([['create_task', 1], ['update_task', 2], ['update_task', 3]]);
    expect(byId.items.map((entry) => entry.changes)).toEqual([
      [],
      [
        { field: 'title', from: 'With history', to: 'With history revised' },
        { field: 'priority', from: 'normal', to: null },
      ],
      [{ field: 'dueDate', from: null, to: '2027-01-15' }],
    ]);
    expect(byId.items.map((entry) => [entry.actor.id, entry.actor.kind])).toEqual(Array.from({ length: 3 }, () => [aurora.userActorId, 'user']));
  });

  it('[api:subtasks-and-history] the history pages by nextCursor, one entry per page, and joins to the same result as the full read', async () => {
    const list = await freshList(aurora, 'List of the history paginated');
    const created = await createTask(aurora, list.id, 'Long History');
    const edited = await edit(aurora, created, { title: 'Long History 2' });
    await edit(aurora, edited, { title: 'Long History 3' });
    const url = `${base(aurora)}/tasks/${created.id}/activity`;
    const whole = ListTaskActivityOutput.parse(await (await api.get(`${url}?limit=100`)).json());
    const pages: ListTaskActivityOutput[] = [];
    let cursor: string | null = null;

    do {
      pages.push(ListTaskActivityOutput.parse(await (await api.get(`${url}?limit=1${cursor === null ? '' : `&cursor=${cursor}`}`)).json()));
      cursor = pages.at(-1)?.nextCursor ?? null;
    } while (cursor !== null);

    expect(pages.map((page) => page.items.length)).toEqual([1, 1, 1]);
    expect(pages.flatMap((page) => page.items)).toEqual(whole.items);
    expect(whole.items).toHaveLength(3);
    const other = await api.get(`${base(aurora)}/tasks/${aurora.tasks[0]?.id ?? ''}/activity?cursor=${pages[0]?.nextCursor ?? ''}`);
    expect(other.status).toBe(422);
    expect((await errorOf(other)).details).toEqual({ issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }] });
  });

  it('[api:subtasks-and-history] an archived task, a ref that does not exist, and a deleted task return 404 of task; a locator that is neither an id nor a ref returns 422 at task', async () => {
    const archived = aurora.tasks.find((task) => task.archived);

    const responses = [
      await api.get(`${base(aurora)}/tasks/${archived?.id ?? ''}/subtasks`),
      await api.get(`${base(aurora)}/tasks/${archived?.ref ?? ''}/activity`),
      await api.get(`${base(aurora)}/tasks/TASK-9999/subtasks`),
      await api.get(`${base(aurora)}/tasks/TASK-9999/activity`),
    ];
    const invalid = await api.get(`${base(aurora)}/tasks/anything-at-all/subtasks`);

    for (const response of responses) {
      expect(response.status).toBe(404);
      expect((await errorOf(response)).details).toEqual({ resource: 'task' });
    }
    expect(invalid.status).toBe(422);
    expect((await errorOf(invalid)).details).toEqual({ issues: [{ path: ['task'], code: 'invalid_locator' }] });
  });
});

describe('[api:my-work] overdue, of the week, and completed', () => {
  const TODAY = '2026-11-10';
  const WEEK_START = '2026-11-08';
  const query = (today: string, weekStart: string) => `today=${today}&weekStart=${weekStart}`;

  it('[api:my-work] separates overdue, of the week, and completed by the request’s today and weekStart, without those from another week, without a date, or from another workspace', async () => {
    const list = await freshList(aurora, 'List of My work');
    const other = await freshList(breeze, 'List of My work from Breeze');
    await createTask(aurora, list.id, 'Last Saturday', { dueDate: '2026-11-07' });
    await createTask(aurora, list.id, 'Today, no priority', { dueDate: TODAY });
    await createTask(aurora, list.id, 'Today urgent', { dueDate: TODAY, priority: 'urgent' });
    await createTask(aurora, list.id, 'Tomorrow', { dueDate: '2026-11-11' });
    await createTask(aurora, list.id, 'Sunday next', { dueDate: '2026-11-15' });
    await createTask(aurora, list.id, 'No date');
    const done = await createTask(aurora, list.id, 'Today already done', { dueDate: TODAY });
    await edit(aurora, done, { statusId: list.statusIds.closed });
    await createTask(breeze, other.id, 'Today at Breeze', { dueDate: TODAY });

    const response = await api.get(`${base(aurora)}/my-work?${query(TODAY, WEEK_START)}`);

    expect(response.status).toBe(200);
    const work = MyWorkOutput.parse(await response.json());
    expect([work.weekStart, work.weekEnd]).toEqual([WEEK_START, '2026-11-14']);
    expect(titles(work.overdue)).toEqual(['Last Saturday']);
    expect(work.overdue.total).toBe(1);
    expect(titles(work.week)).toEqual(['Today urgent', 'Today, no priority', 'Tomorrow']);
    expect(work.week.total).toBe(3);
    expect(titles(work.done)).toEqual(['Today already done']);
    expect(work.done.total).toBe(1);
  });

  it('[api:my-work] the request decides what today is and which week it is: another today or weekStart changes the groups, and the server clock, even far ahead, does not come in', async () => {
    const serverNow = clock.now();
    clock.set(new Date('2026-11-25T12:00:00.000Z'));
    try {
      const get = async (today: string, weekStart: string) =>
        MyWorkOutput.parse(await (await api.get(`${base(aurora)}/my-work?${query(today, weekStart)}`)).json());
      const sameDay = await get(TODAY, WEEK_START);
      const nextWeek = await get(TODAY, '2026-11-15');
      const nextWeekLater = await get('2026-11-12', '2026-11-15');
      const farAway = await get('2020-01-01', '2019-12-29');

      expect(titles(sameDay.overdue)).toEqual(['Last Saturday']);
      expect(titles(sameDay.week)).toEqual(['Today urgent', 'Today, no priority', 'Tomorrow']);
      expect(titles(nextWeek.overdue)).toEqual(['Last Saturday']);
      expect(titles(nextWeek.week)).toEqual(['Sunday next']);
      expect(titles(nextWeekLater.overdue)).toEqual(['Last Saturday', 'Today urgent', 'Today, no priority', 'Tomorrow']);
      expect(farAway).toEqual({
        weekStart: '2019-12-29',
        weekEnd: '2020-01-04',
        overdue: { items: [], total: 0 },
        week: { items: [], total: 0 },
        done: { items: [], total: 0 },
      });
    } finally {
      clock.set(serverNow);
    }
  });

  it('[api:my-work] without today or weekStart, or with an invalid date, returns 422 at the query, and a weekStart that is not a Sunday returns 422 at weekStart', async () => {
    const noToday = await api.get(`${base(aurora)}/my-work?weekStart=${WEEK_START}`);
    const noWeek = await api.get(`${base(aurora)}/my-work?today=${TODAY}`);
    const invalid = await api.get(`${base(aurora)}/my-work?${query('2026-13-45', WEEK_START)}`);
    const monday = await api.get(`${base(aurora)}/my-work?${query(TODAY, '2026-11-09')}`);

    expect(noToday.status).toBe(422);
    expect((await errorOf(noToday)).details).toEqual({ issues: [{ path: ['query', 'today'], code: 'invalid_type' }] });
    expect(noWeek.status).toBe(422);
    expect((await errorOf(noWeek)).details).toEqual({ issues: [{ path: ['query', 'weekStart'], code: 'invalid_type' }] });
    expect(invalid.status).toBe(422);
    expect((await errorOf(invalid)).details?.issues?.[0]?.path).toEqual(['query', 'today']);
    expect(monday.status).toBe(422);
    expect((await errorOf(monday)).details).toEqual({ issues: [{ path: ['weekStart'], code: 'not_sunday' }] });
  });
});

describe('[api:cross-workspace-reads] the reads do not cross workspaces', () => {
  const missingWorkspace = '019a0000-0000-7000-8000-00000000ffff';

  it('[api:cross-workspace-reads] a workspace the user is not a member of, or that does not exist, returns the same 404 for the workspace on all reads', async () => {
    const reads = (workspaceId: string) => [
      api.get(`/workspaces/${workspaceId}/hierarchy`),
      api.get(`/workspaces/${workspaceId}/lists/${stranger.listId}/tasks`),
      api.get(`/workspaces/${workspaceId}/tasks/TASK-1/subtasks`),
      api.get(`/workspaces/${workspaceId}/tasks/TASK-1/activity`),
      api.get(`/workspaces/${workspaceId}/my-work?today=2026-11-10&weekStart=2026-11-08`),
    ];

    const responses = [...(await Promise.all(reads(stranger.workspaceId))), ...(await Promise.all(reads(missingWorkspace)))];

    expect(responses).toHaveLength(10);
    for (const response of responses) {
      expect(response.status).toBe(404);
      expect(await errorOf(response)).toMatchObject({ code: 'not_found', message: 'Not found.', details: { resource: 'workspace' } });
    }
  });

  it('[api:cross-workspace-reads] a list from another workspace of the user returns 404 of list, and a task from another workspace returns 404 of task on the subtasks and the history', async () => {
    const foreignList = breeze.lists[0]?.id ?? '';
    const foreignTask = breeze.tasks[1]?.id ?? '';

    const list = await api.get(`${base(aurora)}/lists/${foreignList}/tasks`);
    const subtasks = await api.get(`${base(aurora)}/tasks/${foreignTask}/subtasks`);
    const activity = await api.get(`${base(aurora)}/tasks/${foreignTask}/activity`);

    expect((await errorOf(list)).details).toEqual({ resource: 'list' });
    expect([list.status, subtasks.status, activity.status]).toEqual([404, 404, 404]);
    expect((await errorOf(subtasks)).details).toEqual({ resource: 'task' });
    expect((await errorOf(activity)).details).toEqual({ resource: 'task' });
  });

  it('[api:cross-workspace-reads] the same ref in the user’s two workspaces returns each one’s subtasks', async () => {
    const inBreeze = ListSubtasksOutput.parse(await (await api.get(`${base(breeze)}/tasks/TASK-2/subtasks`)).json());
    const inAurora = ListSubtasksOutput.parse(await (await api.get(`${base(aurora)}/tasks/TASK-2/subtasks`)).json());

    expect(titles(inAurora)).toEqual(['Check numbers in the report']);
    expect(titles(inBreeze)).toEqual(['Check prices of the quote']);
  });
});
