import { BackupError } from '@physalis/backup';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ACTIVITY_SAMPLE, PROBE_TASK_TITLE, probeRestoredApi, SEARCH_MAX_PAGES, searchTermOf, type ProbePorts, type ProbeTarget } from './probe.ts';
import { MAX_TASKS_OPENED } from './sample.ts';

const AT = '2026-11-11T12:00:00.000Z';
const BASE = 'http://127.0.0.1:4999';
const V7_ID = '0190f5c2-7a1b-7c3d-8e4f-123456789abc';

interface FakeTask {
  readonly id: string;
  readonly workspaceId: string;
  readonly listId: string;
  readonly ref: string;
  readonly title: string;
  readonly listed: boolean;
  readonly archived?: boolean;
}

interface FakeList {
  readonly id: string;
  readonly inFolder: boolean;
}

interface FakeWorld {
  readonly users: Map<string, string[]>;
  readonly lists: Map<string, FakeList[]>;
  readonly tasks: FakeTask[];
  readonly requests: { method: string; url: URL; headers: Record<string, string> }[];
  override?: (method: string, url: URL) => Response | undefined;
  created: { id: string; ref: string; replayId?: string; title?: string; activityOperation?: string };
  pageSize: number;
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const summary = (task: FakeTask) => ({
  id: task.id,
  ref: task.ref,
  title: task.title,
  listId: task.listId,
  parentTaskId: null,
  statusId: randomUUID(),
  statusGroup: 'not_started',
  priority: null,
  taskType: 'task',
  startDate: null,
  dueDate: null,
  assigneeActorId: null,
  estimateMinutes: null,
  position: 'a0',
  revision: 1,
  updatedByActorId: null,
  updatedAt: AT,
  subtasks: { total: 0, closed: 0 },
  tags: [],
  checklist: { total: 0, closed: 0 },
  fields: {},
  blockedBy: 0,
  blocking: 0,
});

const output = (task: Pick<FakeTask, 'id' | 'workspaceId' | 'listId' | 'ref' | 'title' | 'archived'>) => ({
  id: task.id,
  workspaceId: task.workspaceId,
  ref: task.ref,
  title: task.title,
  descriptionMd: '',
  listId: task.listId,
  parentTaskId: null,
  statusId: randomUUID(),
  taskType: 'task',
  priority: null,
  startDate: null,
  dueDate: null,
  assigneeActorId: null,
  estimateMinutes: null,
  position: 'a0',
  revision: 1,
  authorActorId: randomUUID(),
  updatedByActorId: null,
  createdAt: AT,
  updatedAt: AT,
  archivedAt: task.archived === true ? AT : null,
});

const hierarchyList = (list: FakeList) => ({ id: list.id, name: 'List', openCount: 0, statuses: [], docs: [] });

type FakeFolder = { id: string; name: string; folders: FakeFolder[]; lists: ReturnType<typeof hierarchyList>[]; docs: [] };

function nestedFolders(folderLists: ReturnType<typeof hierarchyList>[], levels: number): FakeFolder {
  const inside = levels > 1 ? [nestedFolders(folderLists, levels - 1)] : [];
  return { id: randomUUID(), name: `Folder ${String(levels)}`, folders: inside, lists: levels > 1 ? [] : folderLists, docs: [] };
}

const indexes = new WeakMap<FakeWorld, { size: number; byKey: Map<string, FakeTask> }>();
function findTask(world: FakeWorld, workspaceId: string, ref: string): FakeTask | undefined {
  let index = indexes.get(world);
  if (index?.size !== world.tasks.length) {
    index = { size: world.tasks.length, byKey: new Map(world.tasks.map((task) => [`${task.workspaceId}|${task.ref}`, task])) };
    indexes.set(world, index);
  }
  return index.byKey.get(`${workspaceId}|${ref}`);
}

function respond(world: FakeWorld, method: string, url: URL, token: string): Response {
  const visible = world.users.get(token);
  if (visible === undefined) return json({ error: { code: 'unauthorized' } }, 401);
  const path = url.pathname;
  if (path === '/me') {
    return json({ user: { id: randomUUID(), email: 'person@example.test', timezone: 'America/Sao_Paulo', locale: 'en' }, workspaces: visible.map((id) => ({ id, name: 'W', role: 'owner', actor: null })) });
  }
  const match = /^\/workspaces\/([^/]+)(\/.*)$/.exec(path);
  const workspaceId = match?.[1] ?? '';
  const rest = match?.[2] ?? '';
  if (!visible.includes(workspaceId)) return json({ error: { code: 'forbidden' } }, 403);
  if (rest === '/hierarchy') {
    const lists = world.lists.get(workspaceId) ?? [];
    return json({
      spaces: [{ id: randomUUID(), name: 'Space', lists: lists.filter((list) => !list.inFolder).map(hierarchyList), docs: [], folders: [nestedFolders(lists.filter((list) => list.inFolder).map(hierarchyList), 3)] }],
    });
  }
  const listMatch = /^\/lists\/([^/]+)\/tasks$/.exec(rest);
  if (listMatch !== null) {
    const all = world.tasks.filter((task) => task.listId === listMatch[1] && task.listed);
    const start = Number(url.searchParams.get('cursor') ?? '0');
    const page = all.slice(start, start + world.pageSize);
    const next = start + world.pageSize < all.length ? String(start + world.pageSize) : null;
    return json({ items: page.map(summary), nextCursor: next, total: all.length });
  }
  if (rest === '/search/tasks') {
    const q = (url.searchParams.get('q') ?? '').toLowerCase();
    const found = world.tasks.filter((task) => task.workspaceId === workspaceId && task.listId === url.searchParams.get('list') && task.listed && task.title.toLowerCase().includes(q));
    return json({ items: found.map((task) => ({ ...summary(task), score: 1, snippet: null })), nextCursor: null });
  }
  if (method === 'POST' && rest === '/tasks') {
    return json({ id: world.requests.filter((r) => r.method === 'POST').length > 1 ? (world.created.replayId ?? world.created.id) : world.created.id, ref: world.created.ref, revision: 1 }, 201);
  }
  const taskMatch = /^\/tasks\/([^/]+)(\/activity)?$/.exec(rest);
  if (taskMatch !== null) {
    const ref = decodeURIComponent(taskMatch[1] ?? '');
    const isCreated = ref === world.created.ref;
    const known = findTask(world, workspaceId, ref);
    if (taskMatch[2] !== undefined) {
      if (known?.archived === true) return json({ error: { code: 'not_found' } }, 404);
      const operation = isCreated ? (world.created.activityOperation ?? 'create_task') : 'create_task';
      return json({ items: [{ id: randomUUID(), operation, revision: 1, createdAt: AT, actor: { id: randomUUID(), kind: 'user', name: 'Person' }, session: null, changes: [], detail: null }], nextCursor: null });
    }
    if (isCreated) return json(output({ id: world.created.id, workspaceId, listId: randomUUID(), ref, title: world.created.title ?? PROBE_TASK_TITLE }));
    return known === undefined ? json({ error: { code: 'not_found' } }, 404) : json(output(known));
  }
  return json({ error: { code: 'not_found' } }, 404);
}

function portsFor(world: FakeWorld, signal: AbortSignal = new AbortController().signal): ProbePorts {
  return {
    baseUrl: BASE,
    signal,
    newIdempotencyKey: () => 'key-of-the-restore',
    fetch: (url, init) => {
      const parsed = new URL(url);
      const headers = new Headers(init.headers);
      const method = init.method ?? 'GET';
      world.requests.push({ method, url: parsed, headers: Object.fromEntries(headers.entries()) });
      const token = (headers.get('Authorization') ?? '').replace(/^Bearer /, '');
      return Promise.resolve(world.override?.(method, parsed) ?? respond(world, method, parsed, token));
    },
  };
}

const W1 = randomUUID();
const W2 = randomUUID();
const L1 = randomUUID();
const L2 = randomUUID();
const L3 = randomUUID();

function newWorld(): FakeWorld {
  const task = (workspaceId: string, listId: string, number: number, title: string, listed = true, archived = false): FakeTask => ({ id: randomUUID(), workspaceId, listId, ref: `TASK-${String(number)}`, title, listed, archived });
  return {
    users: new Map([
      ['token-a', [W1, W2]],
      ['token-b', [W2]],
    ]),
    lists: new Map([
      [W1, [{ id: L1, inFolder: false }, { id: L2, inFolder: true }]],
      [W2, [{ id: L3, inFolder: false }]],
    ]),
    tasks: [
      task(W1, L1, 1, 'Review annual budget'),
      task(W1, L1, 2, 'Café with accents'),
      task(W1, L1, 3, 'Archived task', false, true),
      task(W1, L2, 4, 'Subtask hidden', false),
      task(W1, L2, 5, 'Plan ahead trip'),
      task(W2, L3, 1, 'Other area'),
    ],
    requests: [],
    created: { id: V7_ID, ref: 'TASK-6' },
    pageSize: 1,
  };
}

const targetsOf = (world: FakeWorld): ProbeTarget[] => world.tasks.map((task) => ({ workspaceId: task.workspaceId, ref: task.ref }));
const TOKENS = ['token-a', 'token-b'];

async function codeOf(work: Promise<unknown>): Promise<string> {
  try {
    await work;
    return 'no error';
  } catch (error) {
    return error instanceof BackupError ? error.code : 'other error';
  }
}

describe('the round on the temporary API', () => {
  it('[ops:restore-api-round] opens /me, the hierarchy, the lists paginating with the closed ones, each task, the history, the search and the creation', async () => {
    const world = newWorld();

    const result = await probeRestoredApi(portsFor(world), { tokens: TOKENS, tasks: targetsOf(world) });

    expect(result).toEqual({ users: 2, workspaces: 2, lists: 3, tasksListed: 4, tasksTotal: 6, tasksOpened: 6, activityChecked: 5, searchChecked: 1, taskCreated: 1 });
    const histories = world.requests.filter((request) => request.url.pathname.endsWith('/activity')).map((request) => request.url.pathname);
    expect(histories.some((path) => path.endsWith(`/workspaces/${W1}/tasks/TASK-3/activity`))).toBe(false);
    expect(world.requests.every((request) => request.url.origin === BASE && /^Bearer token-[ab]$/.test(request.headers['authorization'] ?? ''))).toBe(true);
    const listRequests = world.requests.filter((request) => request.url.pathname.includes('/lists/'));
    expect(listRequests.every((request) => request.url.searchParams.get('showClosed') === 'true')).toBe(true);
    expect(listRequests.some((request) => request.url.searchParams.has('cursor'))).toBe(true);
    const posts = world.requests.filter((request) => request.method === 'POST');
    expect(posts).toHaveLength(2);
    expect(posts.map((request) => request.headers['idempotency-key'])).toEqual(['key-of-the-restore', 'key-of-the-restore']);
    expect(posts[0]?.headers['content-type']).toBe('application/json');
    const search = world.requests.find((request) => request.url.pathname.endsWith('/search/tasks'));
    expect(search?.url.searchParams.get('q')).toBe('Review');
    expect(search?.url.searchParams.get('list')).toBe(L1);
  });

  it('[ops:restore-api-round] above 5000 tasks, opens a sample of 5000 and says how many it opened; the history is of a smaller sample', { timeout: 60_000 }, async () => {
    const world = newWorld();
    for (let number = 6; number <= MAX_TASKS_OPENED + 500; number += 1) world.tasks.push({ id: randomUUID(), workspaceId: W2, listId: L3, ref: `TASK-${String(number)}`, title: 'Task', listed: false });
    world.created = { id: V7_ID, ref: `TASK-${String(MAX_TASKS_OPENED + 501)}` };

    const result = await probeRestoredApi(portsFor(world), { tokens: TOKENS, tasks: targetsOf(world) });

    expect(result.tasksTotal).toBe(MAX_TASKS_OPENED + 501);
    expect(result.tasksOpened).toBe(MAX_TASKS_OPENED);
    expect(result.activityChecked).toBe(ACTIVITY_SAMPLE);
  });

  it('[ops:restore-api-round] a database with no workspace or task: nothing to open, search or create, and the round does not fail', async () => {
    const world = newWorld();
    world.users.set('token-alone', []);

    expect(await probeRestoredApi(portsFor(world), { tokens: ['token-alone'], tasks: [] })).toEqual({
      users: 1,
      workspaces: 0,
      lists: 0,
      tasksListed: 0,
      tasksTotal: 0,
      tasksOpened: 0,
      activityChecked: 0,
      searchChecked: 0,
      taskCreated: 0,
    });
  });

  it('[ops:restore-api-round] without a title with a search term (short words), the search does not run', async () => {
    const world = newWorld();
    world.tasks.splice(0, world.tasks.length, { id: randomUUID(), workspaceId: W1, listId: L1, ref: 'TASK-1', title: 'a b c', listed: true });

    const result = await probeRestoredApi(portsFor(world), { tokens: TOKENS, tasks: targetsOf(world) });

    expect(result.searchChecked).toBe(0);
    expect(world.requests.some((request) => request.url.pathname.endsWith('/search/tasks'))).toBe(false);
  });
});

describe('divergences of the round', () => {
  it('[ops:restore-api-round] a task that does not open (404, 500) gives task_read_failed', async () => {
    for (const status of [404, 500]) {
      const world = newWorld();
      world.override = (method, url) => (url.pathname.endsWith('/tasks/TASK-2') ? json({ error: {} }, status) : undefined);

      expect(await codeOf(probeRestoredApi(portsFor(world), { tokens: TOKENS, tasks: targetsOf(world) }))).toBe('task_read_failed');
    }
  });

  it('[ops:restore-api-round] a response outside the contract or that is not JSON gives task_read_failed', async () => {
    const outOfContract = newWorld();
    outOfContract.override = (method, url) => (url.pathname === '/me' ? json({ user: null, workspaces: [] }) : undefined);
    const notJson = newWorld();
    notJson.override = (method, url) => (url.pathname.endsWith('/hierarchy') ? new Response('<html>', { status: 200 }) : undefined);

    expect(await codeOf(probeRestoredApi(portsFor(outOfContract), { tokens: TOKENS, tasks: [] }))).toBe('task_read_failed');
    expect(await codeOf(probeRestoredApi(portsFor(notJson), { tokens: TOKENS, tasks: [] }))).toBe('task_read_failed');
  });

  it('[ops:restore-api-round] an API that does not respond gives task_read_failed; the cancellation (SIGTERM) propagates as is', async () => {
    const world = newWorld();
    const ports = { ...portsFor(world), fetch: () => Promise.reject(new TypeError('fetch failed')) };
    const controller = new AbortController();
    controller.abort(new Error('canceled'));

    expect(await codeOf(probeRestoredApi(ports, { tokens: TOKENS, tasks: [] }))).toBe('task_read_failed');
    await expect(probeRestoredApi({ ...ports, signal: controller.signal }, { tokens: TOKENS, tasks: [] })).rejects.toThrow('canceled');
  });

  it('[ops:restore-api-round] the open task that is not the requested one gives task_read_failed', async () => {
    const world = newWorld();
    const other = world.tasks[1];
    world.override = (method, url) => (other !== undefined && url.pathname.endsWith('/tasks/TASK-1') ? json(output(other)) : undefined);

    expect(await codeOf(probeRestoredApi(portsFor(world), { tokens: TOKENS, tasks: targetsOf(world) }))).toBe('task_read_failed');
  });

  it('[ops:restore-api-round] a task in a workspace that no member can see is not proven: task_read_failed', async () => {
    const world = newWorld();

    expect(await codeOf(probeRestoredApi(portsFor(world), { tokens: TOKENS, tasks: [...targetsOf(world), { workspaceId: randomUUID(), ref: 'TASK-1' }] }))).toBe('task_read_failed');
  });

  it('[ops:restore-api-round] the list with fewer or more tasks than the total (the cursor does not move) gives task_read_failed', async () => {
    const fewer = newWorld();
    fewer.override = (method, url) => (url.pathname.endsWith(`/lists/${L1}/tasks`) ? json({ items: [], nextCursor: null, total: 3 }) : undefined);
    const stuck = newWorld();
    stuck.override = (method, url) => (url.pathname.endsWith(`/lists/${L1}/tasks`) && stuck.tasks[0] !== undefined ? json({ items: [summary(stuck.tasks[0])], nextCursor: 'always', total: 2 }) : undefined);

    expect(await codeOf(probeRestoredApi(portsFor(fewer), { tokens: TOKENS, tasks: targetsOf(fewer) }))).toBe('task_read_failed');
    expect(await codeOf(probeRestoredApi(portsFor(stuck), { tokens: TOKENS, tasks: targetsOf(stuck) }))).toBe('task_read_failed');
  });

  it('[ops:restore-api-round] a search that does not find the known task in any of the three attempts gives search_miss', async () => {
    const world = newWorld();
    world.override = (method, url) => (url.pathname.endsWith('/search/tasks') ? json({ items: [], nextCursor: null }) : undefined);

    expect(await codeOf(probeRestoredApi(portsFor(world), { tokens: TOKENS, tasks: targetsOf(world) }))).toBe('search_miss');
    expect(world.requests.filter((request) => request.url.pathname.endsWith('/search/tasks'))).toHaveLength(3);
  });

  it('[ops:restore-api-round] a search that only finds the task on the second attempt or on a following page is enough', async () => {
    const secondTry = newWorld();
    let searches = 0;
    secondTry.override = (method, url) => {
      if (!url.pathname.endsWith('/search/tasks')) return undefined;
      searches += 1;
      return searches === 1 ? json({ items: [], nextCursor: null }) : undefined;
    };
    const nextPage = newWorld();
    nextPage.override = (method, url) => (url.pathname.endsWith('/search/tasks') && !url.searchParams.has('cursor') ? json({ items: [], nextCursor: 'page-2' }) : undefined);

    expect((await probeRestoredApi(portsFor(secondTry), { tokens: TOKENS, tasks: targetsOf(secondTry) })).searchChecked).toBe(1);
    expect((await probeRestoredApi(portsFor(nextPage), { tokens: TOKENS, tasks: targetsOf(nextPage) })).searchChecked).toBe(1);
  });

  it('[ops:restore-api-round] a search that pages endlessly stops at the page limit and gives search_miss', async () => {
    const world = newWorld();
    world.override = (method, url) => (url.pathname.endsWith('/search/tasks') ? json({ items: [], nextCursor: 'again-new' }) : undefined);

    expect(await codeOf(probeRestoredApi(portsFor(world), { tokens: TOKENS, tasks: targetsOf(world) }))).toBe('search_miss');
    expect(world.requests.filter((request) => request.url.pathname.endsWith('/search/tasks'))).toHaveLength(3 * SEARCH_MAX_PAGES);
  });

  it('[ops:restore-api-round] a created task that does not check out (id outside uuidv7, repetition with another id, ref that does not advance, title, no history) gives task_read_failed', async () => {
    const broken: FakeWorld['created'][] = [
      { id: randomUUID(), ref: 'TASK-6' },
      { id: V7_ID, ref: 'TASK-6', replayId: randomUUID() },
      { id: V7_ID, ref: 'TASK-5' },
      { id: V7_ID, ref: 'TASK-6', title: 'Another title' },
      { id: V7_ID, ref: 'TASK-6', activityOperation: 'update_task' },
    ];
    for (const created of broken) {
      const world = newWorld();
      world.created = created;

      expect(await codeOf(probeRestoredApi(portsFor(world), { tokens: TOKENS, tasks: targetsOf(world) })), JSON.stringify(created)).toBe('task_read_failed');
    }
  });

  it('[ops:restore-api-round] the new ref only needs to pass the ones of the workspace where it was created', async () => {
    const world = newWorld();
    world.tasks.push({ id: randomUUID(), workspaceId: W2, listId: L3, ref: 'TASK-90', title: 'Way ahead', listed: true });

    expect((await probeRestoredApi(portsFor(world), { tokens: TOKENS, tasks: targetsOf(world) })).taskCreated).toBe(1);
  });
});

describe('the search term', () => {
  it('[ops:english-output] the probe task has an English title, and the search term is the longest word of it', () => {
    expect(PROBE_TASK_TITLE).toBe('Restore drill probe task');
    expect(searchTermOf(PROBE_TASK_TITLE)).toBe('Restore');
  });

  it('[ops:restore-api-round] the longest word of the title, with accents, and the first one on a tie', () => {
    expect(searchTermOf('Review annual résumés')).toBe('résumés');
    expect(searchTermOf('An éclair protégé')).toBe('protégé');
    expect(searchTermOf('home ball')).toBe('home');
    expect(searchTermOf('ABC-123: fazer')).toBe('fazer');
  });

  it('[ops:restore-api-round] without a word of 3 letters or more, there is no term', () => {
    expect(searchTermOf('a b c')).toBeNull();
    expect(searchTermOf('')).toBeNull();
    expect(searchTermOf('—')).toBeNull();
  });
});
