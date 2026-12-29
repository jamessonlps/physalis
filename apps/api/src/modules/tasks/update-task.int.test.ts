import { ErrorResponse, TaskOutput } from '@physalis/contracts';
import { createCore } from '@physalis/core';
import {
  activityOf,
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

const tasksUrl = (workspace: { id: string }) => `/workspaces/${workspace.id}/tasks`;
const listOf = (workspace: SeededWorkspace) => workspace.lists[0];

let createdCount = 0;

async function createTask(workspace: SeededWorkspace, title: string, extra: Record<string, unknown> = {}): Promise<TaskOutput> {
  const response = await api.post(tasksUrl(workspace), `create-${String((createdCount += 1))}`, { listId: listOf(workspace)?.id, title, ...extra });
  expect(response.status).toBe(201);
  return TaskOutput.parse(await response.json());
}

async function errorOf(response: Response) {
  return ErrorResponse.parse(await response.json()).error;
}

async function read(workspace: SeededWorkspace, id: string): Promise<TaskOutput> {
  return TaskOutput.parse(await (await api.get(`${tasksUrl(workspace)}/${id}`)).json());
}

describe('[api:update-task] PATCH of the task', () => {
  it('[api:update-task] returns the new task with revision + 1, and the GET carries the same state', async () => {
    const created = await createTask(aurora, 'Plan for update', { priority: 'normal', dueDate: '2026-12-20', estimateMinutes: 30 });
    const closed = listOf(aurora)?.statusIds.closed ?? '';

    const response = await api.patch(`${tasksUrl(aurora)}/${created.id}`, 'update-1', {
      expectedRevision: 1,
      changes: { title: '  Plan for update revised  ', descriptionMd: 'Now with description.', statusId: closed, priority: 'urgent', taskType: 'bug', assigneeActorId: aurora.userActorId, startDate: '2026-12-01' },
    });

    expect(response.status).toBe(200);
    expect(response.headers.get('Idempotency-Replayed')).toBeNull();
    const updated = TaskOutput.parse(await response.json());
    expect(updated).toMatchObject({
      id: created.id,
      title: 'Plan for update revised',
      descriptionMd: 'Now with description.',
      statusId: closed,
      priority: 'urgent',
      taskType: 'bug',
      assigneeActorId: aurora.userActorId,
      startDate: '2026-12-01',
      dueDate: '2026-12-20',
      estimateMinutes: 30,
      revision: 2,
    });
    expect(Date.parse(updated.updatedAt)).toBeGreaterThanOrEqual(Date.parse(created.updatedAt));
    expect(await read(aurora, created.id)).toEqual(updated);
  });

  it('[api:update-task] null clears priority, date, assignee and estimate; the fields not sent in the request stay as they were', async () => {
    const created = await createTask(aurora, 'Clear fields', { priority: 'high', dueDate: '2026-12-20', estimateMinutes: 45, assigneeActorId: aurora.userActorId });

    const response = await api.patch(`${tasksUrl(aurora)}/${created.id}`, 'clear-1', {
      expectedRevision: 1,
      changes: { priority: null, dueDate: null, assigneeActorId: null, estimateMinutes: null },
    });

    expect(response.status).toBe(200);
    expect(TaskOutput.parse(await response.json())).toMatchObject({
      title: 'Clear fields',
      priority: null,
      dueDate: null,
      assigneeActorId: null,
      estimateMinutes: null,
      revision: 2,
    });
  });

  it('[api:update-task] the response’s trace_id is recorded on the edit’s activity, with what changed', async () => {
    const created = await createTask(aurora, 'Editing with trail');

    const response = await api.patch(`${tasksUrl(aurora)}/${created.id}`, 'trail-1', { expectedRevision: 1, changes: { title: 'Editing tracked' } });

    const traceId = response.headers.get('X-Trace-Id');
    expect(response.status).toBe(200);
    expect(traceId).toMatch(/^[0-9a-f]{32}$/);
    expect((await activityTraceIds(testDb.db, aurora.id)).at(-1)).toBe(traceId);
    expect((await activityOf(testDb.db, aurora.id, created.id)).map((entry) => entry.operation)).toEqual(['create_task', 'update_task']);
  });

  it('[api:update-task] a request with no actual change returns 200 at the same revision, without new activity', async () => {
    const created = await createTask(aurora, 'No effect', { priority: 'high' });
    const before = await workspaceSnapshot(testDb.db, aurora.id);

    const response = await api.patch(`${tasksUrl(aurora)}/${created.id}`, 'no-effect-1', { expectedRevision: 1, changes: { priority: 'high' } });

    expect(response.status).toBe(200);
    expect(TaskOutput.parse(await response.json()).revision).toBe(1);
    expect((await workspaceSnapshot(testDb.db, aurora.id)).activity).toBe(before.activity);
  });

  it('[api:update-task] a violated domain rule returns 422 with the path, and the task stays as it was: empty changes, swapped dates, a status from another list, archived', async () => {
    const created = await createTask(aurora, 'Rules of the update', { dueDate: '2026-12-10' });
    const url = `${tasksUrl(aurora)}/${created.id}`;
    const archived = aurora.tasks.find((task) => task.archived);
    const before = await workspaceSnapshot(testDb.db, aurora.id);

    const empty = await api.patch(url, 'rule-1', { expectedRevision: 1, changes: {} });
    const dates = await api.patch(url, 'rule-2', { expectedRevision: 1, changes: { startDate: '2026-12-11' } });
    const foreignStatus = await api.patch(url, 'rule-3', { expectedRevision: 1, changes: { statusId: aurora.lists[2]?.statusIds.active } });
    const onArchived = await api.patch(`${tasksUrl(aurora)}/${archived?.id ?? ''}`, 'rule-4', { expectedRevision: 1, changes: { title: 'Change' } });

    expect((await errorOf(empty)).details).toEqual({ issues: [{ path: ['changes'], code: 'empty_changes' }] });
    expect((await errorOf(dates)).details).toEqual({ issues: [{ path: ['changes', 'startDate'], code: 'start_after_due' }] });
    expect(foreignStatus.status).toBe(422);
    expect((await errorOf(foreignStatus)).details?.issues?.[0]?.path).toEqual(['changes', 'statusId']);
    expect(onArchived.status).toBe(422);
    expect((await errorOf(onArchived)).details).toEqual({ issues: [{ path: ['taskId'], code: 'task_archived' }] });
    expect(await read(aurora, created.id)).toEqual(created);
    expect(await workspaceSnapshot(testDb.db, aurora.id)).toEqual(before);
  });

  it('[api:update-task] a field outside the list returns 422 at body.changes, the ref in the route returns 422 at path.task, and nothing is written', async () => {
    const created = await createTask(aurora, 'Only the fields of the list');
    const before = await workspaceSnapshot(testDb.db, aurora.id);

    const outsideList = await api.patch(`${tasksUrl(aurora)}/${created.id}`, 'outside-1', { expectedRevision: 1, changes: { title: 'x', listId: listOf(breeze)?.id } });
    const byRef = await api.patch(`${tasksUrl(aurora)}/${created.ref}`, 'outside-2', { expectedRevision: 1, changes: { title: 'x' } });

    expect((await errorOf(outsideList)).details).toEqual({ issues: [{ path: ['body', 'changes'], code: 'unrecognized_keys' }] });
    expect((await errorOf(byRef)).details).toEqual({ issues: [{ path: ['path', 'task'], code: 'invalid_format' }] });
    expect(await read(aurora, created.id)).toEqual(created);
    expect(await workspaceSnapshot(testDb.db, aurora.id)).toEqual(before);
  });
});

describe('[api:revision-conflict] two edits with the same expected revision', () => {
  it('[api:revision-conflict] the second gets 409 with details.reason revision and the task keeps the first one’s changes, without new activity', async () => {
    const created = await createTask(aurora, 'Dispute of review');
    const url = `${tasksUrl(aurora)}/${created.id}`;

    const first = await api.patch(url, 'dispute-a', { expectedRevision: 1, changes: { title: 'Version of the first person' } });
    const before = await workspaceSnapshot(testDb.db, aurora.id);
    const second = await api.patch(url, 'dispute-b', { expectedRevision: 1, changes: { title: 'Version of the second person' } });

    expect(first.status).toBe(200);
    expect(second.status).toBe(409);
    const error = await errorOf(second);
    expect(error).toMatchObject({ code: 'conflict', details: { reason: 'revision' }, traceId: second.headers.get('X-Trace-Id') });
    expect(await read(aurora, created.id)).toMatchObject({ title: 'Version of the first person', revision: 2 });
    expect(await workspaceSnapshot(testDb.db, aurora.id)).toEqual(before);
  });

  it('[api:revision-conflict] a revision that does not exist yet also returns 409, and with the current revision the edit goes through', async () => {
    const created = await createTask(aurora, 'Review of the future');
    const url = `${tasksUrl(aurora)}/${created.id}`;

    const ahead = await api.patch(url, 'future-a', { expectedRevision: 7, changes: { title: 'Never' } });
    const current = await api.patch(url, 'future-b', { expectedRevision: 1, changes: { title: 'Now' } });

    expect(ahead.status).toBe(409);
    expect(current.status).toBe(200);
    expect(TaskOutput.parse(await current.json())).toMatchObject({ title: 'Now', revision: 2 });
  });

  it('[api:revision-conflict] two simultaneous edits with the same revision: one returns 200, the other 409, and the task goes up only one revision', async () => {
    const created = await createTask(aurora, 'Race of edits');
    const url = `${tasksUrl(aurora)}/${created.id}`;

    const responses = await Promise.all(
      ['a', 'b', 'c', 'd'].map((letter) => api.patch(url, `race-${letter}`, { expectedRevision: 1, changes: { title: `Title ${letter}` } })),
    );

    expect(responses.map((response) => response.status).sort()).toEqual([200, 409, 409, 409]);
    const winners = await Promise.all(responses.filter((response) => response.status === 200).map(async (response) => TaskOutput.parse(await response.json())));
    const stored = await read(aurora, created.id);
    expect(stored.revision).toBe(2);
    expect(winners.map((winner) => winner.title)).toEqual([stored.title]);
  });
});

describe('[api:repeated-update] repeating the PATCH with the same key', () => {
  it('[api:repeated-update] the repeat returns 200 with Idempotency-Replayed and the same task, without raising the revision or recording activity', async () => {
    const created = await createTask(aurora, 'Edited only once');
    const url = `${tasksUrl(aurora)}/${created.id}`;
    const body = { expectedRevision: 1, changes: { title: 'Edited for real' } };
    const first = await api.patch(url, 'repeats-update', body);
    const before = await workspaceSnapshot(testDb.db, aurora.id);

    const second = await api.patch(url, 'repeats-update', body);

    expect(first.status).toBe(200);
    expect(first.headers.get('Idempotency-Replayed')).toBeNull();
    expect(second.status).toBe(200);
    expect(second.headers.get('Idempotency-Replayed')).toBe('true');
    expect(TaskOutput.parse(await second.json())).toEqual(TaskOutput.parse(await first.json()));
    expect(await workspaceSnapshot(testDb.db, aurora.id)).toEqual(before);
  });

  it('[api:repeated-update] repeating an already-made request still applies after another edit: it returns the task read back now, not 409', async () => {
    const created = await createTask(aurora, 'Repeat late');
    const url = `${tasksUrl(aurora)}/${created.id}`;
    await api.patch(url, 'late-1', { expectedRevision: 1, changes: { title: 'First edit' } });
    await api.patch(url, 'late-2', { expectedRevision: 2, changes: { title: 'Second edit' } });

    const replay = await api.patch(url, 'late-1', { expectedRevision: 1, changes: { title: 'First edit' } });

    expect(replay.status).toBe(200);
    expect(replay.headers.get('Idempotency-Replayed')).toBe('true');
    expect(TaskOutput.parse(await replay.json())).toMatchObject({ title: 'Second edit', revision: 3 });
  });

  it('[api:repeated-update] five simultaneous requests with the same key edit only once: one 200 without the header and four with it', async () => {
    const created = await createTask(aurora, 'Race of repeats of the update');
    const url = `${tasksUrl(aurora)}/${created.id}`;

    const responses = await Promise.all(
      Array.from({ length: 5 }, () => api.patch(url, 'repeats-race-update', { expectedRevision: 1, changes: { title: 'Edited in the race' } })),
    );

    expect(responses.map((response) => response.status)).toEqual([200, 200, 200, 200, 200]);
    expect(responses.filter((response) => response.headers.get('Idempotency-Replayed') === 'true')).toHaveLength(4);
    expect((await read(aurora, created.id)).revision).toBe(2);
  });

  it('[api:repeated-update] the same key with another request returns 409 with details.reason idempotency, and the task does not change', async () => {
    const created = await createTask(aurora, 'Key reused');
    const url = `${tasksUrl(aurora)}/${created.id}`;
    await api.patch(url, 'reuse-1', { expectedRevision: 1, changes: { title: 'Original request' } });
    const before = await workspaceSnapshot(testDb.db, aurora.id);

    const other = await api.patch(url, 'reuse-1', { expectedRevision: 2, changes: { title: 'Request different' } });

    expect(other.status).toBe(409);
    expect(await errorOf(other)).toMatchObject({ code: 'conflict', details: { reason: 'idempotency' } });
    expect(await read(aurora, created.id)).toMatchObject({ title: 'Original request', revision: 2 });
    expect(await workspaceSnapshot(testDb.db, aurora.id)).toEqual(before);
  });
});

describe('[api:cross-workspace-reads] the PATCH does not cross workspaces', () => {
  it('[api:cross-workspace-reads] a workspace the user is not a member of returns 404 for the workspace, and a task from another workspace of the user returns 404 of task, without writing anything', async () => {
    const inBreeze = breeze.tasks[0];
    const inAurora = await createTask(aurora, 'Only from Aurora');
    const beforeStranger = await workspaceSnapshot(testDb.db, stranger.workspaceId);
    const beforeBreeze = await workspaceSnapshot(testDb.db, breeze.id);

    const foreign = await api.patch(`/workspaces/${stranger.workspaceId}/tasks/${inAurora.id}`, 'crosswise-1', { expectedRevision: 1, changes: { title: 'Intrusion' } });
    const other = await api.patch(`${tasksUrl(breeze)}/${inAurora.id}`, 'crosswise-2', { expectedRevision: 1, changes: { title: 'Intrusion' } });
    const reverse = await api.patch(`${tasksUrl(aurora)}/${inBreeze?.id ?? ''}`, 'crosswise-3', { expectedRevision: 1, changes: { title: 'Intrusion' } });

    expect(foreign.status).toBe(404);
    expect((await errorOf(foreign)).details).toEqual({ resource: 'workspace' });
    expect([other.status, reverse.status]).toEqual([404, 404]);
    expect((await errorOf(other)).details).toEqual({ resource: 'task' });
    expect((await errorOf(reverse)).details).toEqual({ resource: 'task' });
    expect(await workspaceSnapshot(testDb.db, stranger.workspaceId)).toEqual(beforeStranger);
    expect(await workspaceSnapshot(testDb.db, breeze.id)).toEqual(beforeBreeze);
    expect(await read(aurora, inAurora.id)).toEqual(inAurora);
  });
});
