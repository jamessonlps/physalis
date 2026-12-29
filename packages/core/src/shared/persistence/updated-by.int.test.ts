import type { TaskChanges, TaskOutput } from '@physalis/contracts';
import { items } from '@physalis/db';
import {
  createCoreFixture,
  createUserActor,
  endSession,
  grantAgentSession,
  insertTaskRow,
  openTestDb,
  setTaskPosition,
  type AgentGrant,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { POSITION_MAX_LENGTH } from '../domain/position.ts';
import type { ApiCore } from '../../api-core.ts';
import { createCore } from '../../create-core.ts';

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;
let agent: AgentGrant['ctx'];
let agentSessionId: string;
let colleague: { workspaceId: string; actorId: string };

const TODAY = '2026-11-10';

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of whoever changed');
  const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
  agent = grant.ctx;
  agentSessionId = grant.sessionId;
  const { actor } = await createUserActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Coworker' });
  colleague = { workspaceId: fx.workspaceId, actorId: actor.id };
});

type Ctx = typeof fx.ctx | typeof agent;

async function create(ctx: Ctx, title: string, extra: { parentTaskId?: string; dueDate?: string; statusId?: string } = {}): Promise<TaskOutput> {
  const { response } = await core.createTask(ctx, { listId: fx.listId, title, ...extra }, randomUUID());
  return core.getTask(fx.ctx, response.id);
}

async function edit(ctx: Ctx, task: TaskOutput, changes: TaskChanges): Promise<void> {
  const current = await core.getTask(fx.ctx, task.id);
  await core.updateTask(ctx, { taskId: task.id, expectedRevision: current.revision, changes }, randomUUID());
}

async function updatedByEverywhere(task: TaskOutput, parentId?: string) {
  const byRef = await core.getTask(fx.ctx, task.ref);
  const page = await core.listTasks(fx.ctx, { listId: fx.listId, filters: { showClosed: true }, limit: 100 });
  const subtasks = parentId === undefined ? [] : (await core.listSubtasks(fx.ctx, parentId)).items;
  const work = await core.getMyWork(fx.ctx, TODAY, '2026-11-08');
  const found = await core.searchTasks(fx.ctx, { q: task.title });
  const pick = (rows: readonly { id: string; updatedByActorId: string | null }[]) => rows.find((row) => row.id === task.id)?.updatedByActorId;
  return {
    task: byRef.updatedByActorId,
    list: pick(page.items),
    subtasks: pick(subtasks),
    myWork: pick([...work.overdue.items, ...work.week.items]),
    search: pick(found.items),
  };
}

describe('[core:last-changed-by] creation', () => {
  it('[core:last-changed-by] the task created by the person has the person as the last changer, on the task, on the list, in "My work" and in the search', async () => {
    const task = await create(fx.ctx, 'Zephyr created by the person', { dueDate: '2026-11-01' });

    expect(task.updatedByActorId).toBe(fx.actorId);
    expect(await updatedByEverywhere(task)).toEqual({ task: fx.actorId, list: fx.actorId, subtasks: undefined, myWork: fx.actorId, search: fx.actorId });
  });

  it('[core:last-changed-by] the task created by an agent has the agent, and the subtask shows up with it in the parent subtasks', async () => {
    const parent = await create(fx.ctx, 'Parent of the person');
    const sub = await create(agent, 'Zephyr subtask from the agent', { parentTaskId: parent.id });

    expect(sub.updatedByActorId).toBe(fx.agentActorId);
    expect(sub.authorActorId).toBe(fx.agentActorId);
    expect((await updatedByEverywhere(sub, parent.id)).subtasks).toBe(fx.agentActorId);
    expect(parent.updatedByActorId).toBe(fx.actorId);
  });

  it('[core:last-changed-by] the creation response read again and the repeat by the key give the same actor', async () => {
    const key = randomUUID();
    const first = await core.createTask(agent, { listId: fx.listId, title: 'Repeated' }, key);
    const again = await core.createTask(agent, { listId: fx.listId, title: 'Repeated' }, key);

    expect(again.replayed).toBe(true);
    expect((await core.getTask(fx.ctx, first.response.id)).updatedByActorId).toBe(fx.agentActorId);
    expect((await core.getTask(fx.ctx, again.response.id)).updatedByActorId).toBe(fx.agentActorId);
  });
});

