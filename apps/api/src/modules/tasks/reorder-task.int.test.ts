import { ErrorResponse, ListTasksOutput, ReorderTaskResponse, TaskOutput, type TaskSummary } from '@physalis/contracts';
import { createCore } from '@physalis/core';
import {
  activityOf,
  activityTraceIds,
  createCoreFixture,
  createList,
  openTestDb,
  seedSynthetic,
  TEST_USER_PASSWORD,
  workspaceSnapshot,
  type CoreFixture,
  type SeededWorkspace,
  type TestDb,
} from '@physalis/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClient, createContractApp, loginOverHttp, type ContractClient } from '../../../test-kit/contract-kit.ts';
import { movableClock } from '../../../test-kit/fake-core.ts';
import { installTracing } from '../../../test-kit/tracing.ts';

const clock = movableClock(new Date('2026-11-06T12:00:00.000Z'));
const tracing = installTracing();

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
  await tracing.dispose();
});

const base = (workspace: { id: string }) => `/workspaces/${workspace.id}`;

let requestCount = 0;
const nextKey = () => `reorder-${String((requestCount += 1))}`;

async function errorOf(response: Response) {
  return ErrorResponse.parse(await response.json()).error;
}

async function freshList(workspace: SeededWorkspace, name: string) {
  const { list, notStarted, active } = await createList(testDb.db, { workspaceId: workspace.id, spaceId: workspace.spaceIds[0], name });
  return { id: list.id, notStarted: notStarted.id, active: active.id };
}

type FreshList = Awaited<ReturnType<typeof freshList>>;

async function createTasks(workspace: SeededWorkspace, list: FreshList, titles: readonly string[], statusId?: string): Promise<Map<string, TaskOutput>> {
  const created = new Map<string, TaskOutput>();
  for (const title of titles) {
    const response = await api.post(`${base(workspace)}/tasks`, nextKey(), { listId: list.id, title, ...(statusId === undefined ? {} : { statusId }) });
    expect(response.status).toBe(201);
    created.set(title, TaskOutput.parse(await response.json()));
  }
  return created;
}

function taskOf(tasks: ReadonlyMap<string, TaskOutput>, title: string): TaskOutput {
  const task = tasks.get(title);
  if (task === undefined) throw new Error(`task ${title} missing`);
  return task;
}

async function listAll(workspace: SeededWorkspace, list: { id: string }): Promise<TaskSummary[]> {
  const items: TaskSummary[] = [];
  let cursor: string | null = null;
  do {
    const response: Response = await api.get(`${base(workspace)}/lists/${list.id}/tasks?limit=2${cursor === null ? '' : `&cursor=${cursor}`}`);
    expect(response.status).toBe(200);
    const page = ListTasksOutput.parse(await response.json());
    items.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor !== null);
  return items;
}

async function column(workspace: SeededWorkspace, list: { id: string }, statusId: string): Promise<string[]> {
  return (await listAll(workspace, list)).filter((item) => item.statusId === statusId).map((item) => item.title);
}

async function reorder(workspace: SeededWorkspace, task: { id: string }, key: string, body: Record<string, unknown>): Promise<Response> {
  return api.post(`${base(workspace)}/tasks/${task.id}/reorder`, key, body);
}

async function read(workspace: SeededWorkspace, id: string): Promise<TaskOutput> {
  return TaskOutput.parse(await (await api.get(`${base(workspace)}/tasks/${id}`)).json());
}

