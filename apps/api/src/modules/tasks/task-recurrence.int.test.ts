import { ErrorResponse, ListTaskActivityOutput, ReorderTaskResponse, SetTaskRecurrenceResponse, TaskOutput, TaskRecurrenceOutput, TaskRef } from '@physalis/contracts';
import { createCore } from '@physalis/core';
import { createTaskViaCore, openTestDb, seedSynthetic, TEST_USER_PASSWORD, type SeededWorkspace, type TestDb } from '@physalis/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClient, createContractApp, loginOverHttp, type ContractClient } from '../../../test-kit/contract-kit.ts';
import { movableClock } from '../../../test-kit/fake-core.ts';

const clock = movableClock(new Date('2026-11-06T12:00:00.000Z'));
const UpdatedTask = TaskOutput.extend({ spawnedRef: TaskRef.nullable() });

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

const base = () => `/workspaces/${aurora.id}`;

describe('[api:recurrence-end-to-end] recurrence over HTTP, against the real core', () => {
  it('[api:recurrence-end-to-end] saves the rule, closes through PATCH, reads the new task, closes through reorder, and repeats with Idempotency-Replayed', async () => {
    const [list] = aurora.lists;
    if (list === undefined) throw new Error('seed without a list');
    const origin = await createTaskViaCore(testDb.db, { workspaceId: aurora.id, actorId: aurora.userActorId, listId: list.id, title: 'Water the plants', dueDate: '2030-01-10' });
    const rule = { rule: { kind: 'weekly', weekdays: [4, 2, 2] }, from: 'due' };

    const written = await api.put(`${base()}/tasks/${origin.id}/recurrence`, 'r-rule-1', { recurrence: rule });
    expect(written.status).toBe(200);
    const normalized = { rule: { kind: 'weekly', weekdays: [2, 4] }, from: 'due' };
    expect(SetTaskRecurrenceResponse.parse(await written.json())).toEqual({ taskId: origin.id, recurrence: normalized });
    const replayRule = await api.put(`${base()}/tasks/${origin.id}/recurrence`, 'r-rule-1', { recurrence: rule });
    expect(replayRule.headers.get('Idempotency-Replayed')).toBe('true');
    expect(TaskRecurrenceOutput.parse(await (await api.get(`${base()}/tasks/${origin.ref}/recurrence`)).json())).toEqual({ taskId: origin.id, recurrence: normalized });

    const closeBody = { expectedRevision: origin.revision, changes: { statusId: list.statusIds.closed } };
    const closed = await api.patch(`${base()}/tasks/${origin.id}`, 'r-close-1', closeBody);
    expect(closed.status).toBe(200);
    const updated = UpdatedTask.parse(await closed.json());
    expect(updated).toMatchObject({ id: origin.id, statusId: list.statusIds.closed });
    expect(updated.spawnedRef).not.toBeNull();
    const replayClose = await api.patch(`${base()}/tasks/${origin.id}`, 'r-close-1', closeBody);
    expect(replayClose.headers.get('Idempotency-Replayed')).toBe('true');
    expect(UpdatedTask.parse(await replayClose.json()).spawnedRef).toBe(updated.spawnedRef);

    const spawned = TaskOutput.parse(await (await api.get(`${base()}/tasks/${String(updated.spawnedRef)}`)).json());
    expect(spawned).toMatchObject({ title: 'Water the plants', dueDate: '2030-01-15', statusId: list.statusIds.notStarted, revision: 1 });
    expect(TaskRecurrenceOutput.parse(await (await api.get(`${base()}/tasks/${spawned.id}/recurrence`)).json()).recurrence).toEqual(normalized);
    const history = ListTaskActivityOutput.parse(await (await api.get(`${base()}/tasks/${origin.id}/activity`)).json());
    expect(history.items.map((item) => item.detail).filter((detail) => detail !== null)).toEqual(
      expect.arrayContaining([
        { kind: 'recurrence', recurrence: normalized },
        { kind: 'occurrence', ref: spawned.ref, dueDate: '2030-01-15' },
      ]),
    );

    const moveBody = { expectedRevision: spawned.revision, statusId: list.statusIds.closed, beforeTaskId: null, afterTaskId: null };
    const moved = await api.post(`${base()}/tasks/${spawned.ref}/reorder`, 'r-drag-1', moveBody);
    expect(moved.status).toBe(200);
    const reorder = ReorderTaskResponse.parse(await moved.json());
    expect(reorder.spawnedRef).not.toBeNull();
    const replayMove = await api.post(`${base()}/tasks/${spawned.ref}/reorder`, 'r-drag-1', moveBody);
    expect(replayMove.headers.get('Idempotency-Replayed')).toBe('true');
    expect(ReorderTaskResponse.parse(await replayMove.json()).spawnedRef).toBe(reorder.spawnedRef);
    const third = TaskOutput.parse(await (await api.get(`${base()}/tasks/${String(reorder.spawnedRef)}`)).json());
    expect(third.dueDate).toBe('2030-01-17');
  });

  it('[api:recurrence-end-to-end] an invalid rule returns 422 in the API’s error format, without writing', async () => {
    const [list] = aurora.lists;
    if (list === undefined) throw new Error('seed without a list');
    const task = await createTaskViaCore(testDb.db, { workspaceId: aurora.id, actorId: aurora.userActorId, listId: list.id, title: 'Invalid rule' });

    const response = await api.put(`${base()}/tasks/${task.id}/recurrence`, 'r-invalid-1', { recurrence: { rule: { kind: 'every_n_days', interval: 0 }, from: 'due' } });

    expect(response.status).toBe(422);
    const { error } = ErrorResponse.parse(await response.json());
    expect(error).toMatchObject({ code: 'validation', details: { issues: [{ path: ['body', 'recurrence', 'rule', 'interval'], code: 'too_small' }] } });
    expect(error.traceId).toBe(response.headers.get('X-Trace-Id'));
    expect(TaskRecurrenceOutput.parse(await (await api.get(`${base()}/tasks/${task.id}/recurrence`)).json()).recurrence).toBeNull();
  });
});