describe('[core:last-changed-by] edit', () => {
  it('[core:last-changed-by] the edit by an agent changes who last changed it and leaves the author as it was, in all reads', async () => {
    const task = await create(fx.ctx, 'Zephyr edited by the agent', { dueDate: '2026-11-01' });

    await edit(agent, task, { priority: 'high' });

    const after = await core.getTask(fx.ctx, task.id);
    expect(after.authorActorId).toBe(fx.actorId);
    expect(after.updatedByActorId).toBe(fx.agentActorId);
    expect(await updatedByEverywhere(task)).toEqual({
      task: fx.agentActorId,
      list: fx.agentActorId,
      subtasks: undefined,
      myWork: fx.agentActorId,
      search: fx.agentActorId,
    });
  });

  it('[core:last-changed-by] the subtask edited by the agent shows up with it in the parent subtasks, and the parent stays with the person', async () => {
    const parent = await create(fx.ctx, 'Parent of the subtask');
    const sub = await create(fx.ctx, 'Zephyr subtask edited', { parentTaskId: parent.id });

    await edit(agent, sub, { priority: 'urgent' });

    expect((await updatedByEverywhere(sub, parent.id)).subtasks).toBe(fx.agentActorId);
    expect((await core.getTask(fx.ctx, parent.id)).updatedByActorId).toBe(fx.actorId);
  });

  it('[core:last-changed-by] an edit by another person switches to them, and the next one from the agent switches back, always the one of the current revision', async () => {
    const task = await create(fx.ctx, 'Zephyr with many hands');

    await edit(colleague, task, { title: 'Zephyr with many hands 2' });
    expect((await core.getTask(fx.ctx, task.id)).updatedByActorId).toBe(colleague.actorId);
    await edit(agent, task, { priority: 'urgent' });
    expect((await core.getTask(fx.ctx, task.id)).updatedByActorId).toBe(fx.agentActorId);
    await edit(fx.ctx, task, { estimateMinutes: 30 });

    const final = await core.getTask(fx.ctx, task.id);
    expect(final).toMatchObject({ revision: 4, updatedByActorId: fx.actorId, authorActorId: fx.actorId });
  });

  it('[core:last-changed-by] an edit with no real change does not raise the revision nor change who last changed it', async () => {
    const task = await create(fx.ctx, 'No effect');

    await edit(agent, task, { title: 'No effect' });

    expect(await core.getTask(fx.ctx, task.id)).toMatchObject({ revision: 1, updatedByActorId: fx.actorId });
  });
});