describe('[api:reorder-task] POST of the reorder', () => {
  it('[api:reorder-task] within the column: the task goes between its neighbors, at the start and at the end, and the paginated list shows the new order with revision + 1', async () => {
    const list = await freshList(aurora, 'Reorder in the column');
    const tasks = await createTasks(aurora, list, ['A', 'B', 'C', 'D', 'E']);
    const id = (title: string) => taskOf(tasks, title).id;

    const middle = await reorder(aurora, taskOf(tasks, 'E'), nextKey(), { expectedRevision: 1, beforeTaskId: id('A'), afterTaskId: id('B') });
    const first = await reorder(aurora, taskOf(tasks, 'D'), nextKey(), { expectedRevision: 1, beforeTaskId: null, afterTaskId: id('A') });
    const last = await reorder(aurora, taskOf(tasks, 'B'), nextKey(), { expectedRevision: 1, beforeTaskId: id('C'), afterTaskId: null });

    expect([middle.status, first.status, last.status]).toEqual([200, 200, 200]);
    expect(ReorderTaskResponse.parse(await middle.json())).toEqual({
      id: id('E'),
      ref: taskOf(tasks, 'E').ref,
      statusId: list.notStarted,
      revision: 2,
      spawnedRef: null,
    });
    expect(middle.headers.get('Idempotency-Replayed')).toBeNull();
    expect(await column(aurora, list, list.notStarted)).toEqual(['D', 'A', 'E', 'C', 'B']);
    expect(await read(aurora, id('E'))).toMatchObject({ revision: 2, statusId: list.notStarted });
    expect(await read(aurora, id('C'))).toMatchObject({ revision: 1 });
  });

  it('[api:reorder-task] between columns: the new statusId and the position between the neighbors in the target column come out together, and the source column loses the task', async () => {
    const list = await freshList(aurora, 'Reorder between columns');
    const source = await createTasks(aurora, list, ['X', 'Y']);
    const target = await createTasks(aurora, list, ['P', 'Q'], list.active);

    const moved = await reorder(aurora, taskOf(source, 'X'), nextKey(), {
      expectedRevision: 1,
      statusId: list.active,
      beforeTaskId: taskOf(target, 'P').id,
      afterTaskId: taskOf(target, 'Q').id,
    });

    expect(moved.status).toBe(200);
    expect(ReorderTaskResponse.parse(await moved.json())).toMatchObject({ id: taskOf(source, 'X').id, statusId: list.active, revision: 2 });
    expect(await column(aurora, list, list.active)).toEqual(['P', 'X', 'Q']);
    expect(await column(aurora, list, list.notStarted)).toEqual(['Y']);
    expect(await read(aurora, taskOf(source, 'X').id)).toMatchObject({ statusId: list.active, revision: 2 });
  });

  it('[api:reorder-task] to an empty column, with both neighbors null, the task becomes the only one in the column', async () => {
    const list = await freshList(aurora, 'Column empty');
    const tasks = await createTasks(aurora, list, ['Lonely', 'Stays']);

    const response = await reorder(aurora, taskOf(tasks, 'Lonely'), nextKey(), { expectedRevision: 1, statusId: list.active, beforeTaskId: null, afterTaskId: null });

    expect(response.status).toBe(200);
    expect(await column(aurora, list, list.active)).toEqual(['Lonely']);
    expect(await column(aurora, list, list.notStarted)).toEqual(['Stays']);
  });

  it('[api:reorder-task] the route accepts the ref (in any case) in place of the id', async () => {
    const list = await freshList(aurora, 'Reorder by ref');
    const tasks = await createTasks(aurora, list, ['A', 'B', 'C']);

    const response = await api.post(`${base(aurora)}/tasks/${taskOf(tasks, 'C').ref.toLowerCase()}/reorder`, nextKey(), {
      expectedRevision: 1,
      beforeTaskId: null,
      afterTaskId: taskOf(tasks, 'A').id,
    });

    expect(response.status).toBe(200);
    expect(ReorderTaskResponse.parse(await response.json()).id).toBe(taskOf(tasks, 'C').id);
    expect(await column(aurora, list, list.notStarted)).toEqual(['C', 'A', 'B']);
  });

  it('[api:reorder-task] repeating with the same key returns 200 with Idempotency-Replayed and the same response, without moving again or recording activity, even after another change', async () => {
    const list = await freshList(aurora, 'Repeat the reorder');
    const tasks = await createTasks(aurora, list, ['A', 'B', 'C']);
    const body = { expectedRevision: 1, beforeTaskId: null, afterTaskId: taskOf(tasks, 'A').id };
    const first = await reorder(aurora, taskOf(tasks, 'C'), 'repeats-reorder', body);
    await reorder(aurora, taskOf(tasks, 'B'), nextKey(), { expectedRevision: 1, beforeTaskId: null, afterTaskId: taskOf(tasks, 'C').id });
    const before = { counts: await workspaceSnapshot(testDb.db, aurora.id), order: await column(aurora, list, list.notStarted) };

    const second = await reorder(aurora, taskOf(tasks, 'C'), 'repeats-reorder', body);

    expect(first.status).toBe(200);
    expect(first.headers.get('Idempotency-Replayed')).toBeNull();
    expect(second.status).toBe(200);
    expect(second.headers.get('Idempotency-Replayed')).toBe('true');
    expect(ReorderTaskResponse.parse(await second.json())).toEqual(ReorderTaskResponse.parse(await first.json()));
    expect({ counts: await workspaceSnapshot(testDb.db, aurora.id), order: await column(aurora, list, list.notStarted) }).toEqual(before);
    expect(before.order).toEqual(['B', 'C', 'A']);
  });

  it('[api:reorder-task] five simultaneous requests with the same key move it only once: one 200 without the header and four with it', async () => {
    const list = await freshList(aurora, 'Race of repeats');
    const tasks = await createTasks(aurora, list, ['A', 'B', 'C']);

    const responses = await Promise.all(
      Array.from({ length: 5 }, () =>
        reorder(aurora, taskOf(tasks, 'C'), 'repeats-race-reorder', { expectedRevision: 1, beforeTaskId: null, afterTaskId: taskOf(tasks, 'A').id }),
      ),
    );

    expect(responses.map((response) => response.status)).toEqual([200, 200, 200, 200, 200]);
    expect(responses.filter((response) => response.headers.get('Idempotency-Replayed') === 'true')).toHaveLength(4);
    expect(await column(aurora, list, list.notStarted)).toEqual(['C', 'A', 'B']);
    expect((await read(aurora, taskOf(tasks, 'C').id)).revision).toBe(2);
  });

  it('[api:reorder-task] dropping the task where it already is returns 200 at the same revision, without new activity', async () => {
    const list = await freshList(aurora, 'Drop in the same place');
    const tasks = await createTasks(aurora, list, ['A', 'B', 'C']);
    const before = await workspaceSnapshot(testDb.db, aurora.id);

    const response = await reorder(aurora, taskOf(tasks, 'B'), nextKey(), { expectedRevision: 1, beforeTaskId: taskOf(tasks, 'A').id, afterTaskId: taskOf(tasks, 'C').id });

    expect(response.status).toBe(200);
    expect(ReorderTaskResponse.parse(await response.json()).revision).toBe(1);
    expect((await workspaceSnapshot(testDb.db, aurora.id)).activity).toBe(before.activity);
    expect(await column(aurora, list, list.notStarted)).toEqual(['A', 'B', 'C']);
  });

  it('[api:reorder-task] the response’s trace_id stays on the move’s activity, and the core’s task.reorder span is born with the convention’s attributes and no title', async () => {
    const list = await freshList(aurora, 'Trail of the reorder');
    const tasks = await createTasks(aurora, list, ['Title confidential of the card', 'Other']);
    tracing.reset();

    const response = await reorder(aurora, taskOf(tasks, 'Other'), nextKey(), { expectedRevision: 1, beforeTaskId: null, afterTaskId: taskOf(tasks, 'Title confidential of the card').id });

    const traceId = response.headers.get('X-Trace-Id');
    expect(response.status).toBe(200);
    expect(traceId).toMatch(/^[0-9a-f]{32}$/);
    expect((await activityTraceIds(testDb.db, aurora.id)).at(-1)).toBe(traceId);
    expect((await activityOf(testDb.db, aurora.id, taskOf(tasks, 'Other').id)).map((entry) => entry.operation)).toEqual(['create_task', 'reorder_task']);
    const [span, ...others] = tracing.spansNamed('task.reorder');
    if (span === undefined) throw new Error('the core did not open the span task.reorder');
    expect(others).toEqual([]);
    expect(span.attributes).toMatchObject({ workspace_id: aurora.id, feature: 'tasks' });
    expect(tracing.exported(span)).not.toContain('confidential');
  });
});

