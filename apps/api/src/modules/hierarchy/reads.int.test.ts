import { HierarchyOutput, TaskOutput } from '@physalis/contracts';
import { createCore } from '@physalis/core';
import { openTestDb, seedSynthetic, TEST_USER_PASSWORD, type SeededWorkspace, type TestDb } from '@physalis/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClient, createContractApp, loginOverHttp, type ContractClient } from '../../../test-kit/contract-kit.ts';
import { movableClock } from '../../../test-kit/fake-core.ts';

const clock = movableClock(new Date('2026-11-06T12:00:00.000Z'));

let testDb: TestDb;
let api: ContractClient;
let aurora: SeededWorkspace;
let breeze: SeededWorkspace;

beforeAll(async () => {
  testDb = await openTestDb();
  const app = createContractApp(createCore(testDb.db), clock);
  api = createClient(app, await loginOverHttp(app, 'dev@physalis.local', TEST_USER_PASSWORD));
  [aurora, breeze] = (await seedSynthetic(testDb)).workspaces;
});

afterAll(async () => {
  await testDb.dispose();
});

const base = (workspace: { id: string }) => `/workspaces/${workspace.id}`;

let requestCount = 0;
const nextKey = () => `read-${String((requestCount += 1))}`;

async function edit(workspace: SeededWorkspace, task: TaskOutput, changes: Record<string, unknown>): Promise<TaskOutput> {
  const response = await api.patch(`${base(workspace)}/tasks/${task.id}`, nextKey(), { expectedRevision: task.revision, changes });
  expect(response.status).toBe(200);
  return TaskOutput.parse(await response.json());
}

describe('[api:hierarchy] spaces, folders and lists', () => {
  it('[api:hierarchy] returns only the route’s workspace, with each level, the statuses per group and the count of open top-level tasks', async () => {
    const response = await api.get(`${base(breeze)}/hierarchy`);

    expect(response.status).toBe(200);
    const tree = HierarchyOutput.parse(await response.json());
    expect(tree.spaces.map((space) => space.id)).toEqual(breeze.spaceIds);
    const [first, second] = tree.spaces;
    const [backlog, sprint, routine] = breeze.lists;
    expect(first?.lists.map((list) => [list.id, list.name, list.openCount])).toEqual([[backlog?.id, 'Backlog', 1]]);
    expect(first?.folders.map((folder) => [folder.id, folder.lists.map((list) => [list.id, list.name, list.openCount])])).toEqual([
      [breeze.folderId, [[sprint?.id, 'Current sprint', 0]]],
    ]);
    expect(second?.lists.map((list) => [list.id, list.name, list.openCount])).toEqual([[routine?.id, 'Routine', 1]]);
    expect(second?.folders).toEqual([]);
    expect(first?.lists[0]?.statuses.map((status) => [status.id, status.group])).toEqual([
      [backlog?.statusIds.notStarted, 'not_started'],
      [backlog?.statusIds.active, 'active'],
      [backlog?.statusIds.closed, 'closed'],
    ]);
    expect(JSON.stringify(tree)).not.toContain(aurora.id);
  });

  it('[api:hierarchy] closing a task through PATCH removes it from the open count, and a subtask never counts', async () => {
    const [backlog] = breeze.lists;
    const task = TaskOutput.parse(await (await api.get(`${base(breeze)}/tasks/${breeze.tasks[0]?.id ?? ''}`)).json());

    await edit(breeze, task, { statusId: backlog?.statusIds.closed });

    const tree = HierarchyOutput.parse(await (await api.get(`${base(breeze)}/hierarchy`)).json());
    expect(tree.spaces[0]?.lists[0]?.openCount).toBe(0);
    expect(tree.spaces[1]?.lists[0]?.openCount).toBe(1);
  });
});
