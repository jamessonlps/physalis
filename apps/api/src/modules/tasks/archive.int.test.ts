import { ArchiveTasksResponse, ErrorResponse, ListArchivedTasksOutput, RestoreTasksResponse, TaskOutput } from '@physalis/contracts';
import { createCore } from '@physalis/core';
import { createCoreFixture, createList, createTaskViaCore, openTestDb, seedSynthetic, TEST_USER_PASSWORD, type CoreFixture, type SeededWorkspace, type TestDb } from '@physalis/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClient, createContractApp, loginOverHttp, type ContractClient } from '../../../test-kit/contract-kit.ts';
import { movableClock } from '../../../test-kit/fake-core.ts';

const clock = movableClock(new Date('2026-11-16T12:00:00.000Z'));

let testDb: TestDb;
let api: ContractClient;
let aurora: SeededWorkspace;
let stranger: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb();
  const app = createContractApp(createCore(testDb.db), clock);
  api = createClient(app, await loginOverHttp(app, 'dev@physalis.local', TEST_USER_PASSWORD));
  [aurora] = (await seedSynthetic(testDb)).workspaces;
  stranger = await createCoreFixture(testDb.db, "Someone else's workspace");
});

afterAll(async () => {
  await testDb.dispose();
});

const base = (workspaceId: string) => `/workspaces/${workspaceId}`;
let count = 0;
const nextKey = () => `archive-${String((count += 1))}`;

async function freshList(name: string) {
  const { list } = await createList(testDb.db, { workspaceId: aurora.id, spaceId: aurora.spaceIds[0], name });
  return list.id;
}

async function createTask(listId: string, title: string, parentTaskId?: string): Promise<TaskOutput> {
  const response = await api.post(`${base(aurora.id)}/tasks`, nextKey(), { listId, title, ...(parentTaskId === undefined ? {} : { parentTaskId }) });
  expect(response.status).toBe(201);
  return TaskOutput.parse(await response.json());
}

async function errorOf(response: Response) {
  return ErrorResponse.parse(await response.json()).error;
}

async function readTask(idOrRef: string): Promise<TaskOutput> {
  const response = await api.get(`${base(aurora.id)}/tasks/${idOrRef}`);
  expect(response.status).toBe(200);
  return TaskOutput.parse(await response.json());
}

async function archivedPage(query: string): Promise<ListArchivedTasksOutput> {
  const response = await api.get(`${base(aurora.id)}/archived-tasks${query}`);
  expect(response.status).toBe(200);
  return ListArchivedTasksOutput.parse(await response.json());
}

