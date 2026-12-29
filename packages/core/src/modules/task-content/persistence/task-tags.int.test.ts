import { activity, itemTags, items, tags } from '@physalis/db';
import {
  archiveTask,
  createCoreFixture,
  grantAgentSession,
  createTag as insertTag,
  createTaskViaCore,
  deleteTask,
  holdLock,
  idempotencyEntries,
  openTestDb,
  taskState,
  tagItem,
  waitFor,
  waitingSessions,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, asc, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parseContext } from '../../../shared/domain/index.ts';
import type { ApiCore } from '../../../api-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { createCore } from '../../../create-core.ts';
import { applyTaskTags } from './task-tags.ts';
import { inTransaction, PersistenceError } from '../../../shared/persistence/index.ts';

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace for applying tags');
});

async function domainErrorOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should refuse');
}

const key = () => randomUUID();

async function task(title = 'Task', overrides: Record<string, unknown> = {}) {
  return createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title, ...overrides });
}

async function tag(name: string, color: 'blue' | 'red' | 'gray' = 'blue') {
  return (await core.createTag(fx.ctx, { name, color }, key())).response;
}

async function taskActivity(taskId: string) {
  return testDb.db
    .select({ operation: activity.operation, before: activity.before, after: activity.after, revision: activity.revision, actorId: activity.actorId, itemId: activity.itemId })
    .from(activity)
    .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.itemId, taskId)))
    .orderBy(asc(activity.createdAt), asc(activity.id));
}

const appliedRows = async (taskId: string) =>
  testDb.db
    .select({ tagId: itemTags.tagId, position: itemTags.position })
    .from(itemTags)
    .where(and(eq(itemTags.workspaceId, fx.workspaceId), eq(itemTags.itemId, taskId)))
    .orderBy(asc(itemTags.position), asc(itemTags.tagId));

const withoutCreate = (rows: Awaited<ReturnType<typeof taskActivity>>) => rows.filter((row) => row.operation !== 'create_task');