describe('[api:reorder-conflicts] reorder conflicts', () => {
  it('[api:reorder-conflicts] a stale revision returns 409 with details.reason revision, and the order and the revision stay as they were', async () => {
    const list = await freshList(aurora, 'Revision conflict');
    const tasks = await createTasks(aurora, list, ['A', 'B', 'C']);
    const moving = taskOf(tasks, 'C');
    await reorder(aurora, moving, nextKey(), { expectedRevision: 1, beforeTaskId: null, afterTaskId: taskOf(tasks, 'A').id });
    const before = { counts: await workspaceSnapshot(testDb.db, aurora.id), order: await column(aurora, list, list.notStarted) };

    const stale = await reorder(aurora, moving, nextKey(), { expectedRevision: 1, beforeTaskId: taskOf(tasks, 'B').id, afterTaskId: null });
    const future = await reorder(aurora, moving, nextKey(), { expectedRevision: 9, beforeTaskId: taskOf(tasks, 'B').id, afterTaskId: null });

    expect([stale.status, future.status]).toEqual([409, 409]);
    expect(await errorOf(stale)).toMatchObject({ code: 'conflict', details: { reason: 'revision' }, traceId: stale.headers.get('X-Trace-Id') });
    expect((await errorOf(future)).details).toEqual({ reason: 'revision' });
    expect({ counts: await workspaceSnapshot(testDb.db, aurora.id), order: await column(aurora, list, list.notStarted) }).toEqual(before);
    expect((await read(aurora, moving.id)).revision).toBe(2);
  });

  it('[api:reorder-conflicts] a neighbor that is not in the target column, or both in reversed order, returns 409 with details.reason order, without writing anything', async () => {
    const list = await freshList(aurora, 'Order conflict');
    const tasks = await createTasks(aurora, list, ['A', 'B', 'C']);
    const elsewhere = await createTasks(aurora, list, ['In progress'], list.active);
    const before = { counts: await workspaceSnapshot(testDb.db, aurora.id), order: await column(aurora, list, list.notStarted) };

    const outOfColumn = await reorder(aurora, taskOf(tasks, 'C'), nextKey(), { expectedRevision: 1, beforeTaskId: taskOf(elsewhere, 'In progress').id, afterTaskId: null });
    const inverted = await reorder(aurora, taskOf(tasks, 'C'), nextKey(), { expectedRevision: 1, beforeTaskId: taskOf(tasks, 'B').id, afterTaskId: taskOf(tasks, 'A').id });

    expect([outOfColumn.status, inverted.status]).toEqual([409, 409]);
    expect(await errorOf(outOfColumn)).toMatchObject({ code: 'conflict', details: { reason: 'order' }, traceId: outOfColumn.headers.get('X-Trace-Id') });
    expect((await errorOf(inverted)).details).toEqual({ reason: 'order' });
    expect({ counts: await workspaceSnapshot(testDb.db, aurora.id), order: await column(aurora, list, list.notStarted) }).toEqual(before);
    expect((await read(aurora, taskOf(tasks, 'C').id)).revision).toBe(1);
  });

  it('[api:reorder-conflicts] the same key with another request returns 409 with details.reason idempotency, and the order does not change', async () => {
    const list = await freshList(aurora, 'Conflict of key');
    const tasks = await createTasks(aurora, list, ['A', 'B', 'C']);
    await reorder(aurora, taskOf(tasks, 'C'), 'reused-key', { expectedRevision: 1, beforeTaskId: null, afterTaskId: taskOf(tasks, 'A').id });
    const before = await column(aurora, list, list.notStarted);

    const other = await reorder(aurora, taskOf(tasks, 'B'), 'reused-key', { expectedRevision: 1, beforeTaskId: null, afterTaskId: taskOf(tasks, 'C').id });

    expect(other.status).toBe(409);
    expect(await errorOf(other)).toMatchObject({ code: 'conflict', details: { reason: 'idempotency' } });
    expect(await column(aurora, list, list.notStarted)).toEqual(before);
  });

  it('[api:reorder-conflicts] two simultaneous moves with the same revision: one returns 200, the other 409 revision, and the task goes up only one revision', async () => {
    const list = await freshList(aurora, 'Race of moves');
    const tasks = await createTasks(aurora, list, ['A', 'B', 'C']);

    const responses = await Promise.all([
      reorder(aurora, taskOf(tasks, 'C'), nextKey(), { expectedRevision: 1, beforeTaskId: null, afterTaskId: taskOf(tasks, 'A').id }),
      reorder(aurora, taskOf(tasks, 'C'), nextKey(), { expectedRevision: 1, beforeTaskId: taskOf(tasks, 'A').id, afterTaskId: taskOf(tasks, 'B').id }),
    ]);

    expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
    const losers = responses.filter((response) => response.status === 409);
    expect(await Promise.all(losers.map(async (loser) => (await errorOf(loser)).details))).toEqual([{ reason: 'revision' }]);
    expect((await read(aurora, taskOf(tasks, 'C').id)).revision).toBe(2);
  });

  it('[api:reorder-conflicts] a statusId from a list that is not the task’s returns 422 with the path, and nothing is written', async () => {
    const list = await freshList(aurora, 'Status from outside');
    const other = await freshList(aurora, 'Another list in the same workspace');
    const tasks = await createTasks(aurora, list, ['A', 'B']);
    const before = await workspaceSnapshot(testDb.db, aurora.id);

    const response = await reorder(aurora, taskOf(tasks, 'A'), nextKey(), { expectedRevision: 1, statusId: other.active, beforeTaskId: null, afterTaskId: null });

    expect(response.status).toBe(422);
    expect((await errorOf(response)).details?.issues?.[0]?.path).toEqual(['statusId']);
    expect(await workspaceSnapshot(testDb.db, aurora.id)).toEqual(before);
  });

  it('[api:reorder-conflicts] an invalid body returns 422 with the field path, before any write', async () => {
    const list = await freshList(aurora, 'Invalid body');
    const tasks = await createTasks(aurora, list, ['A']);
    const before = await workspaceSnapshot(testDb.db, aurora.id);

    const noKey = await api.post(`${base(aurora)}/tasks/${taskOf(tasks, 'A').id}/reorder`, undefined, { expectedRevision: 1, beforeTaskId: null, afterTaskId: null });
    const badBody = await reorder(aurora, taskOf(tasks, 'A'), nextKey(), { expectedRevision: 0, beforeTaskId: 'x', afterTaskId: null });

    expect((await errorOf(noKey)).details).toEqual({ issues: [{ path: ['header', 'idempotency-key'], code: 'invalid_type' }] });
    expect((await errorOf(badBody)).details?.issues?.map((issue) => issue.path.join('.')).sort()).toEqual(['body.beforeTaskId', 'body.expectedRevision']);
    expect(await workspaceSnapshot(testDb.db, aurora.id)).toEqual(before);
  });
});

