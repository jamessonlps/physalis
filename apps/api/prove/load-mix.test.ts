import type { TaskPriority } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import type { PoolTask, Timed } from './api-client.ts';
import { describeMix, LOAD_MIX, planLoad, runLoad, type LoadClient, type LoadKind } from './load-mix.ts';
import { ProveError } from './wait.ts';

const TARGET = { workspaceId: 'ws-1', listId: 'list-1' };
const OK: Timed = { status: 200, ms: 1, traceId: null };

function countKinds(plan: readonly LoadKind[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const kind of plan) counts[kind] = (counts[kind] ?? 0) + 1;
  return counts;
}

function recordingClient(options: { tasks?: PoolTask[]; pages?: (string | null)[]; failOn?: string; noRevision?: boolean } = {}) {
  const calls: string[] = [];
  const patches: { id: string; revision: number; priority: TaskPriority }[] = [];
  const cursors: (string | undefined)[] = [];
  const pages = [...(options.pages ?? [null])];
  const tasks = options.tasks ?? [{ id: 't1', revision: 1 }, { id: 't2', revision: 4 }];
  const reply = (name: string): Timed => {
    calls.push(name);
    return name === options.failOn ? { ...OK, status: 500 } : OK;
  };
  const client: LoadClient = {
    hierarchy: () => Promise.resolve(reply('hierarchy')),
    listTasks: (_workspaceId, _listId, cursor) => {
      cursors.push(cursor);
      return Promise.resolve({ ...reply('list'), tasks, nextCursor: pages.shift() ?? null });
    },
    readTask: (_workspaceId, taskId, path) => Promise.resolve(reply(`task${path}:${taskId}`)),
    myWork: (_workspaceId, today) => Promise.resolve(reply(`myWork:${today}`)),
    searchTasks: (_workspaceId, q) => Promise.resolve(reply(`search:${q}`)),
    patchTask: (_workspaceId, task, priority) => {
      patches.push({ id: task.id, revision: task.revision, priority });
      return Promise.resolve({ ...reply('patch'), revision: options.noRevision === true ? undefined : task.revision + 1 });
    },
    createTask: (_target, title) => Promise.resolve(reply(`create:${title}`)),
  };
  return { client, calls, patches, cursors };
}

describe('the measure:memory load mix', () => {
  it('the percentages add up to 100 and reads weigh more than writes', () => {
    const percent = (kinds: readonly string[]) => LOAD_MIX.filter((entry) => kinds.includes(entry.kind)).reduce((sum, entry) => sum + entry.percent, 0);

    expect(LOAD_MIX.reduce((sum, entry) => sum + entry.percent, 0)).toBe(100);
    expect(percent(['list', 'hierarchy'])).toBe(40);
    expect(percent(['task', 'subtasks', 'activity'])).toBe(20);
    expect([percent(['myWork']), percent(['search']), percent(['patch']), percent(['create'])]).toEqual([10, 10, 15, 5]);
  });

  it('the 1,000-request plan has each type in exactly its proportion', () => {
    const counts = countKinds(planLoad(1000));

    expect(counts).toEqual({ list: 250, hierarchy: 150, task: 80, subtasks: 60, activity: 60, myWork: 100, search: 100, patch: 150, create: 50 });
  });

  it('the plan is the same every time and alternates the types instead of grouping them', () => {
    const plan = planLoad(1000);

    expect(planLoad(1000)).toEqual(plan);
    const longestRun = plan.reduce((best, kind, index) => {
      let length = 1;
      while (plan[index + length] === kind) length += 1;
      return Math.max(best, length);
    }, 0);
    expect(longestRun).toBeLessThanOrEqual(3);
    expect(planLoad(7)).toHaveLength(7);
  });

  it('the description for the report has each type with its percentage', () => {
    expect(describeMix()).toBe(
      '25% paginated list (with total and cursor), 15% hierarchy, 8% task read, 6% subtasks, 6% activity, 10% My work, 10% search, 15% task PATCH, 5% task creation',
    );
  });
});

describe('runLoad', () => {
  it('makes the 100 requests of the cycle in proportion, each on the route of its type, and returns the counts', async () => {
    const { client, calls } = recordingClient();

    const counts = await runLoad(client, TARGET, 100, '2026-11-08');

    expect(counts).toEqual({ list: 25, hierarchy: 15, task: 8, subtasks: 6, activity: 6, myWork: 10, search: 10, patch: 15, create: 5 });
    expect(calls).toHaveLength(101);
    expect(calls.filter((call) => call === 'hierarchy')).toHaveLength(15);
    expect(calls.filter((call) => call.startsWith('task:'))).toHaveLength(8);
    expect(calls.filter((call) => call.startsWith('task/subtasks:'))).toHaveLength(6);
    expect(calls.filter((call) => call.startsWith('task/activity:'))).toHaveLength(6);
    expect(calls.filter((call) => call === 'myWork:2026-11-08')).toHaveLength(10);
    expect(calls.filter((call) => call.startsWith('create:Task of the measurement '))).toHaveLength(5);
  });

  it('the reads and PATCHes walk the tasks of the first page, one after the other', async () => {
    const { client, calls } = recordingClient();

    await runLoad(client, TARGET, 100, '2026-11-08');

    const read = calls.filter((call) => call.startsWith('task:')).map((call) => call.slice('task:'.length));
    expect(read).toEqual(['t1', 't2', 't1', 't2', 't1', 't2', 't1', 't2']);
  });

  it('each PATCH carries the revision returned by the previous one of the same task and alternates the priority', async () => {
    const { client, patches } = recordingClient();

    await runLoad(client, TARGET, 100, '2026-11-08');

    const ofTask = (id: string) => patches.filter((patch) => patch.id === id);
    expect(ofTask('t1').map((patch) => patch.revision)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(ofTask('t2').map((patch) => patch.revision)).toEqual([4, 5, 6, 7, 8, 9, 10]);
    expect(patches.slice(0, 4).map((patch) => patch.priority)).toEqual(['high', 'high', 'urgent', 'urgent']);
  });

  it('the paginated list follows the cursor of the previous page and returns to the start on the last page', async () => {
    const { client, cursors } = recordingClient({ pages: ['from-setup', 'c1', 'c2', null] });

    await runLoad(client, TARGET, 100, '2026-11-08');

    expect(cursors.slice(0, 6)).toEqual([undefined, undefined, 'c1', 'c2', undefined, undefined]);
  });

  it('a response other than 200 and 201 stops the load saying which request and which type', async () => {
    const { client } = recordingClient({ failOn: 'hierarchy' });

    await expect(runLoad(client, TARGET, 100, '2026-11-08')).rejects.toThrow(/^request \d+ \(hierarchy\) returned 500$/);
  });

  it('a list without tasks, or a PATCH without a revision in the response, stops the load with ProveError', async () => {
    const empty = recordingClient({ tasks: [] });
    const noRevision = recordingClient({ noRevision: true });

    await expect(runLoad(empty.client, TARGET, 100, '2026-11-08')).rejects.toThrow('the load list has no tasks to read and change');
    await expect(runLoad(noRevision.client, TARGET, 100, '2026-11-08')).rejects.toBeInstanceOf(ProveError);
    await expect(runLoad(noRevision.client, TARGET, 100, '2026-11-08')).rejects.toThrow(/did not return the revision/);
  });
});
