import { it, expect, describe, vi } from 'vitest';
import { TaskOutput, TaskId, StatusId, ListTasksOutput, TaskSummary as ApiTaskSummary, ReorderTaskResponse, HierarchyOutput } from '@physalis/contracts';
import { QueryClient } from '@tanstack/react-query';

import { createApiClient, type ApiClient } from '../core/client';
import { placementOf } from '../mappers/reorder';
import { queryKeys } from '../query-keys/index';
import {
  movePages,
  findTask,
  restorePages,
  confirmPages,
  statusesOfList,
  createMoveQueue,
  moveTask,
  type ListPages,
  type PageMove,
  type Origin,
  type MoveEnv,
} from './reorder';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const SPACE = '00000000-0000-4000-8000-0000000000a1';
const FOLDER = '00000000-0000-4000-8000-0000000000b1';
const LIST = '00000000-0000-4000-8000-0000000000c1';
const OTHER_LIST = '00000000-0000-4000-8000-0000000000c2';
const TODO = StatusId.parse('00000000-0000-4000-8000-0000000000d1');
const DOING = StatusId.parse('00000000-0000-4000-8000-0000000000d2');
const DONE = StatusId.parse('00000000-0000-4000-8000-0000000000d3');
const ME = '00000000-0000-4000-8000-0000000000f1';
const ANA = '00000000-0000-4000-8000-0000000000f3';
const A = TaskId.parse('00000000-0000-4000-8000-000000000301');
const B = TaskId.parse('00000000-0000-4000-8000-000000000302');
const C = TaskId.parse('00000000-0000-4000-8000-000000000303');
const D = TaskId.parse('00000000-0000-4000-8000-000000000304');
const E = TaskId.parse('00000000-0000-4000-8000-000000000305');
const GONE_TASK = TaskId.parse('00000000-0000-4000-8000-0000000003ff');
const GONE_STATUS = StatusId.parse('00000000-0000-4000-8000-0000000003fe');
const GONE_LIST = '00000000-0000-4000-8000-0000000003fd';

const HIERARCHY = HierarchyOutput.parse({
  spaces: [
    {
      id: SPACE,
      name: 'Personal',
      folders: [
        {
          id: FOLDER,
          name: 'Renovations',
          folders: [],
          lists: [
            {
              id: OTHER_LIST,
              name: 'Quintal',
              openCount: 0,
              statuses: [{ id: '00000000-0000-4000-8000-0000000000e1', name: 'To do', color: 'gray', group: 'not_started', isDefault: true }],
              docs: [],
            },
          ],
          docs: [],
        },
      ],
      lists: [
        {
          id: LIST,
          name: 'Home',
          openCount: 4,
          statuses: [
            { id: TODO, name: 'To do', color: 'gray', group: 'not_started', isDefault: true },
            { id: DOING, name: 'Doing', color: 'blue', group: 'active', isDefault: true },
            { id: DONE, name: 'Done', color: 'green', group: 'closed', isDefault: true },
          ],
          docs: [],
        },
      ],
      docs: [],
    },
  ],
});

const STATUS_IDS = [TODO, DOING, DONE];

function summary(id: string, statusId: string, revision = 3) {
  const group = statusId === TODO ? 'not_started' : statusId === DOING ? 'active' : 'closed';
  return ApiTaskSummary.parse({
    id,
    ref: `TASK-${String(Number(id.slice(-3)) - 300)}`,
    title: `Task ${id.slice(-3)}`,
    listId: LIST,
    parentTaskId: null,
    statusId,
    statusGroup: group,
    priority: null,
    taskType: 'task',
    startDate: null,
    dueDate: null,
    assigneeActorId: null,
    estimateMinutes: null,
    position: 'a0',
    revision,
    updatedByActorId: ME,
    updatedAt: '2026-11-08T13:00:00.000Z',
    subtasks: { total: 0, closed: 0 },
    tags: [],
    checklist: { total: 0, closed: 0 },
    fields: {},
    blockedBy: 0,
    blocking: 0,
  });
}

function page(items: ReturnType<typeof summary>[], nextCursor: string | null, total = 5) {
  return ListTasksOutput.parse({ items, nextCursor, total });
}

