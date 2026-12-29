import { activity, tasks } from '@physalis/db';
import {
  createCoreFixture,
  createList,
  createTaskViaCore,
  domainErrorOf,
  grantAgentSession,
  openTestDb,
  sessionUsage,
  taskState,
  type AgentGrant,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, desc, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore as Core } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';

let testDb: TestDb;
let core: Core;
let fx: CoreFixture;
let grant: AgentGrant;

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace for subtasks from the agent');
  grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
});

const key = () => randomUUID();
const newTask = (title: string, listId = fx.listId) => createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId, title });
const used = async () => (await sessionUsage(testDb.db, grant.sessionId)).used.update_task;
const setParent = (taskId: string, revision: number, parentTaskId: string | null, idempotencyKey = key()) =>
  core.agentSetTaskParent(grant.ctx, taskId, { expectedRevision: revision, parentTaskId }, idempotencyKey);
const parentOf = async (taskId: string) => (await testDb.db.select({ parent: tasks.parentTaskId }).from(tasks).where(eq(tasks.itemId, taskId)))[0]?.parent;

describe('[core:agent-subtask-same-list] the agent\'s set_task_parent', () => {
  it('[core:agent-subtask-same-list] becomes a subtask of the same list and goes back to top level: only the task\'s own revision goes up, the activity carries the session and the quota is the update_task\'s', async () => {
    const mother = await newTask('Parent');
    const child = await newTask('Child');

    const down = await setParent(child.id, 1, mother.id);

    expect(down.replayed).toBe(false);
    expect(down.response).toEqual({ id: child.id, ref: child.ref, revision: 2, parentTaskId: mother.id, parentRef: mother.ref });
    expect(await parentOf(child.id)).toBe(mother.id);
    expect((await taskState(testDb.db, fx.workspaceId, mother.id)).revision).toBe(1);
    const [entry] = await testDb.db
      .select({ before: activity.before, after: activity.after, revision: activity.revision, sessionId: activity.sessionId, actorId: activity.actorId })
      .from(activity)
      .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.itemId, child.id), eq(activity.operation, 'set_task_parent')))
      .orderBy(desc(activity.createdAt));
    expect(entry).toMatchObject({ before: { parentTaskId: null }, after: { parentTaskId: mother.id }, revision: 2, sessionId: grant.sessionId, actorId: fx.agentActorId });
    expect(await used()).toBe(1);

    const up = await setParent(child.id, 2, null);
    expect(up.response).toEqual({ id: child.id, ref: child.ref, revision: 3, parentTaskId: null, parentRef: null });
    expect(await parentOf(child.id)).toBeNull();
    expect(await used()).toBe(2);
  });

  it('[core:agent-subtask-same-list] a parent from another list is validation parent_outside_list, writing nothing and not debiting the quota', async () => {
    const otherList = (await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId })).list.id;
    const child = await newTask('Child');
    const stranger = await newTask('From another list', otherList);

    expect(await domainErrorOf(setParent(child.id, 1, stranger.id))).toEqual({ kind: 'validation', issues: [{ path: ['parentTaskId'], code: 'parent_outside_list' }] });

    expect(await parentOf(child.id)).toBeNull();
    expect((await taskState(testDb.db, fx.workspaceId, child.id)).revision).toBe(1);
    expect(await used()).toBe(0);
  });

  it('[core:agent-subtask-same-list] cycles and nesting are refused: the task as its own parent, a parent that is already a subtask, a task with subtasks becoming a subtask of its own child', async () => {
    const mother = await newTask('Parent');
    const child = await newTask('Child');
    const grandchild = await newTask('Grandchild');
    await setParent(child.id, 1, mother.id);

    expect(await domainErrorOf(setParent(grandchild.id, 1, grandchild.id))).toEqual({ kind: 'validation', issues: [{ path: ['parentTaskId'], code: 'parent_is_self' }] });
    expect(await domainErrorOf(setParent(grandchild.id, 1, child.id))).toEqual({ kind: 'validation', issues: [{ path: ['parentTaskId'], code: 'parent_is_subtask' }] });
    expect(await domainErrorOf(setParent(mother.id, 1, child.id))).toEqual({ kind: 'validation', issues: [{ path: ['parentTaskId'], code: 'parent_is_subtask' }] });
    const other = await newTask('Other');
    expect(await domainErrorOf(setParent(mother.id, 1, other.id))).toEqual({ kind: 'validation', issues: [{ path: ['parentTaskId'], code: 'task_has_subtasks' }] });
    expect(await domainErrorOf(setParent(other.id, 1, null))).toEqual({ kind: 'validation', issues: [{ path: ['parentTaskId'], code: 'already_root' }] });
    expect(await parentOf(mother.id)).toBeNull();
    expect(await used()).toBe(1);
  });

  it('[core:agent-subtask-same-list] a different revision, an archived or nonexistent parent, an archived task and the repetition with the same key', async () => {
    const mother = await newTask('Parent');
    const child = await newTask('Child');

    expect(await domainErrorOf(setParent(child.id, 7, mother.id))).toEqual({ kind: 'conflict', reason: 'revision' });
    expect(await domainErrorOf(setParent(child.id, 1, randomUUID()))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(await domainErrorOf(setParent(randomUUID(), 1, mother.id))).toEqual({ kind: 'not_found', resource: 'task' });
    await core.archiveTasks(fx.ctx, { tasks: [{ taskId: mother.id, expectedRevision: 1 }] }, key());
    expect(await domainErrorOf(setParent(child.id, 1, mother.id))).toEqual({ kind: 'validation', issues: [{ path: ['parentTaskId'], code: 'parent_archived' }] });
    const archivedTarget = await newTask('Archived one');
    await core.archiveTasks(fx.ctx, { tasks: [{ taskId: archivedTarget.id, expectedRevision: 1 }] }, key());
    const live = await newTask('Live parent');
    expect(await domainErrorOf(setParent(archivedTarget.id, 2, live.id))).toEqual({ kind: 'validation', issues: [{ path: ['taskId'], code: 'task_archived' }] });
    expect(await domainErrorOf(setParent(archivedTarget.id, 2, null))).toEqual({ kind: 'validation', issues: [{ path: ['taskId'], code: 'task_archived' }] });
    expect(await used()).toBe(0);

    const second = await newTask('Second parent');
    const idempotencyKey = key();
    const first = await setParent(child.id, 1, second.id, idempotencyKey);
    expect(await setParent(child.id, 1, second.id, idempotencyKey)).toEqual({ response: first.response, replayed: true });
    expect(await used()).toBe(1);
    expect(await domainErrorOf(setParent(second.id, 1, null, key()))).toEqual({ kind: 'validation', issues: [{ path: ['parentTaskId'], code: 'already_root' }] });
  });
});
