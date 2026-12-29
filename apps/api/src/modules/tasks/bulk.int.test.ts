import { BulkUpdateTasksResponse, ErrorResponse, ListTaskActivityOutput, TaskOutput, UndoBulkUpdateTasksResponse } from '@physalis/contracts';
import { createCore } from '@physalis/core';
import { createList, openTestDb, seedSynthetic, TEST_USER_PASSWORD, type SeededWorkspace, type TestDb } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClient, createContractApp, loginOverHttp, type ContractClient } from '../../../test-kit/contract-kit.ts';
import { movableClock } from '../../../test-kit/fake-core.ts';

const clock = movableClock(new Date('2026-11-17T12:00:00.000Z'));

let testDb: TestDb;
let api: ContractClient;
let aurora: SeededWorkspace;

beforeAll(async () => {
  testDb = await openTestDb();
  const app = createContractApp(createCore(testDb.db), clock);
  api = createClient(app, await loginOverHttp(app, 'dev@physalis.local', TEST_USER_PASSWORD));
  [aurora] = (await seedSynthetic(testDb)).workspaces;
});

afterAll(async () => {
  await testDb.dispose();
});

const base = (workspaceId: string) => `/workspaces/${workspaceId}`;
const nextKey = () => `batch-${randomUUID()}`;

async function createTask(listId: string, title: string, extra: Record<string, unknown> = {}): Promise<TaskOutput> {
  const response = await api.post(`${base(aurora.id)}/tasks`, nextKey(), { listId, title, ...extra });
  expect(response.status).toBe(201);
  return TaskOutput.parse(await response.json());
}

const read = async (task: string) => TaskOutput.parse(await (await api.get(`${base(aurora.id)}/tasks/${task}`)).json());

describe('[api:batch-end-to-end] the batch over HTTP with the real core', () => {
  it('[api:batch-end-to-end] partial batch, repetition with Idempotency-Replayed, 422 for the request in the API format, undo with kept, and reading the task and its history', async () => {
    const { list, closed } = await createList(testDb.db, { workspaceId: aurora.id, spaceId: aurora.spaceIds[0], name: 'List of the batch' });
    const good = await createTask(list.id, 'Good');
    const later = await createTask(list.id, 'Changes later');
    const late = await createTask(list.id, 'Due before', { dueDate: '2026-11-10' });
    const body = {
      tasks: [good, later, late].map((task) => ({ taskId: task.id, expectedRevision: task.revision })),
      changes: { priority: 'high', startDate: '2026-11-15' },
    };

    const done = await api.post(`${base(aurora.id)}/tasks/bulk`, 'batch-http', body);
    const replay = await api.post(`${base(aurora.id)}/tasks/bulk`, 'batch-http', body);

    expect(done.status).toBe(200);
    expect(done.headers.get('Idempotency-Replayed')).toBeNull();
    const response = BulkUpdateTasksResponse.parse(await done.json());
    expect(response.changed.map((item) => [item.id, item.revision, item.spawnedRef]).sort()).toEqual(
      [
        [good.id, 2, null],
        [later.id, 2, null],
      ].sort(),
    );
    expect(response.skipped).toEqual([{ id: late.id, ref: late.ref, reason: 'start_after_due' }]);
    expect(replay.status).toBe(200);
    expect(replay.headers.get('Idempotency-Replayed')).toBe('true');
    expect(BulkUpdateTasksResponse.parse(await replay.json())).toEqual(response);
    expect(await read(good.ref)).toMatchObject({ priority: 'high', startDate: '2026-11-15', revision: 2 });

    const outside = await api.post(`${base(aurora.id)}/tasks/bulk`, nextKey(), { tasks: body.tasks, changes: { statusId: randomUUID() } });
    expect(outside.status).toBe(404);
    const wrongList = await createList(testDb.db, { workspaceId: aurora.id, spaceId: aurora.spaceIds[0], name: 'Another list of the batch' });
    const refused = await api.post(`${base(aurora.id)}/tasks/bulk`, nextKey(), { tasks: body.tasks, changes: { statusId: wrongList.closed.id } });
    expect(refused.status).toBe(422);
    const error = ErrorResponse.parse(await refused.json()).error;
    expect(error).toMatchObject({ code: 'validation', details: { issues: [{ path: ['changes', 'statusId'], code: 'status_outside_list' }] }, traceId: refused.headers.get('X-Trace-Id') });
    const tooMany = await api.post(`${base(aurora.id)}/tasks/bulk`, nextKey(), { tasks: Array.from({ length: 101 }, () => body.tasks[0]), changes: { priority: 'high' } });
    expect(tooMany.status).toBe(422);

    const edited = await api.patch(`${base(aurora.id)}/tasks/${later.id}`, nextKey(), { expectedRevision: 2, changes: { statusId: closed.id } });
    expect(edited.status).toBe(200);
    const undo = await api.post(`${base(aurora.id)}/tasks/bulk/undo`, nextKey(), { steps: response.changed.map((item) => ({ taskId: item.id, revision: item.revision })) });
    expect(undo.status).toBe(200);
    const undone = UndoBulkUpdateTasksResponse.parse(await undo.json());
    expect(Object.fromEntries(undone.items.map((item) => [item.id, [item.effect, item.reason]]))).toEqual({
      [good.id]: ['restored', null],
      [later.id]: ['kept', 'changed_after_bulk'],
    });
    expect(await read(good.id)).toMatchObject({ priority: null, startDate: null, revision: 3 });
    expect(await read(later.id)).toMatchObject({ priority: 'high', revision: 3 });

    const history = ListTaskActivityOutput.parse(await (await api.get(`${base(aurora.id)}/tasks/${good.id}/activity`)).json());
    expect(history.items.map((entry) => [entry.operation, entry.revision])).toEqual([
      ['create_task', 1],
      ['bulk_update_tasks', 2],
      ['undo_bulk_update_tasks', 3],
    ]);
    expect(history.items[2]?.changes).toEqual([
      { field: 'priority', from: 'high', to: null },
      { field: 'startDate', from: '2026-11-15', to: null },
    ]);
  });
});