describe('[core:apply-tags] applying a set of tags to the task', () => {
  it('[core:apply-tags] applies in the received order, one add_tag activity per tag with a null revision, and the task\'s revision does not change', async () => {
    const target = await task();
    const [a, b, c] = [await tag('a'), await tag('b'), await tag('c')];
    const before = await taskState(testDb.db, fx.workspaceId, target.id);

    const result = await core.setTaskTags({ ...fx.ctx, traceId: '4bf92f3577b34da6a3ce929d0e0e4736' }, target.id, { tagIds: [c.id, a.id, b.id] }, key());

    expect(result).toEqual({ response: { id: target.id, ref: target.ref, tagIds: [c.id, a.id, b.id] }, replayed: false });
    expect(await appliedRows(target.id)).toEqual([
      { tagId: c.id, position: 0 },
      { tagId: a.id, position: 1 },
      { tagId: b.id, position: 2 },
    ]);
    expect(withoutCreate(await taskActivity(target.id))).toEqual([
      { operation: 'add_tag', before: null, after: { tagId: c.id, name: 'c' }, revision: null, actorId: fx.actorId, itemId: target.id },
      { operation: 'add_tag', before: null, after: { tagId: a.id, name: 'a' }, revision: null, actorId: fx.actorId, itemId: target.id },
      { operation: 'add_tag', before: null, after: { tagId: b.id, name: 'b' }, revision: null, actorId: fx.actorId, itemId: target.id },
    ]);
    expect(await taskState(testDb.db, fx.workspaceId, target.id)).toEqual(before);
    expect((await core.getTask(fx.ctx, target.id)).revision).toBe(target.revision);
    expect((await core.listTaskTags(fx.ctx, target.id)).items.map((item) => item.name)).toEqual(['c', 'a', 'b']);
  });

  it('[core:apply-tags] changing the set writes only what changes: removes with remove_tag, adds with add_tag, and rewrites the positions of the ones that stay', async () => {
    const target = await task();
    const [a, b, c, d] = [await tag('a'), await tag('b'), await tag('c'), await tag('d')];
    await core.setTaskTags(fx.ctx, target.id, { tagIds: [a.id, b.id, c.id] }, key());
    const created = (await taskActivity(target.id)).length;

    await core.setTaskTags(fx.ctx, target.id, { tagIds: [c.id, d.id, a.id] }, key());

    expect((await taskActivity(target.id)).slice(created)).toEqual([
      { operation: 'remove_tag', before: { tagId: b.id, name: 'b' }, after: null, revision: null, actorId: fx.actorId, itemId: target.id },
      { operation: 'add_tag', before: null, after: { tagId: d.id, name: 'd' }, revision: null, actorId: fx.actorId, itemId: target.id },
    ]);
    expect(await appliedRows(target.id)).toEqual([
      { tagId: c.id, position: 0 },
      { tagId: d.id, position: 1 },
      { tagId: a.id, position: 2 },
    ]);
  });

  it('[core:apply-tags] removing one from the middle renumbers the ones that stay, and emptying the set removes them all', async () => {
    const target = await task();
    const [a, b, c] = [await tag('a'), await tag('b'), await tag('c')];
    await core.setTaskTags(fx.ctx, target.id, { tagIds: [a.id, b.id, c.id] }, key());

    await core.setTaskTags(fx.ctx, target.id, { tagIds: [a.id, c.id] }, key());
    expect(await appliedRows(target.id)).toEqual([
      { tagId: a.id, position: 0 },
      { tagId: c.id, position: 1 },
    ]);
    await core.setTaskTags(fx.ctx, target.id, { tagIds: [] }, key());

    expect(await appliedRows(target.id)).toEqual([]);
    expect((await taskActivity(target.id)).filter((row) => row.operation === 'remove_tag')).toHaveLength(3);
  });

  it('[core:apply-tags] the same set in the same order writes nothing (only the stored response); only a swapped order rewrites the position, with no activity', async () => {
    const target = await task();
    const [a, b] = [await tag('a'), await tag('b')];
    await core.setTaskTags(fx.ctx, target.id, { tagIds: [a.id, b.id] }, key());
    const activityBefore = await taskActivity(target.id);

    const same = await core.setTaskTags(fx.ctx, target.id, { tagIds: [a.id, b.id] }, 'same');
    expect(same.replayed).toBe(false);
    expect(await taskActivity(target.id)).toEqual(activityBefore);
    expect((await idempotencyEntries(testDb.db, fx.workspaceId)).some((entry) => entry.key === 'same')).toBe(true);

    await core.setTaskTags(fx.ctx, target.id, { tagIds: [b.id, a.id] }, key());
    expect(await taskActivity(target.id)).toEqual(activityBefore);
    expect(await appliedRows(target.id)).toEqual([
      { tagId: b.id, position: 0 },
      { tagId: a.id, position: 1 },
    ]);
  });

  it('[core:apply-tags] repeated ids count by their first occurrence', async () => {
    const target = await task();
    const [a, b] = [await tag('a'), await tag('b')];

    const result = await core.setTaskTags(fx.ctx, target.id, { tagIds: [b.id, a.id, b.id, a.id] }, key());

    expect(result.response.tagIds).toEqual([b.id, a.id]);
    expect((await taskActivity(target.id)).filter((row) => row.operation === 'add_tag')).toHaveLength(2);
  });

  it('[core:apply-tags] a tag that does not exist in the workspace is unknown_tag at its index, writing nothing (nor the others)', async () => {
    const target = await task();
    const real = await tag('real');
    const gone = randomUUID();
    const activityBefore = await taskActivity(target.id);
    const keysBefore = await idempotencyEntries(testDb.db, fx.workspaceId);

    const error = await domainErrorOf(core.setTaskTags(fx.ctx, target.id, { tagIds: [real.id, gone, randomUUID()] }, 'going-to-refuse'));

    expect(error).toEqual({ kind: 'validation', issues: [{ path: ['tagIds', 1], code: 'unknown_tag' }, { path: ['tagIds', 2], code: 'unknown_tag' }] });
    expect(await appliedRows(target.id)).toEqual([]);
    expect(await taskActivity(target.id)).toEqual(activityBefore);
    expect(await idempotencyEntries(testDb.db, fx.workspaceId)).toEqual(keysBefore);
    expect((await core.setTaskTags(fx.ctx, target.id, { tagIds: [real.id] }, 'going-to-refuse')).replayed).toBe(false);
  });

  it('[core:apply-tags] archived task is task_archived on taskId; deleted or nonexistent, not_found; a subtask can have a tag; an invalid id is validation', async () => {
    const parent = await task('Parent');
    const child = await task('Child', { parentTaskId: parent.id });
    const archived = await task('Archived one');
    const deleted = await task('Deleted one');
    const real = await tag('real');
    await archiveTask(testDb.db, archived.id);
    await deleteTask(testDb.db, deleted.id);

    expect(await domainErrorOf(core.setTaskTags(fx.ctx, archived.id, { tagIds: [real.id] }, key()))).toEqual({ kind: 'validation', issues: [{ path: ['taskId'], code: 'task_archived' }] });
    expect(await domainErrorOf(core.setTaskTags(fx.ctx, deleted.id, { tagIds: [real.id] }, key()))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(await domainErrorOf(core.setTaskTags(fx.ctx, randomUUID(), { tagIds: [] }, key()))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(await domainErrorOf(core.setTaskTags(fx.ctx, 'x', { tagIds: [] }, key()))).toMatchObject({ kind: 'validation', issues: [{ path: ['taskId'] }] });
    expect((await core.setTaskTags(fx.ctx, child.id, { tagIds: [real.id] }, key())).response.tagIds).toEqual([real.id]);
    expect(await appliedRows(archived.id)).toEqual([]);
  });

  it('[core:apply-tags] the task\'s history shows the tag in detail (added and removed), with no field changes', async () => {
    const target = await task();
    const a = await tag('backend');
    await core.setTaskTags(fx.ctx, target.id, { tagIds: [a.id] }, key());
    await core.setTaskTags(fx.ctx, target.id, { tagIds: [] }, key());

    const history = await core.listTaskActivity(fx.ctx, target.id, {});

    expect(history.items.map((entry) => [entry.operation, entry.revision, entry.changes, entry.detail])).toEqual([
      ['create_task', 1, [], null],
      ['add_tag', null, [], { kind: 'tag', tagId: a.id, name: 'backend' }],
      ['remove_tag', null, [], { kind: 'tag', tagId: a.id, name: 'backend' }],
    ]);
  });
});

describe('[core:read-task-tags] reading a task\'s tags', () => {
  it('[core:read-task-tags] returns the tags in the order applied, by id or by ref, with the current name and color', async () => {
    const target = await task();
    const a = await tag('a', 'red');
    const b = await tag('b', 'gray');
    await core.setTaskTags(fx.ctx, target.id, { tagIds: [b.id, a.id] }, key());
    await core.updateTag(fx.ctx, a.id, { name: 'renamed', color: 'blue' }, key());

    const byId = await core.listTaskTags(fx.ctx, target.id);
    const byRef = await core.listTaskTags(fx.ctx, target.ref);

    expect(byId.items).toEqual([b, { id: a.id, name: 'renamed', color: 'blue' }]);
    expect(byRef).toEqual(byId);
    expect((await core.listTaskTags(fx.ctx, (await task('No tag')).id)).items).toEqual([]);
  });

  it('[core:read-task-tags] the tiebreak by tag counts when the positions tie', async () => {
    const target = await task();
    const first = await insertTag(testDb.db, { workspaceId: fx.workspaceId, name: 'one' });
    const second = await insertTag(testDb.db, { workspaceId: fx.workspaceId, name: 'two' });
    await tagItem(testDb.db, { workspaceId: fx.workspaceId, itemId: target.id, tagId: second.id, position: 0 });
    await tagItem(testDb.db, { workspaceId: fx.workspaceId, itemId: target.id, tagId: first.id, position: 0 });

    const ordered = [first.id, second.id].sort();

    expect((await core.listTaskTags(fx.ctx, target.id)).items.map((item) => item.id)).toEqual(ordered);
  });

  it('[core:read-task-tags] an archived, deleted, nonexistent or other-workspace task is not_found; a malformed ref is validation', async () => {
    const archived = await task('Archived one');
    const deleted = await task('Deleted one');
    const other = await createCoreFixture(testDb.db, 'Another workspace');
    const theirs = await createTaskViaCore(testDb.db, { workspaceId: other.workspaceId, actorId: other.actorId, listId: other.listId, title: 'Theirs' });
    await archiveTask(testDb.db, archived.id);
    await deleteTask(testDb.db, deleted.id);
    const notFound = { kind: 'not_found', resource: 'task' };

    expect(await domainErrorOf(core.listTaskTags(fx.ctx, archived.id))).toEqual(notFound);
    expect(await domainErrorOf(core.listTaskTags(fx.ctx, deleted.ref))).toEqual(notFound);
    expect(await domainErrorOf(core.listTaskTags(fx.ctx, randomUUID()))).toEqual(notFound);
    expect(await domainErrorOf(core.listTaskTags(fx.ctx, theirs.id))).toEqual(notFound);
    expect(await domainErrorOf(core.listTaskTags(fx.ctx, 'not-a-ref'))).toMatchObject({ kind: 'validation' });
  });
});

describe('[core:filter-tag-other-workspace] tags do not cross workspaces', () => {
  it('[core:filter-tag-other-workspace] another workspace\'s tag matches nothing, cannot be applied, and reading the tags of its task is not_found', async () => {
    const other = await createCoreFixture(testDb.db, 'Another workspace');
    const theirTag = await insertTag(testDb.db, { workspaceId: other.workspaceId, name: 'theirs' });
    const theirTask = await createTaskViaCore(testDb.db, { workspaceId: other.workspaceId, actorId: other.actorId, listId: other.listId, title: 'Theirs' });
    await tagItem(testDb.db, { workspaceId: other.workspaceId, itemId: theirTask.id, tagId: theirTag.id });
    const mine = await task('Mine');

    const filtered = await core.listTasks(fx.ctx, { listId: fx.listId, filters: { tagIds: [theirTag.id] } });
    const error = await domainErrorOf(core.setTaskTags(fx.ctx, mine.id, { tagIds: [theirTag.id] }, key()));
    const read = await domainErrorOf(core.listTaskTags(fx.ctx, theirTask.id));
    const applyToTheirs = await domainErrorOf(core.setTaskTags(fx.ctx, theirTask.id, { tagIds: [] }, key()));

    expect(filtered).toMatchObject({ items: [], total: 0 });
    expect(error).toEqual({ kind: 'validation', issues: [{ path: ['tagIds', 0], code: 'unknown_tag' }] });
    expect(read).toEqual({ kind: 'not_found', resource: 'task' });
    expect(applyToTheirs).toEqual({ kind: 'not_found', resource: 'task' });
    expect(await appliedRows(mine.id)).toEqual([]);
    expect((await core.listTags(fx.ctx)).items).toEqual([]);
    expect((await core.listTags(other.ctx)).items).toEqual([{ id: theirTag.id, name: theirTag.name, color: theirTag.color, taskCount: 1 }]);
  });
});

describe('[core:tag-deleted-during-apply] applying and deleting the same tag at the same time', () => {
  it('[core:tag-deleted-during-apply] the deletion in progress makes whoever applies wait and, once confirmed, the requested tag becomes unknown_tag, with no database error', async () => {
    const target = await task();
    const doomed = await tag('ephemeral');
    const keeper = await tag('stays');
    const deleting = await holdLock(testDb.db, (tx) => tx.delete(tags).where(eq(tags.id, doomed.id)));
    const applying = domainErrorOf(core.setTaskTags(fx.ctx, target.id, { tagIds: [keeper.id, doomed.id] }, key()));
    await waitFor(async () => (await waitingSessions(testDb.pool, 'transactionid')) + (await waitingSessions(testDb.pool, 'tuple')) >= 1, {
      timeoutMs: 10_000,
      description: 'whoever applies waits for the deletion',
    });
    await deleting.release();

    expect(await applying).toEqual({ kind: 'validation', issues: [{ path: ['tagIds', 1], code: 'unknown_tag' }] });
    expect(await appliedRows(target.id)).toEqual([]);
    expect((await core.setTaskTags(fx.ctx, target.id, { tagIds: [keeper.id] }, key())).response.tagIds).toEqual([keeper.id]);
  });

  it('[core:tag-deleted-during-apply] whoever applies with the tag already locked makes the deletion wait, and the tag leaves the task through the cascade', async () => {
    const target = await task();
    const doomed = await tag('ephemeral');
    const applying = await holdLock(testDb.db, async (tx) => {
      await tx.select({ id: tags.id }).from(tags).where(eq(tags.id, doomed.id)).for('key share');
      await tx.insert(itemTags).values({ workspaceId: fx.workspaceId, itemId: target.id, tagId: doomed.id, position: 0 });
    });
    const deleting = core.deleteTag(fx.ctx, doomed.id, key());
    await waitFor(async () => (await waitingSessions(testDb.pool, 'transactionid')) + (await waitingSessions(testDb.pool, 'tuple')) >= 1, {
      timeoutMs: 10_000,
      description: 'the deletion waits for whoever applies',
    });
    await applying.release();

    expect((await deleting).response).toEqual({ id: doomed.id });
    expect(await appliedRows(target.id)).toEqual([]);
    expect(await testDb.db.select().from(tags).where(eq(tags.id, doomed.id))).toEqual([]);
  });

  it('[core:tag-deleted-during-apply] applying and deleting at the same time end coherent: applied and then deleted, or unknown_tag, never a database error', async () => {
    for (let round = 0; round < 8; round += 1) {
      const target = await task(`Round ${String(round)}`);
      const doomed = await tag(`race ${String(round)}`);
      const [apply, remove] = await Promise.allSettled([
        core.setTaskTags(fx.ctx, target.id, { tagIds: [doomed.id] }, key()),
        core.deleteTag(fx.ctx, doomed.id, key()),
      ]);

      expect(remove.status, `deletion of the round ${String(round)}`).toBe('fulfilled');
      if (apply.status === 'rejected') {
        expect(apply.reason).toBeInstanceOf(DomainFailure);
        expect(apply.reason instanceof DomainFailure ? apply.reason.error : null).toEqual({ kind: 'validation', issues: [{ path: ['tagIds', 0], code: 'unknown_tag' }] });
      } else {
        expect(apply.value.response.tagIds).toEqual([doomed.id]);
      }
      expect(apply.status === 'rejected' && apply.reason instanceof PersistenceError).toBe(false);
      expect(await appliedRows(target.id)).toEqual([]);
      expect(await testDb.db.select().from(tags).where(eq(tags.id, doomed.id))).toEqual([]);
      expect((await testDb.db.select({ id: items.id }).from(items).where(eq(items.id, target.id))).length).toBe(1);
    }
  });
});

describe('[core:batch-tags-and-fields] the applying core of tags, called by the batch', () => {
  it('[core:batch-tags-and-fields] applyTaskTags with sessionId writes the activities with the session and the trace received, returns before and after, and does not raise the revision', async () => {
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const [first, second] = [await tag('First'), await tag('Second')];
    const target = await task();
    await core.setTaskTags(fx.ctx, target.id, { tagIds: [first.id] }, key());
    const traceId = 'a'.repeat(32);

    const applied = await inTransaction(testDb.db, async (tx) =>
      applyTaskTags(tx, parseContext(fx.ctx), await core.getTask(fx.ctx, target.id), [second.id], { traceId, sessionId: grant.sessionId }),
    );

    expect(applied).toEqual({ before: [first.id], after: [second.id], changed: true });
    const rows = await testDb.db
      .select({ operation: activity.operation, sessionId: activity.sessionId, traceId: activity.traceId, revision: activity.revision })
      .from(activity)
      .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.itemId, target.id)))
      .orderBy(asc(activity.createdAt), asc(activity.id));
    expect(rows.slice(-2)).toEqual([
      { operation: 'remove_tag', sessionId: grant.sessionId, traceId, revision: null },
      { operation: 'add_tag', sessionId: grant.sessionId, traceId, revision: null },
    ]);
    expect(rows.filter((row) => row.operation === 'add_tag')[0]?.sessionId).toBeNull();
    expect((await taskState(testDb.db, fx.workspaceId, target.id)).revision).toBe(1);
  });
});
