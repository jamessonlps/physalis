import { activity, itemTags, tags } from '@physalis/db';
import {
  createCoreFixture,
  createList,
  createTag,
  createTaskViaCore,
  domainErrorOf,
  grantAgentSession,
  openTestDb,
  sessionUsage,
  tagItem,
  taskState,
  type AgentGrant,
  type AgentGrantInput,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, asc, eq } from 'drizzle-orm';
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
  fx = await createCoreFixture(testDb.db, 'Workspace for tags from the agent');
});

async function open(input: Partial<AgentGrantInput> = {}) {
  grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId, ...input });
  return grant;
}

const key = () => randomUUID();

const newTask = (title = 'Task') => createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title });

const tagsOf = async (taskId: string) => (await core.listTaskTags(fx.ctx, taskId)).items;

const used = async () => (await sessionUsage(testDb.db, grant.sessionId)).used.update_task;

async function tagActivity(taskId: string) {
  return testDb.db
    .select({ operation: activity.operation, before: activity.before, after: activity.after, revision: activity.revision, sessionId: activity.sessionId, actorId: activity.actorId, traceId: activity.traceId })
    .from(activity)
    .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.itemId, taskId)))
    .orderBy(asc(activity.createdAt), asc(activity.id))
    .then((rows) => rows.filter((row) => row.operation === 'add_tag' || row.operation === 'remove_tag'));
}

describe('[core:agent-tags] the agent\'s set_task_tags', () => {
  it('[core:agent-tags] add and remove by name, case-insensitive: the existing one is reused, the new one is born gray, removing one that is not there is not an error, and the revision goes up by 1', async () => {
    await open();
    const target = await newTask();
    const old = await createTag(testDb.db, { workspaceId: fx.workspaceId, name: 'Old' });
    const backend = await createTag(testDb.db, { workspaceId: fx.workspaceId, name: 'Backend', color: 'blue' });
    await tagItem(testDb.db, { workspaceId: fx.workspaceId, itemId: target.id, tagId: old.id });

    const { response, replayed } = await core.agentSetTaskTags(
      { ...grant.ctx, traceId: 'a'.repeat(32) },
      target.id,
      { expectedRevision: 1, add: ['backend', 'New', 'new'], remove: ['OLD', 'never-had'] },
      key(),
    );

    expect(replayed).toBe(false);
    expect(response).toMatchObject({ id: target.id, ref: target.ref, revision: 2 });
    expect(response.tags.map((tag) => [tag.name, tag.color])).toEqual([
      ['Backend', 'blue'],
      ['New', 'gray'],
    ]);
    expect(response.tags[0]?.id).toBe(backend.id);
    expect(await tagsOf(target.id)).toEqual(response.tags);
    expect((await taskState(testDb.db, fx.workspaceId, target.id)).revision).toBe(2);
    const names = (await testDb.db.select({ name: tags.name }).from(tags).where(eq(tags.workspaceId, fx.workspaceId))).map((row) => row.name).sort();
    expect(names).toEqual(['Backend', 'New', 'Old']);

    const entries = await tagActivity(target.id);
    expect(entries.map((entry) => [entry.operation, entry.revision, entry.sessionId, entry.actorId])).toEqual([
      ['remove_tag', 2, grant.sessionId, fx.agentActorId],
      ['add_tag', 2, grant.sessionId, fx.agentActorId],
      ['add_tag', 2, grant.sessionId, fx.agentActorId],
    ]);
    expect(entries[0]?.before).toMatchObject({ name: 'Old' });
    expect(entries.every((entry) => entry.traceId === 'a'.repeat(32))).toBe(true);
    const created = await testDb.db
      .select({ sessionId: activity.sessionId, actorId: activity.actorId, itemId: activity.itemId })
      .from(activity)
      .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.operation, 'create_tag')));
    expect(created).toEqual([{ sessionId: grant.sessionId, actorId: fx.agentActorId, itemId: null }]);
    expect(await used()).toBe(1);
  });

  it('[core:agent-tags] a request with no change also claims its key, the repeat with the same key does not, and without tasks:write it is forbidden without writing anything', async () => {
    await open();
    const target = await newTask();
    const tag = await createTag(testDb.db, { workspaceId: fx.workspaceId, name: 'Pinned' });
    await tagItem(testDb.db, { workspaceId: fx.workspaceId, itemId: target.id, tagId: tag.id });

    const idempotencyKey = key();
    const noChange = await core.agentSetTaskTags(grant.ctx, target.id, { expectedRevision: 1, add: ['pinned'], remove: ['another'] }, idempotencyKey);
    expect(noChange.response.revision).toBe(1);
    expect(await tagActivity(target.id)).toEqual([]);
    expect((await taskState(testDb.db, fx.workspaceId, target.id)).revision).toBe(1);
    expect(await used()).toBe(1);

    const again = await core.agentSetTaskTags(grant.ctx, target.id, { expectedRevision: 1, add: ['pinned'], remove: ['another'] }, idempotencyKey);
    expect(again).toEqual({ response: noChange.response, replayed: true });
    expect(await used()).toBe(1);
    const other = await domainErrorOf(core.agentSetTaskTags(grant.ctx, target.id, { expectedRevision: 1, add: ['x'] }, idempotencyKey));
    expect(other).toEqual({ kind: 'conflict', reason: 'idempotency' });

    await core.agentSetTaskTags(grant.ctx, target.id, { expectedRevision: 1, remove: ['x'] }, key());
    expect(await used()).toBe(2);
    await open({ scopes: ['docs:write'] });
    const refused = await domainErrorOf(core.agentSetTaskTags(grant.ctx, target.id, { expectedRevision: 1, add: ['new'] }, key()));
    expect(refused).toEqual({ kind: 'forbidden', scope: 'tasks:write' });
    expect(await used()).toBe(2);
    expect((await testDb.db.select({ name: tags.name }).from(tags).where(eq(tags.workspaceId, fx.workspaceId))).map((row) => row.name)).toEqual(['Pinned']);
  });

  it('[core:agent-tags] a different revision is conflict revision, writing nothing and not debiting; an archived, deleted or unknown task is refused; a name repeated on both sides is validation', async () => {
    await open();
    const target = await newTask();
    const stale = await domainErrorOf(core.agentSetTaskTags(grant.ctx, target.id, { expectedRevision: 5, add: ['new'] }, key()));
    expect(stale).toEqual({ kind: 'conflict', reason: 'revision' });
    expect((await testDb.db.select({ id: tags.id }).from(tags).where(eq(tags.workspaceId, fx.workspaceId)))).toEqual([]);
    expect(await used()).toBe(0);

    const overlap = await domainErrorOf(core.agentSetTaskTags(grant.ctx, target.id, { expectedRevision: 1, add: ['a'], remove: ['A'] }, key()));
    expect(overlap).toEqual({ kind: 'validation', issues: [{ path: ['remove', 0], code: 'tag_in_add_and_remove' }] });

    const missing = await domainErrorOf(core.agentSetTaskTags(grant.ctx, randomUUID(), { expectedRevision: 1, add: ['a'] }, key()));
    expect(missing).toEqual({ kind: 'not_found', resource: 'task' });

    await core.archiveTasks(fx.ctx, { tasks: [{ taskId: target.id, expectedRevision: 1 }] }, key());
    const archived = await domainErrorOf(core.agentSetTaskTags(grant.ctx, target.id, { expectedRevision: 2, add: ['a'] }, key()));
    expect(archived).toEqual({ kind: 'validation', issues: [{ path: ['taskId'], code: 'task_archived' }] });
    expect(await used()).toBe(0);
  });

  it('[core:agent-tags] only the task\'s own revision goes up, and two consecutive calls use the returned revision', async () => {
    await open();
    const target = await newTask();
    const first = await core.agentSetTaskTags(grant.ctx, target.id, { expectedRevision: 1, add: ['one'] }, key());
    const second = await core.agentSetTaskTags(grant.ctx, target.id, { expectedRevision: first.response.revision, add: ['two'], remove: ['one'] }, key());
    expect(second.response).toMatchObject({ revision: 3 });
    expect(second.response.tags.map((tag) => tag.name)).toEqual(['two']);
    expect((await testDb.db.select({ tagId: itemTags.tagId }).from(itemTags).where(eq(itemTags.itemId, target.id))).length).toBe(1);
  });
});