describe('[api:reorder-cross-workspace] the reorder does not cross workspaces', () => {
  it('[api:reorder-cross-workspace] a workspace the person is not a member of returns 404 for the workspace; a task, status or neighbor from another workspace returns 404 of task and status or 409 order, without writing anything on either side', async () => {
    const list = await freshList(aurora, 'List of Aurora');
    const breezeList = await freshList(breeze, 'List of Breeze');
    const mine = await createTasks(aurora, list, ['A', 'B']);
    const theirs = await createTasks(breeze, breezeList, ['From outside']);
    const body = { expectedRevision: 1, beforeTaskId: null, afterTaskId: null };
    const beforeAurora = { counts: await workspaceSnapshot(testDb.db, aurora.id), order: await column(aurora, list, list.notStarted) };
    const beforeBreeze = { counts: await workspaceSnapshot(testDb.db, breeze.id), order: await column(breeze, breezeList, breezeList.notStarted) };
    const beforeStranger = await workspaceSnapshot(testDb.db, stranger.workspaceId);

    const notMember = await api.post(`/workspaces/${stranger.workspaceId}/tasks/${taskOf(mine, 'A').id}/reorder`, nextKey(), body);
    const foreignTask = await reorder(breeze, taskOf(mine, 'A'), nextKey(), body);
    const reverse = await reorder(aurora, taskOf(theirs, 'From outside'), nextKey(), body);
    const unknownRef = await api.post(`${base(aurora)}/tasks/TASK-999999/reorder`, nextKey(), body);
    const foreignStatus = await reorder(aurora, taskOf(mine, 'A'), nextKey(), { ...body, statusId: breezeList.active });
    const foreignNeighbour = await reorder(aurora, taskOf(mine, 'A'), nextKey(), { ...body, beforeTaskId: taskOf(theirs, 'From outside').id });

    expect(notMember.status).toBe(404);
    expect((await errorOf(notMember)).details).toEqual({ resource: 'workspace' });
    expect([foreignTask.status, reverse.status, unknownRef.status]).toEqual([404, 404, 404]);
    expect((await errorOf(foreignTask)).details).toEqual({ resource: 'task' });
    expect((await errorOf(reverse)).details).toEqual({ resource: 'task' });
    expect((await errorOf(unknownRef)).details).toEqual({ resource: 'task' });
    expect(foreignStatus.status).toBe(404);
    expect((await errorOf(foreignStatus)).details).toEqual({ resource: 'status' });
    expect(foreignNeighbour.status).toBe(409);
    expect((await errorOf(foreignNeighbour)).details).toEqual({ reason: 'order' });
    expect({ counts: await workspaceSnapshot(testDb.db, aurora.id), order: await column(aurora, list, list.notStarted) }).toEqual(beforeAurora);
    expect({ counts: await workspaceSnapshot(testDb.db, breeze.id), order: await column(breeze, breezeList, breezeList.notStarted) }).toEqual(beforeBreeze);
    expect(await workspaceSnapshot(testDb.db, stranger.workspaceId)).toEqual(beforeStranger);
  });
});