describe('[core:last-changed-by] reordering', () => {
  it('[core:last-changed-by] dropping the task where it already is does not change the revision nor who last changed it', async () => {
    const a = await create(fx.ctx, 'A');
    const b = await create(fx.ctx, 'B');
    await edit(agent, b, { priority: 'high' });
    const current = await core.getTask(fx.ctx, b.id);

    const { response } = await core.reorderTask(fx.ctx, { taskId: b.id, expectedRevision: current.revision, beforeTaskId: a.id, afterTaskId: null }, randomUUID());

    expect(response.revision).toBe(current.revision);
    expect((await core.getTask(fx.ctx, b.id)).updatedByActorId).toBe(fx.agentActorId);
  });

  it('[core:last-changed-by] moving the task, which changes the revision, makes it the one of the person who moved it', async () => {
    const task = await create(agent, 'Moved one');
    expect(task.updatedByActorId).toBe(fx.agentActorId);

    const { response } = await core.reorderTask(
      colleague,
      { taskId: task.id, expectedRevision: task.revision, statusId: fx.statusIds.active, beforeTaskId: null, afterTaskId: null },
      randomUUID(),
    );

    expect(response.revision).toBe(task.revision + 1);
    expect(await core.getTask(fx.ctx, task.id)).toMatchObject({ revision: task.revision + 1, updatedByActorId: colleague.actorId });
  });

  it('[core:last-changed-by] the rebalancing of the siblings changes the positions and does not change who last changed any of them', async () => {
    const a = await create(agent, 'A');
    const b = await create(agent, 'B');
    const c = await create(agent, 'C');
    const d = await create(fx.ctx, 'D');
    const long = `a0${'V'.repeat(POSITION_MAX_LENGTH - 2)}`;
    await setTaskPosition(testDb.db, b.id, long);
    await setTaskPosition(testDb.db, c.id, `${long}1`);

    await core.reorderTask(colleague, { taskId: d.id, expectedRevision: d.revision, beforeTaskId: b.id, afterTaskId: c.id }, randomUUID());

    const states = await Promise.all([a, b, c, d].map((task) => core.getTask(fx.ctx, task.id)));
    expect(states.map((state) => state.updatedByActorId)).toEqual([fx.agentActorId, fx.agentActorId, fx.agentActorId, colleague.actorId]);
    expect(states.map((state) => state.revision)).toEqual([1, 1, 1, 2]);
    expect(states[1]?.position).not.toBe(long);
  });
});

describe('[core:last-changed-by] undo', () => {
  it('[core:last-changed-by] the session undo makes the person the last changer, on the archived one and on the restored one', async () => {
    const original = await create(fx.ctx, 'From the person');
    const created = await create(agent, 'Created in the session');
    await edit(agent, original, { priority: 'urgent' });
    expect((await core.getTask(fx.ctx, original.id)).updatedByActorId).toBe(fx.agentActorId);
    await endSession(core, fx.ctx, agentSessionId);

    await core.undoAgentSession(colleague, agentSessionId, randomUUID());

    const archived = await core.getTask(fx.ctx, created.id);
    const restored = await core.getTask(fx.ctx, original.id);
    expect(archived.archivedAt).not.toBeNull();
    expect(archived.updatedByActorId).toBe(colleague.actorId);
    expect(restored).toMatchObject({ priority: null, updatedByActorId: colleague.actorId });
  });
});

describe('[core:last-changed-by] row without activity', () => {
  it('[core:last-changed-by] the task written directly in the database, without activity, has null in all reads', async () => {
    const { item } = await insertTaskRow(testDb.db, {
      workspaceId: fx.workspaceId,
      listId: fx.listId,
      statusId: fx.statusIds.notStarted,
      authorActorId: fx.actorId,
      title: 'Saved directly',
      ref: 'TASK-9001',
      dueDate: '2026-11-01',
    });

    const task = await core.getTask(fx.ctx, item.id);
    const page = await core.listTasks(fx.ctx, { listId: fx.listId, limit: 100 });
    const work = await core.getMyWork(fx.ctx, TODAY, '2026-11-08');

    expect(task.updatedByActorId).toBeNull();
    expect(page.items.find((row) => row.id === item.id)?.updatedByActorId).toBeNull();
    expect(work.overdue.items.find((row) => row.id === item.id)?.updatedByActorId).toBeNull();
  });

  it('[core:last-changed-by] the revision that rose without activity (directly in the database) does not inherit the actor of the previous revision: it goes back to null', async () => {
    const task = await create(agent, 'Review without activity');
    await testDb.db.update(items).set({ revision: sql`${items.revision} + 1` }).where(eq(items.id, task.id));

    const after = await core.getTask(fx.ctx, task.id);

    expect(after.revision).toBe(task.revision + 1);
    expect(after.updatedByActorId).toBeNull();
  });
});