describe('[api:archived] archive, list and restore over HTTP with the real core', () => {
  it('[api:archived] archiving returns 200 with the validated response; repeating returns the same with Idempotency-Replayed; reading the task shows archivedAt; restoring brings everything back', async () => {
    const listId = await freshList('List to archive');
    const mother = await createTask(listId, 'Parent');
    const child = await createTask(listId, 'Child', mother.id);
    const body = { tasks: [{ taskId: mother.id, expectedRevision: 1 }] };

    const archived = await api.post(`${base(aurora.id)}/tasks/archive`, 'archive-http', body);
    const replay = await api.post(`${base(aurora.id)}/tasks/archive`, 'archive-http', body);

    expect(archived.status).toBe(200);
    expect(archived.headers.get('Idempotency-Replayed')).toBeNull();
    const response = ArchiveTasksResponse.parse(await archived.json());
    expect(response.archived.map((item) => [item.id, item.ref, item.parentTaskId, item.revision]).sort()).toEqual(
      [
        [mother.id, mother.ref, null, 2],
        [child.id, child.ref, mother.id, 2],
      ].sort(),
    );
    expect(replay.status).toBe(200);
    expect(replay.headers.get('Idempotency-Replayed')).toBe('true');
    expect(ArchiveTasksResponse.parse(await replay.json())).toEqual(response);
    const read = await readTask(mother.ref);
    expect(read.archivedAt).not.toBeNull();
    expect(read).toMatchObject({ revision: 2, listId });
    expect((await readTask(child.id)).archivedAt).toBe(read.archivedAt);

    const restored = await api.post(`${base(aurora.id)}/tasks/restore`, 'restore-http', { taskIds: [mother.id] });
    const restoreReplay = await api.post(`${base(aurora.id)}/tasks/restore`, 'restore-http', { taskIds: [mother.id] });

    expect(restored.status).toBe(200);
    expect(restored.headers.get('Idempotency-Replayed')).toBeNull();
    expect(RestoreTasksResponse.parse(await restored.json()).restored.map((item) => [item.id, item.revision]).sort()).toEqual([[mother.id, 3], [child.id, 3]].sort());
    expect(restoreReplay.headers.get('Idempotency-Replayed')).toBe('true');
    expect(await readTask(mother.id)).toMatchObject({ archivedAt: null, revision: 3 });
    expect((await readTask(child.id)).archivedAt).toBeNull();
  });

  it('[api:archived] the list pages by cursor, searches by q, and shows who archived, when, and how many subtasks went along', async () => {
    const listId = await freshList('List of the archived');
    const seeded = (await archivedPage('')).total;
    const [first, second, third] = [await createTask(listId, 'Quarterly report'), await createTask(listId, 'Team résumé'), await createTask(listId, 'Expense spreadsheet')];
    const kid = await createTask(listId, 'Attachment of the résumé', second.id);
    for (const task of [first, second, third]) {
      expect((await api.post(`${base(aurora.id)}/tasks/archive`, nextKey(), { tasks: [{ taskId: task.id, expectedRevision: 1 }] })).status).toBe(200);
    }

    const page = await archivedPage('?limit=2');
    const rest = await archivedPage(`?limit=2&cursor=${encodeURIComponent(page.nextCursor ?? '')}`);
    const searched = await archivedPage('?q=RESUME');
    const byRef = await archivedPage(`?q=${first.ref}`);

    expect(page.items.map((item) => item.task.title)).toEqual(['Expense spreadsheet', 'Team résumé']);
    expect(page.nextCursor).not.toBeNull();
    expect(rest.items.map((item) => item.task.title).slice(0, 1)).toEqual(['Quarterly report']);
    expect(page.total).toBe(seeded + 3);
    expect(page.items[1]).toMatchObject({ subtaskCount: 1, task: { id: second.id, subtasks: { total: 0, closed: 0 } } });
    expect(page.items[1]?.archivedAt).toBe((await readTask(second.id)).archivedAt);
    expect(page.items[1]?.archivedByActorId).toBe(aurora.userActorId);
    expect(searched.items.map((item) => item.task.title)).toEqual(['Team résumé']);
    expect(searched.total).toBe(page.total);
    expect(byRef.items.map((item) => item.task.id)).toEqual([first.id]);
    expect(page.items.map((item) => item.task.id)).not.toContain(kid.id);
  });

  it('[api:archived] 409 for revision and idempotency, 404 for a task and a workspace that are not the person’s, and the error response without echoing the request', async () => {
    const listId = await freshList('List of refusals');
    const task = await createTask(listId, 'Task');
    const strangerTask = await createTaskViaCore(testDb.db, { ...stranger.ctx, listId: stranger.listId, title: 'Unrelated' });

    const stale = await api.post(`${base(aurora.id)}/tasks/archive`, nextKey(), { tasks: [{ taskId: task.id, expectedRevision: 7 }] });
    const first = await api.post(`${base(aurora.id)}/tasks/archive`, 'reused-key', { tasks: [{ taskId: task.id, expectedRevision: 1 }] });
    const sameKeyOther = await api.post(`${base(aurora.id)}/tasks/archive`, 'reused-key', { tasks: [{ taskId: task.id, expectedRevision: 5 }] });
    const foreignTask = await api.post(`${base(aurora.id)}/tasks/archive`, nextKey(), { tasks: [{ taskId: strangerTask.id, expectedRevision: 1 }] });
    const foreignRestore = await api.post(`${base(aurora.id)}/tasks/restore`, nextKey(), { taskIds: [strangerTask.id] });
    const foreignWorkspace = await api.post(`${base(stranger.workspaceId)}/tasks/archive`, nextKey(), { tasks: [{ taskId: strangerTask.id, expectedRevision: 1 }] });
    const foreignList = await api.get(`${base(stranger.workspaceId)}/archived-tasks`);

    expect(first.status).toBe(200);
    expect(stale.status).toBe(409);
    expect((await errorOf(stale)).details).toEqual({ reason: 'revision' });
    expect(sameKeyOther.status).toBe(409);
    expect((await errorOf(sameKeyOther)).details).toEqual({ reason: 'idempotency' });
    expect([foreignTask.status, foreignRestore.status, foreignWorkspace.status, foreignList.status]).toEqual([404, 404, 404, 404]);
    expect((await errorOf(foreignTask)).details).toEqual({ resource: 'task' });
    expect((await errorOf(foreignRestore)).details).toEqual({ resource: 'task' });
    expect((await errorOf(foreignWorkspace)).details).toEqual({ resource: 'workspace' });
  });

  it('[api:archived] 422 with the core’s codes: task_archived, not_archived, parent_still_archived, duplicate_task and the two cursor ones', async () => {
    const listId = await freshList('List of the 422');
    const mother = await createTask(listId, 'Parent');
    const child = await createTask(listId, 'Child', mother.id);
    const active = await createTask(listId, 'Active one');
    expect((await api.post(`${base(aurora.id)}/tasks/archive`, nextKey(), { tasks: [{ taskId: mother.id, expectedRevision: 1 }] })).status).toBe(200);

    const archivedAgain = await api.post(`${base(aurora.id)}/tasks/archive`, nextKey(), { tasks: [{ taskId: active.id, expectedRevision: 1 }, { taskId: mother.id, expectedRevision: 1 }] });
    const notArchived = await api.post(`${base(aurora.id)}/tasks/restore`, nextKey(), { taskIds: [active.id] });
    const stillArchived = await api.post(`${base(aurora.id)}/tasks/restore`, nextKey(), { taskIds: [child.id] });
    const duplicated = await api.post(`${base(aurora.id)}/tasks/archive`, nextKey(), { tasks: [{ taskId: active.id, expectedRevision: 1 }, { taskId: active.id, expectedRevision: 2 }] });
    const page = await archivedPage('?limit=1&q=m');
    const mismatch = await api.get(`${base(aurora.id)}/archived-tasks?q=other&cursor=${encodeURIComponent(page.nextCursor ?? 'x')}`);
    const invalid = await api.get(`${base(aurora.id)}/archived-tasks?cursor=this-is-not-a-cursor`);
    const nul = await api.get(`${base(aurora.id)}/archived-tasks?q=${encodeURIComponent('a\u0000b')}`);

    const issues = async (response: Response) => {
      expect(response.status).toBe(422);
      return (await errorOf(response)).details?.issues;
    };
    expect(await issues(archivedAgain)).toEqual([{ path: ['tasks', 1, 'taskId'], code: 'task_archived' }]);
    expect(await issues(notArchived)).toEqual([{ path: ['taskIds', 0], code: 'not_archived' }]);
    expect(await issues(stillArchived)).toEqual([{ path: ['taskIds', 0], code: 'parent_still_archived' }]);
    expect(await issues(duplicated)).toEqual([{ path: ['tasks', 1, 'taskId'], code: 'duplicate_task' }]);
    expect(await issues(mismatch)).toEqual([{ path: ['cursor'], code: 'cursor_query_mismatch' }]);
    expect(await issues(invalid)).toEqual([{ path: ['cursor'], code: 'invalid_cursor' }]);
    expect(await issues(nul)).toEqual([{ path: ['q'], code: 'invalid_character' }]);
    expect(await readTask(active.id)).toMatchObject({ archivedAt: null, revision: 1 });
  });
});