function pages(): ListPages {
  return {
    pages: [page([summary(A, TODO), summary(B, TODO), summary(C, DOING)], 'cursor-1'), page([summary(D, DOING), summary(E, DONE)], null)],
    pageParams: [null, 'cursor-1'],
  };
}

function layout(data: ListPages | undefined): string[][] {
  return (data?.pages ?? []).map((one) => one.items.map((item) => item.id.slice(-3)));
}

const NAMES: Record<string, string> = { A: '301', B: '302', C: '303', D: '304', E: '305' };
const at = (...names: string[]) => names.map((name) => NAMES[name] ?? name);

function pageMove(overrides: Partial<PageMove> & Pick<PageMove, 'taskId' | 'placement'>): PageMove {
  return { target: { id: TODO, group: 'not_started' }, statusIds: STATUS_IDS, ...overrides };
}

const DOING_TARGET: PageMove['target'] = { id: DOING, group: 'active' };
const DONE_TARGET: PageMove['target'] = { id: DONE, group: 'closed' };

function confirmation(id: string, statusId: string, revision: number) {
  return ReorderTaskResponse.parse({ id, ref: 'TASK-1', statusId, revision, spawnedRef: null });
}

describe('the optimistic reorder rule on the pages', () => {
  it('[web:optimistic-reordering] applies: the card leaves its place and goes in right after the neighbor above, in the same column', () => {
    const moved = movePages(pages(), pageMove({ taskId: A, placement: placementOf(B, null) }));

    expect(layout(moved?.data)).toEqual([at('B', 'A', 'C'), at('D', 'E')]);
    expect(moved?.origin).toEqual({ statusId: TODO, statusGroup: 'not_started', previousId: null, nextId: B, page: 0 });
  });

  it('[web:optimistic-reordering] applies between columns: the card takes the target’s status and group and goes in before the neighbor below', () => {
    const moved = movePages(pages(), pageMove({ taskId: E, target: DOING_TARGET, placement: placementOf(null, C) }));

    expect(layout(moved?.data)).toEqual([at('A', 'B', 'E', 'C'), at('D')]);
    const card = findTask([[null, moved?.data]], E);
    expect(card?.statusId).toBe(DOING);
    expect(card?.statusGroup).toBe('active');
    expect(moved?.origin).toEqual({ statusId: DONE, statusGroup: 'closed', previousId: D, nextId: null, page: 1 });
  });

  it('[web:optimistic-reordering] with no neighbors, the card goes to the end of the column, on the page where the column ends', () => {
    const moved = movePages(pages(), pageMove({ taskId: A, target: DOING_TARGET, placement: placementOf(null, null) }));

    expect(layout(moved?.data)).toEqual([at('B', 'C'), at('D', 'A', 'E')]);
  });

  it('[web:optimistic-reordering] in an empty column, the card goes in before the first task of a status that comes later, or at the end if there is none', () => {
    const data: ListPages = { pages: [page([summary(A, TODO), summary(E, DONE)], null, 2)], pageParams: [null] };

    expect(layout(movePages(data, pageMove({ taskId: A, target: DOING_TARGET, placement: { kind: 'end' } }))?.data)).toEqual([at('A', 'E')]);
    expect(layout(movePages(data, pageMove({ taskId: E, target: DOING_TARGET, placement: { kind: 'end' } }))?.data)).toEqual([at('A', 'E')]);
    expect(layout(movePages(data, pageMove({ taskId: A, target: DONE_TARGET, placement: { kind: 'end' } }))?.data)).toEqual([at('E', 'A')]);
    const unknown = movePages(data, pageMove({ taskId: A, target: { id: GONE_STATUS, group: 'active' }, placement: { kind: 'end' } }));
    expect(layout(unknown?.data)).toEqual([at('E', 'A')]);
  });

  it('[web:optimistic-reordering] a neighbor that is not in the loaded pages falls to the end of the column, and the list’s only task stays on the same page', () => {
    const missing = movePages(pages(), pageMove({ taskId: A, target: DOING_TARGET, placement: { kind: 'after', id: GONE_TASK } }));
    expect(layout(missing?.data)).toEqual([at('B', 'C'), at('D', 'A', 'E')]);

    const alone: ListPages = { pages: [page([], 'x', 1), page([summary(A, TODO)], null, 1)], pageParams: [null, 'x'] };
    expect(layout(movePages(alone, pageMove({ taskId: A, placement: { kind: 'end' } }))?.data)).toEqual([[], at('A')]);
  });

  it('[web:optimistic-reordering] a task that is not in the pages changes nothing; the pages’ total and cursor stay, and the earlier pages are not changed', () => {
    const data = pages();
    expect(movePages(data, pageMove({ taskId: GONE_TASK, placement: { kind: 'end' } }))).toBeNull();

    const moved = movePages(data, pageMove({ taskId: A, target: DOING_TARGET, placement: { kind: 'end' } }));
    expect(moved?.data.pages.map((one) => [one.nextCursor, one.total])).toEqual([['cursor-1', 5], [null, 5]]);
    expect(layout(data)).toEqual([at('A', 'B', 'C'), at('D', 'E')]);
  });

  it('[web:optimistic-reordering] undo: the card goes back to its earlier status and place, in any move', () => {
    const moves: PageMove[] = [
      pageMove({ taskId: A, placement: placementOf(B, null) }),
      pageMove({ taskId: B, placement: placementOf(null, A) }),
      pageMove({ taskId: A, target: DOING_TARGET, placement: { kind: 'end' } }),
      pageMove({ taskId: C, target: DONE_TARGET, placement: placementOf(null, E) }),
      pageMove({ taskId: E, target: DOING_TARGET, placement: placementOf(C, null) }),
      pageMove({ taskId: D, target: DOING_TARGET, placement: placementOf(null, C) }),
    ];
    for (const move of moves) {
      const moved = movePages(pages(), move);
      expect(moved).not.toBeNull();
      if (moved === null) continue;
      expect(restorePages(moved.data, move.taskId, moved.origin)).toEqual(pages());
    }
  });

  it('[web:optimistic-reordering] undo without the earlier neighbors: only the one below is still there, or none (the end of the page where it was, or of the last one)', () => {
    const origin: Origin = { statusId: TODO, statusGroup: 'not_started', previousId: GONE_TASK, nextId: B, page: 0 };
    const moved = movePages(pages(), pageMove({ taskId: A, target: DOING_TARGET, placement: { kind: 'end' } }));
    expect(layout(restorePages(moved?.data ?? pages(), A, origin))).toEqual([at('A', 'B', 'C'), at('D', 'E')]);

    const lost: Origin = { ...origin, previousId: null, nextId: GONE_TASK };
    expect(layout(restorePages(moved?.data ?? pages(), A, lost))).toEqual([at('B', 'C', 'A'), at('D', 'E')]);
    expect(layout(restorePages(moved?.data ?? pages(), A, { ...lost, page: 9 }))).toEqual([at('B', 'C'), at('D', 'E', 'A')]);
  });

  it('[web:optimistic-reordering] undo with the revision the card has today (that of an earlier move already confirmed), and a task that disappeared changes nothing', () => {
    const moved = movePages(pages(), pageMove({ taskId: A, target: DOING_TARGET, placement: { kind: 'end' } }));
    if (moved === null) throw new Error('the move was not applied');
    const confirmedMeanwhile = confirmPages(moved.data, confirmation(A, DOING, 9));

    const restored = restorePages(confirmedMeanwhile, A, moved.origin);

    expect(findTask([[null, restored]], A)).toMatchObject({ statusId: TODO, statusGroup: 'not_started', revision: 9 });
    const data = pages();
    expect(restorePages(data, GONE_TASK, moved.origin)).toBe(data);
  });

  it('[web:optimistic-reordering] confirm: only the moved card gets the returned revision, and never a smaller one than it already has', () => {
    const confirmed = confirmPages(pages(), confirmation(A, TODO, 4));

    expect(confirmed.pages.flatMap((one) => one.items).map((item) => [item.id.slice(-3), item.revision])).toEqual([
      ['301', 4],
      ['302', 3],
      ['303', 3],
      ['304', 3],
      ['305', 3],
    ]);
    const older = confirmPages(confirmed, confirmation(A, TODO, 2));
    expect(findTask([[null, older]], A)?.revision).toBe(4);
  });

  it('[web:optimistic-reordering] the task is found in any of the cached queries, and a query without data is skipped', () => {
    expect(findTask([[null, undefined], [null, pages()]], D)?.id).toBe(D);
    expect(findTask([[null, undefined]], D)).toBeNull();
    expect(findTask([], D)).toBeNull();
  });

  it('the list’s statuses come from the hierarchy, in the API order, for a loose list in the space or inside a folder; a list that does not exist gives none', () => {
    expect(statusesOfList(HIERARCHY, LIST).map((status) => status.id)).toEqual(STATUS_IDS);
    expect(statusesOfList(HIERARCHY, OTHER_LIST)).toHaveLength(1);
    expect(statusesOfList(HIERARCHY, GONE_LIST)).toEqual([]);
    expect(statusesOfList(undefined, LIST)).toEqual([]);
  });
});

