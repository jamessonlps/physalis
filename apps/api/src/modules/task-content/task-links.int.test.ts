import {
  CreateTaskLinkResponse,
  DeleteTaskLinkResponse,
  ErrorResponse,
  LinkCandidatesOutput,
  ListTaskActivityOutput,
  ListTasksOutput,
  TaskLinksOutput,
} from '@physalis/contracts';
import { createCore } from '@physalis/core';
import { createTaskViaCore, openTestDb, seedSynthetic, TEST_USER_PASSWORD, type SeededWorkspace, type TestDb } from '@physalis/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClient, createContractApp, loginOverHttp, type ContractClient } from '../../../test-kit/contract-kit.ts';
import { movableClock } from '../../../test-kit/fake-core.ts';

const clock = movableClock(new Date('2026-11-06T12:00:00.000Z'));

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

async function errorOf(response: Response) {
  return ErrorResponse.parse(await response.json()).error;
}

function newTask(title: string) {
  const [list] = aurora.lists;
  if (list === undefined) throw new Error('seed without a list');
  return createTaskViaCore(testDb.db, { workspaceId: aurora.id, actorId: aurora.userActorId, listId: list.id, title });
}

describe('[api:dependencies-end-to-end] links over HTTP, against the real core', () => {
  it('[api:dependencies-end-to-end] creates the three types, reads by id and by ref, sees blockedBy and blocking in the list, repeats with the key, sees the activity and removes', async () => {
    const [list] = aurora.lists;
    if (list === undefined) throw new Error('seed without a list');
    const [a, b, c, d] = [await newTask('Link A'), await newTask('Link B'), await newTask('Link C'), await newTask('Link D')];

    const blocks = await api.post(`${base()}/tasks/${a.id}/links`, 'lg-1', { relation: 'blocks', otherTaskId: b.id });
    const blockedBy = await api.post(`${base()}/tasks/${a.id}/links`, 'lg-2', { relation: 'blocked_by', otherTaskId: c.id });
    const related = await api.post(`${base()}/tasks/${a.id}/links`, 'lg-3', { relation: 'related', otherTaskId: d.id });
    expect([blocks.status, blockedBy.status, related.status]).toEqual([201, 201, 201]);
    const created = CreateTaskLinkResponse.parse(await blocks.json());
    expect(created).toMatchObject({ relation: 'blocks', task: { id: b.id, ref: b.ref, title: 'Link B', listId: list.id, statusGroup: 'not_started' } });
    expect(blocks.headers.get('Idempotency-Replayed')).toBeNull();

    const replay = await api.post(`${base()}/tasks/${a.id}/links`, 'lg-1', { relation: 'blocks', otherTaskId: b.id });
    expect(replay.status).toBe(200);
    expect(replay.headers.get('Idempotency-Replayed')).toBe('true');
    expect(CreateTaskLinkResponse.parse(await replay.json())).toEqual(created);

    const byId = TaskLinksOutput.parse(await (await api.get(`${base()}/tasks/${a.id}/links`)).json());
    const byRef = TaskLinksOutput.parse(await (await api.get(`${base()}/tasks/${a.ref}/links`)).json());
    expect(byId.taskId).toBe(a.id);
    expect(byId.items.map((item) => [item.relation, item.task.ref])).toEqual([
      ['blocks', b.ref],
      ['blocked_by', c.ref],
      ['related', d.ref],
    ]);
    expect(byRef).toEqual(byId);
    const fromB = TaskLinksOutput.parse(await (await api.get(`${base()}/tasks/${b.id}/links`)).json());
    expect(fromB.items.map((item) => [item.relation, item.task.ref])).toEqual([['blocked_by', a.ref]]);

    const page = ListTasksOutput.parse(await (await api.get(`${base()}/lists/${list.id}/tasks?limit=100`)).json());
    const numbers = (taskId: string) => page.items.find((item) => item.id === taskId);
    expect(numbers(a.id)).toMatchObject({ blockedBy: 1, blocking: 1 });
    expect(numbers(b.id)).toMatchObject({ blockedBy: 1, blocking: 0 });
    expect(numbers(c.id)).toMatchObject({ blockedBy: 0, blocking: 1 });
    expect(numbers(d.id)).toMatchObject({ blockedBy: 0, blocking: 0 });

    const history = ListTaskActivityOutput.parse(await (await api.get(`${base()}/tasks/${b.id}/activity`)).json());
    expect(history.items.at(-1)).toMatchObject({ operation: 'add_link', revision: null, detail: { kind: 'link', linkId: created.id, relation: 'blocked_by', ref: a.ref } });

    const removed = await api.delete(`${base()}/tasks/${b.id}/links/${created.id}`, 'lg-rm-1');
    expect(removed.status).toBe(200);
    expect(DeleteTaskLinkResponse.parse(await removed.json())).toEqual({ id: created.id });
    const removedAgain = await api.delete(`${base()}/tasks/${b.id}/links/${created.id}`, 'lg-rm-1');
    expect(removedAgain.headers.get('Idempotency-Replayed')).toBe('true');
    const afterRemoval = ListTasksOutput.parse(await (await api.get(`${base()}/lists/${list.id}/tasks?limit=100`)).json());
    expect(afterRemoval.items.find((item) => item.id === b.id)).toMatchObject({ blockedBy: 0 });
    expect(TaskLinksOutput.parse(await (await api.get(`${base()}/tasks/${a.id}/links`)).json()).items).toHaveLength(2);
    const missing = await api.delete(`${base()}/tasks/${b.id}/links/${created.id}`, 'lg-rm-2');
    expect(missing.status).toBe(404);
    expect((await errorOf(missing)).details).toEqual({ resource: 'link' });
  });

  it('[api:dependencies-end-to-end] the cycle and the opposite link give 422 in the error format of the API, without writing; itself and the repeated one too', async () => {
    const [a, b, c] = [await newTask('Cycle A'), await newTask('Cycle B'), await newTask('Cycle C')];
    await api.post(`${base()}/tasks/${a.id}/links`, 'ci-1', { relation: 'blocks', otherTaskId: b.id });
    await api.post(`${base()}/tasks/${b.id}/links`, 'ci-2', { relation: 'blocks', otherTaskId: c.id });

    const cycle = await api.post(`${base()}/tasks/${c.id}/links`, 'ci-3', { relation: 'blocks', otherTaskId: a.id });
    const opposite = await api.post(`${base()}/tasks/${b.id}/links`, 'ci-4', { relation: 'blocks', otherTaskId: a.id });
    const self = await api.post(`${base()}/tasks/${a.id}/links`, 'ci-5', { relation: 'related', otherTaskId: a.id });
    const again = await api.post(`${base()}/tasks/${a.id}/links`, 'ci-6', { relation: 'blocks', otherTaskId: b.id });

    expect(cycle.status).toBe(422);
    const cycleError = await errorOf(cycle);
    expect(cycleError).toMatchObject({ code: 'validation', details: { issues: [{ path: ['otherTaskId'], code: 'would_cycle' }] } });
    expect(cycleError.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect((await errorOf(opposite)).details).toEqual({ issues: [{ path: ['otherTaskId'], code: 'opposite_link' }] });
    expect((await errorOf(self)).details).toEqual({ issues: [{ path: ['otherTaskId'], code: 'self_link' }] });
    expect((await errorOf(again)).details).toEqual({ issues: [{ path: ['otherTaskId'], code: 'already_linked' }] });
    expect(TaskLinksOutput.parse(await (await api.get(`${base()}/tasks/${c.id}/links`)).json()).items.map((item) => item.relation)).toEqual(['blocked_by']);
  });

  it('[api:dependencies-end-to-end] the candidates come out by id and by ref, with q and limit; an archived task in the route is 422 on the write and 404 on the read', async () => {
    const [a, b] = [await newTask('Candidate Alfa'), await newTask('Candidate Beta')];
    await api.post(`${base()}/tasks/${a.id}/links`, 'cd-1', { relation: 'related', otherTaskId: b.id });

    const found = LinkCandidatesOutput.parse(await (await api.get(`${base()}/tasks/${a.id}/link-candidates?q=beta`)).json());
    const byRef = LinkCandidatesOutput.parse(await (await api.get(`${base()}/tasks/${a.ref}/link-candidates?q=${b.ref}&limit=5`)).json());
    expect(found.items.map((item) => item.id)).toEqual([b.id]);
    expect(byRef).toEqual(found);
    expect((await api.get(`${base()}/tasks/${a.id}/link-candidates?limit=501`)).status).toBe(422);

    await api.post(`${base()}/tasks/archive`, 'cd-arch', { tasks: [{ taskId: a.id, expectedRevision: a.revision }] });
    const write = await api.post(`${base()}/tasks/${a.id}/links`, 'cd-2', { relation: 'blocks', otherTaskId: b.id });
    expect(write.status).toBe(422);
    expect((await errorOf(write)).details).toEqual({ issues: [{ path: ['taskId'], code: 'task_archived' }] });
    expect((await api.get(`${base()}/tasks/${a.id}/links`)).status).toBe(404);
    expect((await api.get(`${base()}/tasks/${a.id}/link-candidates`)).status).toBe(404);
  });
});