describe('[core:agent-tags] token scope and "Local only" on the four content writes', () => {
  function writes(ctx: AgentGrant['ctx'], taskId: string) {
    return {
      tags: () => core.agentSetTaskTags(ctx, taskId, { expectedRevision: 1, add: ['x'] }, key()),
      fields: () => core.agentSetTaskFields(ctx, taskId, { expectedRevision: 1, values: [{ fieldId: randomUUID(), value: 'x' }] }, key()),
      checklist: () => core.agentUpdateChecklist(ctx, taskId, { expectedRevision: 1, ops: [{ op: 'create_checklist', name: 'x' }] }, key()),
      parent: () => core.agentSetTaskParent(ctx, taskId, { expectedRevision: 1, parentTaskId: null }, key()),
    };
  }

  it('[core:agent-tags] token with the root in another list: the not_found of a task that does not exist on all four, without debiting the quota', async () => {
    const other = (await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId })).list.id;
    const target = await newTask();
    const narrow = await open({ root: { kind: 'list', id: other } });
    for (const write of Object.values(writes(narrow.ctx, target.id))) expect(await domainErrorOf(write())).toEqual({ kind: 'not_found', resource: 'task' });
    expect((await sessionUsage(testDb.db, narrow.sessionId)).used.update_task).toBe(0);
  });

  it('[core:agent-tags] a "Local only" space: forbidden on all four, even with a token on the whole workspace', async () => {
    await open();
    const target = await newTask();
    await core.setSpaceAiPolicy(fx.ctx, fx.spaceId, { aiPolicy: 'local_only' }, key());
    for (const write of Object.values(writes(grant.ctx, target.id))) expect(await domainErrorOf(write())).toEqual({ kind: 'forbidden' });
    expect(await used()).toBe(0);
  });
});