describe('the move queue per task', () => {
  const gate = () => Promise.withResolvers<{ revision: number | null }>();

  it('[web:optimistic-reordering] two consecutive moves of the same task go out one after the other, and the second waits for the revision the first one returned', async () => {
    const queue = createMoveQueue();
    const first = gate();
    const second = gate();
    const sent: number[] = [];

    const one = queue.run(A, 3, (expected) => {
      sent.push(expected);
      return first.promise;
    });
    const two = queue.run(A, 3, (expected) => {
      sent.push(expected);
      return second.promise;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(sent).toEqual([3]);
    expect(queue.pending()).toBe(2);

    first.resolve({ revision: 4 });
    await one;
    await vi.waitFor(() => {
      expect(sent).toEqual([3, 4]);
    });
    second.resolve({ revision: 5 });
    await two;
    expect(queue.pending()).toBe(0);
  });

  it('[web:optimistic-reordering] the second move never waits for less than the revision of its own drag, and a first one that failed does not block the queue', async () => {
    const queue = createMoveQueue();
    const sent: number[] = [];

    const one = queue.run(A, 3, () => Promise.reject(new Error('network')));
    const two = queue.run(A, 6, (expected) => {
      sent.push(expected);
      return Promise.resolve({ revision: null });
    });

    await expect(one).rejects.toThrow('network');
    await two;
    expect(sent).toEqual([6]);
    expect(queue.pending()).toBe(0);
  });

  it('different tasks do not wait for each other, and the queue forgets the task when it ends', async () => {
    const queue = createMoveQueue();
    const first = gate();
    const sent: string[] = [];

    const one = queue.run(A, 3, () => {
      sent.push('A');
      return first.promise;
    });
    const two = queue.run(B, 3, () => {
      sent.push('B');
      return Promise.resolve({ revision: 4 });
    });
    await two;
    expect(sent).toEqual(['A', 'B']);
    expect(queue.pending()).toBe(1);

    first.resolve({ revision: 8 });
    await one;
    const seen: number[] = [];
    await queue.run(A, 3, (expected) => {
      seen.push(expected);
      return Promise.resolve({ revision: null });
    });
    expect(seen).toEqual([3]);
  });
});

interface Call {
  method: string;
  url: string;
  body: unknown;
  key: string | null;
}

function harness(handler: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  let keys = 0;
  const api = createApiClient({
    createKey: () => `key-${String((keys += 1))}`,
    wait: () => Promise.resolve(),
    fetch: (input, init) => {
      const call: Call = {
        method: init?.method ?? 'GET',
        url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
        key: new Headers(init?.headers).get('Idempotency-Key'),
      };
      calls.push(call);
      return Promise.resolve(handler(call));
    },
  });
  return { api, calls };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

function apiError(status: number, code: string, details: Record<string, unknown> = {}) {
  return json(status, { error: { code, message: 'Error.', traceId: TRACE, details } });
}

const reorderUrl = (taskId: string) => `/api/workspaces/${WS}/tasks/${taskId}/reorder`;

function moved(id: string, statusId: string, revision: number) {
  return json(200, { id, ref: 'TASK-1', statusId, revision, spawnedRef: null });
}

function setup(options: { cache?: boolean; hierarchy?: boolean } = {}) {
  const queryClient = new QueryClient();
  const params = { sort: 'manual', limit: 100 };
  if (options.cache !== false) queryClient.setQueryData(queryKeys.listTasks(WS, LIST, params), pages());
  if (options.hierarchy !== false) queryClient.setQueryData(queryKeys.hierarchy(WS), HIERARCHY);
  const invalidate = vi.fn();
  const queue = createMoveQueue();
  const make = (api: ApiClient): MoveEnv => ({ client: api, queryClient, queue, workspaceId: WS, selfActorId: ME, invalidate });
  const cached = (key = queryKeys.listTasks(WS, LIST, params)) => queryClient.getQueryData<ListPages>(key);
  return { queryClient, params, invalidate, make, cached };
}

describe('[web-api:occurrence-on-close] the reorder that closes a recurring task', () => {
  it('[web-api:occurrence-on-close] the response’s spawnedRef reaches the move’s result, and the screen rereads the same as a creation', async () => {
    const { make, invalidate } = setup();
    const { api } = harness(() => json(200, { id: A, ref: 'TASK-1', statusId: DONE, revision: 4, spawnedRef: 'TASK-9' }));

    expect(await moveTask(make(api), { taskId: A, toStatusId: DONE, beforeId: null, afterId: null }, 3)).toEqual({ kind: 'moved', revision: 4, spawnedRef: 'TASK-9' });
    expect(invalidate).toHaveBeenCalledTimes(1);
  });
});

describe('moving a task with optimistic update', () => {
  it('[web:optimistic-reordering] the card goes to the new place at once, the response confirms with the new revision and the screen rereads once', async () => {
    const { make, cached, invalidate } = setup();
    const answer = Promise.withResolvers<Response>();
    const { api, calls } = harness(() => answer.promise);

    const result = moveTask(make(api), { taskId: A, toStatusId: DOING, beforeId: C, afterId: D }, 3);

    expect(layout(cached())).toEqual([at('B', 'C', 'A'), at('D', 'E')]);
    expect(findTask([[null, cached()]], A)).toMatchObject({ statusId: DOING, statusGroup: 'active', revision: 3 });
    expect(invalidate).not.toHaveBeenCalled();

    await vi.waitFor(() => {
      expect(calls).toHaveLength(1);
    });
    answer.resolve(moved(A, DOING, 4));

    expect(await result).toEqual({ kind: 'moved', revision: 4, spawnedRef: null });
    expect(findTask([[null, cached()]], A)).toMatchObject({ statusId: DOING, revision: 4 });
    expect(layout(cached())).toEqual([at('B', 'C', 'A'), at('D', 'E')]);
    expect(calls[0]).toMatchObject({ method: 'POST', url: reorderUrl(A), body: { expectedRevision: 3, statusId: DOING, beforeTaskId: C, afterTaskId: D } });
    expect(invalidate).toHaveBeenCalledTimes(1);
  });

  it('[web:optimistic-reordering] the List reorder also moves the card at once, without sending a status, and the List and the Board in the cache change together', async () => {
    const { make, cached, invalidate, queryClient } = setup();
    const boardKey = queryKeys.listTasks(WS, LIST, { sort: 'manual', limit: 50 });
    queryClient.setQueryData(boardKey, pages());
    const answer = Promise.withResolvers<Response>();
    const { api, calls } = harness(() => answer.promise);

    const result = moveTask(make(api), { taskId: A, beforeId: B, afterId: null }, 3);

    expect(layout(cached())).toEqual([at('B', 'A', 'C'), at('D', 'E')]);
    expect(layout(cached(boardKey))).toEqual([at('B', 'A', 'C'), at('D', 'E')]);
    await vi.waitFor(() => {
      expect(calls).toHaveLength(1);
    });
    answer.resolve(moved(A, TODO, 4));
    await result;

    expect(calls[0]?.body).toEqual({ expectedRevision: 3, beforeTaskId: B, afterTaskId: null });
    expect(findTask([[null, cached(boardKey)]], A)?.revision).toBe(4);
    expect(invalidate).toHaveBeenCalledTimes(1);
  });

  it('[web:optimistic-reordering] the order 409 undoes the move, returns the card to its earlier place and asks for a re-read', async () => {
    const { make, cached, invalidate } = setup();
    const { api } = harness(() => apiError(409, 'conflict', { reason: 'order' }));

    const result = await moveTask(make(api), { taskId: A, toStatusId: DOING, beforeId: C, afterId: D }, 3);

    expect(result).toEqual({ kind: 'order' });
    expect(cached()).toEqual(pages());
    expect(invalidate).toHaveBeenCalledTimes(1);
  });

  it('[web:revision-conflict] [i18n:lists-en] the revision 409 undoes the move and brings who changed the task and what you tried to change, with the current revision', async () => {
    const { make, cached, invalidate } = setup();
    const { api, calls } = harness((call) => {
      if (call.method === 'POST') return apiError(409, 'conflict', { reason: 'revision' });
      if (call.url.endsWith('/activity?limit=100')) {
        return json(200, {
          items: [
            {
              id: '00000000-0000-4000-8000-000000000401',
              operation: 'update_task',
              revision: 5,
              createdAt: '2026-11-09T09:00:00.000Z',
              actor: { id: ANA, kind: 'user', name: 'Ana' },
              session: null,
              changes: [{ field: 'priority', from: 'high', to: 'urgent' }],
              detail: null,
            },
          ],
          nextCursor: null,
        });
      }
      return json(
        200,
        TaskOutput.parse({
          id: A,
          workspaceId: WS,
          ref: 'TASK-1',
          title: 'Task',
          descriptionMd: '',
          listId: LIST,
          parentTaskId: null,
          statusId: TODO,
          taskType: 'task',
          priority: 'urgent',
          startDate: null,
          dueDate: null,
          assigneeActorId: null,
          estimateMinutes: null,
          position: 'a0',
          revision: 5,
          authorActorId: ANA,
          updatedByActorId: ANA,
          createdAt: '2026-11-01T10:00:00.000Z',
          updatedAt: '2026-11-09T09:00:00.000Z',
          archivedAt: null,
        }),
      );
    });

    const toColumn = await moveTask(make(api), { taskId: A, toStatusId: DOING, beforeId: C, afterId: D }, 3);
    const withinColumn = await moveTask(make(api), { taskId: A, beforeId: B, afterId: null }, 3);

    const conflict = {
      actor: { id: ANA, name: 'Ana', kind: 'human' },
      at: '2026-11-09T09:00:00.000Z',
      theirChanges: ['priority'],
    };
    expect(toColumn).toEqual({ kind: 'conflict', revision: 5, conflict: { ...conflict, yourChanges: ['the status'] } });
    expect(withinColumn).toEqual({ kind: 'conflict', revision: 5, conflict: { ...conflict, yourChanges: ['the position'] } });
    expect(cached()).toEqual(pages());
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(2);
    expect(invalidate).toHaveBeenCalledTimes(2);
  });

  it('the revision 409 with the task deleted or archived in the meantime becomes its end, and the card goes back to its place', async () => {
    const gone = setup();
    const goneApi = harness((call) => (call.method === 'POST' ? apiError(409, 'conflict', { reason: 'revision' }) : apiError(404, 'not_found', { resource: 'task' }))).api;
    expect(await moveTask(gone.make(goneApi), { taskId: A, beforeId: B, afterId: null }, 3)).toEqual({ kind: 'not-found' });
    expect(gone.cached()).toEqual(pages());
  });

  it('a task that disappeared or was archived (404, 422) undoes the move and becomes its end', async () => {
    for (const [reply, kind] of [
      [apiError(404, 'not_found', { resource: 'task' }), 'not-found'],
      [apiError(422, 'validation', { issues: [{ path: ['taskId'], code: 'task_archived' }] }), 'archived'],
    ] as const) {
      const { make, cached, invalidate } = setup();
      const result = await moveTask(make(harness(() => reply.clone()).api), { taskId: A, toStatusId: DONE, beforeId: null, afterId: E }, 3);

      expect(result).toEqual({ kind });
      expect(cached()).toEqual(pages());
      expect(invalidate).toHaveBeenCalledTimes(1);
    }
  });

  it('a failure that is not a refusal (the API down) undoes the move, asks for a re-read and raises the error with the traceId', async () => {
    const { make, cached, invalidate } = setup();
    const { api } = harness(() => apiError(500, 'internal'));

    const failure = moveTask(make(api), { taskId: A, toStatusId: DOING, beforeId: null, afterId: null }, 3);

    await expect(failure).rejects.toMatchObject({ kind: 'unavailable', traceId: TRACE });
    expect(cached()).toEqual(pages());
    expect(invalidate).toHaveBeenCalledTimes(1);
  });

  it('[web:optimistic-reordering] two consecutive moves of the same card: the second goes out after the first with the returned revision, and the screen only rereads at the end', async () => {
    const { make, cached, invalidate } = setup();
    const first = Promise.withResolvers<Response>();
    const second = Promise.withResolvers<Response>();
    const answers = [first.promise, second.promise];
    const { api, calls } = harness(() => answers.shift() ?? Promise.reject(new Error('request beyond what was expected')));
    const env = make(api);

    const one = moveTask(env, { taskId: A, toStatusId: DOING, beforeId: C, afterId: D }, 3);
    const two = moveTask(env, { taskId: A, toStatusId: DONE, beforeId: null, afterId: E }, 3);

    expect(layout(cached())).toEqual([at('B', 'C'), at('D', 'A', 'E')]);
    await vi.waitFor(() => {
      expect(calls).toHaveLength(1);
    });
    first.resolve(moved(A, DOING, 4));
    expect(await one).toEqual({ kind: 'moved', revision: 4, spawnedRef: null });
    expect(invalidate).not.toHaveBeenCalled();
    await vi.waitFor(() => {
      expect(calls).toHaveLength(2);
    });
    second.resolve(moved(A, DONE, 5));

    expect(await two).toEqual({ kind: 'moved', revision: 5, spawnedRef: null });
    expect(calls.map((call) => call.body)).toEqual([
      { expectedRevision: 3, statusId: DOING, beforeTaskId: C, afterTaskId: D },
      { expectedRevision: 4, statusId: DONE, beforeTaskId: null, afterTaskId: E },
    ]);
    expect(findTask([[null, cached()]], A)).toMatchObject({ statusId: DONE, revision: 5 });
    expect(invalidate).toHaveBeenCalledTimes(1);
  });

  it('[web:optimistic-reordering] the refused second move goes back to the first one’s place (which counted), not to the place from before both', async () => {
    const { make, cached, invalidate } = setup();
    const replies = [moved(A, DOING, 4), apiError(409, 'conflict', { reason: 'order' })];
    const { api } = harness(() => replies.shift() ?? apiError(500, 'internal'));
    const env = make(api);

    const one = moveTask(env, { taskId: A, toStatusId: DOING, beforeId: C, afterId: D }, 3);
    const two = moveTask(env, { taskId: A, toStatusId: DONE, beforeId: null, afterId: E }, 3);

    expect(await one).toEqual({ kind: 'moved', revision: 4, spawnedRef: null });
    expect(await two).toEqual({ kind: 'order' });
    expect(findTask([[null, cached()]], A)).toMatchObject({ statusId: DOING, revision: 4 });
    expect(layout(cached())).toEqual([at('B', 'C', 'A'), at('D', 'E')]);
    expect(invalidate).toHaveBeenCalledTimes(1);
  });

  it('without the card in the cached pages, the request goes out the same way (with the status) and nothing in the cache is touched', async () => {
    const { make, cached, invalidate } = setup({ cache: false });
    const { api, calls } = harness(() => moved(A, DOING, 4));

    const result = await moveTask(make(api), { taskId: A, toStatusId: DOING, beforeId: null, afterId: null }, 3);

    expect(result).toEqual({ kind: 'moved', revision: 4, spawnedRef: null });
    expect(cached()).toBeUndefined();
    expect(calls[0]?.body).toEqual({ expectedRevision: 3, statusId: DOING, beforeTaskId: null, afterTaskId: null });
    expect(invalidate).toHaveBeenCalledTimes(1);
  });

  it('without the hierarchy cached, or with a status the list does not have, the card does not move before the response, but the request goes out and the revision is confirmed', async () => {
    for (const toStatusId of [DOING, GONE_STATUS]) {
      const { make, cached } = setup({ hierarchy: toStatusId === DOING ? false : true });
      const { api, calls } = harness(() => moved(A, toStatusId, 4));

      const pending = moveTask(make(api), { taskId: A, toStatusId, beforeId: null, afterId: null }, 3);
      expect(cached()).toEqual(pages());
      await pending;

      expect(calls).toHaveLength(1);
      expect(findTask([[null, cached()]], A)).toMatchObject({ statusId: TODO, revision: 3 });
    }
  });

  it('the query that lost its data between the drag and the response does not break the confirmation or the undo', async () => {
    const { make, queryClient, params } = setup();
    const gone = harness(() => {
      queryClient.removeQueries({ queryKey: queryKeys.listTasks(WS, LIST, params) });
      return apiError(409, 'conflict', { reason: 'order' });
    });
    const ok = setup();
    const okApi = harness(() => {
      ok.queryClient.removeQueries({ queryKey: queryKeys.listTasks(WS, LIST, ok.params) });
      return moved(A, DOING, 4);
    });

    expect(await moveTask(make(gone.api), { taskId: A, toStatusId: DOING, beforeId: null, afterId: null }, 3)).toEqual({ kind: 'order' });
    expect(await moveTask(ok.make(okApi.api), { taskId: A, toStatusId: DOING, beforeId: null, afterId: null }, 3)).toEqual({ kind: 'moved', revision: 4, spawnedRef: null });
    expect(queryClient.getQueryData(queryKeys.listTasks(WS, LIST, params))).toBeUndefined();
  });

  it('the other views of the same list in the cache stay as they are when they do not have the card (a filter that hides it) or do not have data yet', async () => {
    const { make, cached, queryClient, invalidate } = setup();
    const filteredKey = queryKeys.listTasks(WS, LIST, { sort: 'manual', priority: ['urgent'], limit: 50 });
    const filtered: ListPages = { pages: [page([summary(E, DONE)], null, 1)], pageParams: [null] };
    queryClient.setQueryData(filteredKey, filtered);
    const loadingKey = queryKeys.listTasks(WS, LIST, { sort: 'due', limit: 50 });
    queryClient.getQueryCache().build(queryClient, { queryKey: loadingKey });
    const { api } = harness(() => moved(A, DOING, 4));

    await moveTask(make(api), { taskId: A, toStatusId: DOING, beforeId: null, afterId: null }, 3);

    expect(cached(filteredKey)).toEqual(filtered);
    expect(cached(loadingKey)).toBeUndefined();
    expect(findTask([[null, cached()]], A)).toMatchObject({ statusId: DOING, revision: 4 });
    expect(invalidate).toHaveBeenCalledTimes(1);
  });

  it('moves of different tasks do not wait for each other, each with its own key', async () => {
    const { make, cached, invalidate } = setup();
    const answers = new Map([
      [A, Promise.withResolvers<Response>()],
      [B, Promise.withResolvers<Response>()],
    ]);
    const { api, calls } = harness((call) => answers.get(call.url.includes(A) ? A : B)?.promise ?? Promise.reject(new Error('?')));
    const env = make(api);

    const one = moveTask(env, { taskId: A, beforeId: C, afterId: null }, 3);
    const two = moveTask(env, { taskId: B, toStatusId: DONE, beforeId: E, afterId: null }, 3);
    await vi.waitFor(() => {
      expect(calls).toHaveLength(2);
    });
    answers.get(B)?.resolve(moved(B, DONE, 4));
    await two;
    expect(invalidate).not.toHaveBeenCalled();
    answers.get(A)?.resolve(moved(A, TODO, 4));
    await one;

    expect(calls.map((call) => call.key)).toEqual(['key-1', 'key-2']);
    expect(layout(cached())).toEqual([at('C', 'A'), at('D', 'E', 'B')]);
    expect(invalidate).toHaveBeenCalledTimes(1);
  });
});
