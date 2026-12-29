import { TASK_LINKS_MAX, WorkspaceId } from '@physalis/contracts';
import { activity, items, links, tasks } from '@physalis/db';
import {
  activityOf,
  createCoreFixture,
  createLink,
  createList,
  createTaskViaCore,
  expectPostgresRefusal,
  grantAgentSession,
  holdLock,
  idempotencyEntries,
  openTestDb,
  sessionUsage,
  taskState,
  waitFor,
  waitingSessions,
  workspaceSnapshot,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { asc, eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { createCore } from '../../../create-core.ts';
import { inTransaction, lockWorkspaceStructure } from '../../../shared/persistence/index.ts';
import { linkRefusal } from './task-links.ts';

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
  fx = await createCoreFixture(testDb.db, 'Workspace of the links');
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
const invalid = (path: string, code: string) => ({ kind: 'validation', issues: [{ path: [path], code }] });
const NOT_FOUND_TASK = { kind: 'not_found', resource: 'task' };
const NOT_FOUND_LINK = { kind: 'not_found', resource: 'link' };

function task(title = 'Task', overrides: Record<string, unknown> = {}) {
  return createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title, ...overrides });
}

const link = (taskId: string, relation: 'blocked_by' | 'blocks' | 'related', otherTaskId: string, idempotencyKey: string = key(), ctx = fx.ctx) =>
  core.createTaskLink(ctx, taskId, { relation, otherTaskId }, idempotencyKey);

const linksOf = async (taskId: string, ctx = fx.ctx) => (await core.listTaskLinks(ctx, taskId)).items;
const relationsOf = async (taskId: string) => (await linksOf(taskId)).map((item) => [item.relation, item.task.ref]);
const storedLinks = () => testDb.db.select().from(links).where(eq(links.workspaceId, fx.workspaceId)).orderBy(asc(links.createdAt), asc(links.id));
const linkActivity = async (taskId: string) =>
  (await activityOf(testDb.db, fx.workspaceId, taskId)).filter((entry) => entry.operation === 'add_link' || entry.operation === 'remove_link');
const activityCount = async () => (await testDb.db.select().from(activity).where(eq(activity.workspaceId, fx.workspaceId))).length;

async function fingerprint() {
  return { snapshot: await workspaceSnapshot(testDb.db, fx.workspaceId), links: (await storedLinks()).length, activity: await activityCount(), keys: (await idempotencyEntries(testDb.db, fx.workspaceId)).length };
}

describe('[core:link-crud] creating, reading from both sides and removing', () => {
  it('[core:link-crud] creates the three types, reads from both sides (blocks here is blocked_by on the other), one activity on each task, and the revision and updatedAt do not change', async () => {
    const [a, b, c, d] = [await task('A'), await task('B'), await task('C'), await task('D')];
    const before = await Promise.all([a, b, c, d].map((item) => taskState(testDb.db, fx.workspaceId, item.id)));

    const blocks = await link(a.id, 'blocks', b.id, 'k-blocks');
    const blockedBy = await link(a.id, 'blocked_by', c.id, 'k-blocked-by');
    const related = await link(a.id, 'related', d.id, 'k-related');

    expect(blocks.replayed).toBe(false);
    expect(blocks.response).toMatchObject({ relation: 'blocks', task: { id: b.id, ref: b.ref, title: 'B', listId: fx.listId, statusId: fx.statusIds.notStarted, statusGroup: 'not_started' } });
    expect(blockedBy.response).toMatchObject({ relation: 'blocked_by', task: { id: c.id } });
    expect(related.response).toMatchObject({ relation: 'related', task: { id: d.id } });
    expect(await linksOf(a.id)).toEqual([blocks.response, blockedBy.response, related.response]);
    expect((await core.listTaskLinks(fx.ctx, a.ref)).taskId).toBe(a.id);
    expect(await relationsOf(b.id)).toEqual([['blocked_by', a.ref]]);
    expect(await relationsOf(c.id)).toEqual([['blocks', a.ref]]);
    expect(await relationsOf(d.id)).toEqual([['related', a.ref]]);
    const stored = await storedLinks();
    expect(stored.map((row) => [row.kind, row.fromItemId, row.toItemId, row.category, row.authorActorId])).toEqual([
      ['blocks', a.id, b.id, 'manual', fx.actorId],
      ['blocks', c.id, a.id, 'manual', fx.actorId],
      ['related', a.id, d.id, 'manual', fx.actorId],
    ]);
    expect(await Promise.all([a, b, c, d].map((item) => taskState(testDb.db, fx.workspaceId, item.id)))).toEqual(before);
    const own = await linkActivity(a.id);
    expect(own.map((entry) => [entry.operation, entry.before, entry.after, entry.revision])).toEqual([
      ['add_link', null, { linkId: blocks.response.id, relation: 'blocks', ref: b.ref }, null],
      ['add_link', null, { linkId: blockedBy.response.id, relation: 'blocked_by', ref: c.ref }, null],
      ['add_link', null, { linkId: related.response.id, relation: 'related', ref: d.ref }, null],
    ]);
    expect((await linkActivity(b.id)).map((entry) => entry.after)).toEqual([{ linkId: blocks.response.id, relation: 'blocked_by', ref: a.ref }]);
    expect((await linkActivity(c.id)).map((entry) => entry.after)).toEqual([{ linkId: blockedBy.response.id, relation: 'blocks', ref: a.ref }]);
    expect((await linkActivity(d.id)).map((entry) => entry.after)).toEqual([{ linkId: related.response.id, relation: 'related', ref: a.ref }]);
    const history = await core.listTaskActivity(fx.ctx, b.id, { limit: 10 });
    expect(history.items.at(-1)).toMatchObject({ operation: 'add_link', detail: { kind: 'link', linkId: blocks.response.id, relation: 'blocked_by', ref: a.ref }, revision: null, session: null });
  });

  it('[core:link-crud] removes from whichever side (related from both ends), with one remove_link activity on each task and no revision change', async () => {
    const [a, b, c] = [await task('A'), await task('B'), await task('C')];
    const blocks = (await link(a.id, 'blocks', b.id)).response;
    const related = (await link(c.id, 'related', a.id)).response;
    const before = await taskState(testDb.db, fx.workspaceId, a.id);

    const removedFromOther = await core.deleteTaskLink(fx.ctx, b.id, blocks.id, key());
    const removedFromRelated = await core.deleteTaskLink(fx.ctx, a.id, related.id, key());

    expect(removedFromOther).toEqual({ response: { id: blocks.id }, replayed: false });
    expect(removedFromRelated.response).toEqual({ id: related.id });
    expect(await linksOf(a.id)).toEqual([]);
    expect(await linksOf(b.id)).toEqual([]);
    expect(await storedLinks()).toEqual([]);
    expect(await taskState(testDb.db, fx.workspaceId, a.id)).toEqual(before);
    expect((await linkActivity(b.id)).map((entry) => [entry.operation, entry.before, entry.after])).toEqual([
      ['add_link', null, { linkId: blocks.id, relation: 'blocked_by', ref: a.ref }],
      ['remove_link', { linkId: blocks.id, relation: 'blocked_by', ref: a.ref }, null],
    ]);
    expect((await linkActivity(a.id)).map((entry) => [entry.operation, entry.before])).toEqual([
      ['add_link', null],
      ['add_link', null],
      ['remove_link', { linkId: blocks.id, relation: 'blocks', ref: b.ref }],
      ['remove_link', { linkId: related.id, relation: 'related', ref: c.ref }],
    ]);
    expect((await linkActivity(c.id)).at(-1)?.before).toEqual({ linkId: related.id, relation: 'related', ref: a.ref });
    const entry = (await core.listTaskActivity(fx.ctx, a.id, { limit: 10 })).items.at(-1);
    expect(entry).toMatchObject({ operation: 'remove_link', detail: { kind: 'link', linkId: related.id, relation: 'related', ref: c.ref } });
  });

  it('[core:link-crud] related and blocks coexist on the same pair, and removing one does not take the other; removing again is not_found', async () => {
    const [a, b] = [await task('A'), await task('B')];
    const blocks = (await link(a.id, 'blocks', b.id)).response;
    const related = (await link(b.id, 'related', a.id)).response;

    expect(await relationsOf(a.id)).toEqual([
      ['blocks', b.ref],
      ['related', b.ref],
    ]);
    await core.deleteTaskLink(fx.ctx, a.id, blocks.id, key());

    expect(await relationsOf(a.id)).toEqual([['related', b.ref]]);
    expect(await domainErrorOf(core.deleteTaskLink(fx.ctx, a.id, blocks.id, key()))).toEqual(NOT_FOUND_LINK);
    expect(related.relation).toBe('related');
  });

  it('[core:link-crud] the link crosses lists, and moving the task to another list does not undo it', async () => {
    const otherList = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId });
    const a = await task('A');
    const b = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: otherList.list.id, title: 'B' });

    const created = (await link(a.id, 'blocks', b.id)).response;
    await core.moveTasks(fx.ctx, { tasks: [{ taskId: b.id, expectedRevision: b.revision }], toListId: fx.listId }, key());

    expect(created.task.listId).toBe(otherList.list.id);
    expect((await linksOf(a.id))[0]?.task.listId).toBe(fx.listId);
  });
});

describe('[core:link-refusals] what does not become a link', () => {
  it('[core:link-refusals] to itself, repeated (blocks, related and related in the opposite direction) and blocks in the opposite direction; nothing is written', async () => {
    const [a, b] = [await task('A'), await task('B')];
    await link(a.id, 'blocks', b.id);
    await link(a.id, 'related', b.id);
    const before = await fingerprint();

    expect(await domainErrorOf(link(a.id, 'blocks', a.id))).toEqual(invalid('otherTaskId', 'self_link'));
    expect(await domainErrorOf(link(a.id, 'blocks', b.id))).toEqual(invalid('otherTaskId', 'already_linked'));
    expect(await domainErrorOf(link(b.id, 'blocked_by', a.id))).toEqual(invalid('otherTaskId', 'already_linked'));
    expect(await domainErrorOf(link(a.id, 'related', b.id))).toEqual(invalid('otherTaskId', 'already_linked'));
    expect(await domainErrorOf(link(b.id, 'related', a.id))).toEqual(invalid('otherTaskId', 'already_linked'));
    expect(await domainErrorOf(link(b.id, 'blocks', a.id))).toEqual(invalid('otherTaskId', 'opposite_link'));
    expect(await domainErrorOf(link(a.id, 'blocked_by', b.id))).toEqual(invalid('otherTaskId', 'opposite_link'));

    expect(await fingerprint()).toEqual(before);
  });

  it('[core:link-refusals] an archived, deleted, doc or nonexistent target is not_found; an archived route task is task_archived; nothing is written', async () => {
    const [a, archived, deleted, free] = [await task('A'), await task('Archived one'), await task('Deleted one'), await task('Free')];
    const doc = (await core.createDoc(fx.ctx, { title: 'Doc', location: { kind: 'space', id: fx.spaceId }, contentMd: 'text' }, key())).response;
    await core.archiveTasks(fx.ctx, { tasks: [{ taskId: archived.id, expectedRevision: archived.revision }] }, key());
    await testDb.db.update(items).set({ deletedAt: sql`now()` }).where(eq(items.id, deleted.id));
    const before = await fingerprint();

    expect(await domainErrorOf(link(a.id, 'blocks', archived.id))).toEqual(NOT_FOUND_TASK);
    expect(await domainErrorOf(link(a.id, 'blocks', deleted.id))).toEqual(NOT_FOUND_TASK);
    expect(await domainErrorOf(link(a.id, 'related', doc.id))).toEqual(NOT_FOUND_TASK);
    expect(await domainErrorOf(link(a.id, 'blocks', randomUUID()))).toEqual(NOT_FOUND_TASK);
    expect(await domainErrorOf(link(archived.id, 'blocks', free.id))).toEqual(invalid('taskId', 'task_archived'));
    expect(await domainErrorOf(link(deleted.id, 'blocks', free.id))).toEqual(NOT_FOUND_TASK);
    expect(await domainErrorOf(link(randomUUID(), 'blocks', free.id))).toEqual(NOT_FOUND_TASK);
    expect(await domainErrorOf(core.createTaskLink(fx.ctx, a.id, { relation: 'blocks', otherTaskId: 'TASK-2' }, key()))).toMatchObject({ kind: 'validation' });

    expect(await fingerprint()).toEqual(before);
  });

  it('[core:link-refusals] the limit of links per task applies to the route\'s task and to the other one; below it the link gets in', async () => {
    const full = await task('Full');
    const others = await Promise.all(Array.from({ length: TASK_LINKS_MAX }, (_, index) => task(`Other ${String(index)}`)));
    for (const other of others.slice(0, TASK_LINKS_MAX - 1)) {
      await createLink(testDb.db, { workspaceId: fx.workspaceId, fromItemId: full.id, toItemId: other.id, authorActorId: fx.actorId });
    }
    const last = others[TASK_LINKS_MAX - 1];
    const extra = await task('Leftover');
    if (last === undefined) throw new Error('tasks missing');

    const accepted = await link(full.id, 'related', last.id);
    expect(accepted.response.task.id).toBe(last.id);
    expect((await linksOf(full.id)).length).toBe(TASK_LINKS_MAX);
    const before = await fingerprint();

    expect(await domainErrorOf(link(full.id, 'blocks', extra.id))).toEqual(invalid('otherTaskId', 'links_limit'));
    expect(await domainErrorOf(link(extra.id, 'blocks', full.id))).toEqual(invalid('otherTaskId', 'links_limit'));
    expect(await fingerprint()).toEqual(before);
  }, 60_000);

  it('[core:link-refusals] removing: a link that is not the task\'s, of another type or nonexistent is not_found; an archived task is task_archived; an archived other end does not prevent it', async () => {
    const [a, b, c] = [await task('A'), await task('B'), await task('C')];
    const ab = (await link(a.id, 'blocks', b.id)).response;
    const mention = await createLink(testDb.db, { workspaceId: fx.workspaceId, fromItemId: a.id, toItemId: c.id, kind: 'mentions', category: 'extracted' });
    const extractedRelated = await createLink(testDb.db, { workspaceId: fx.workspaceId, fromItemId: b.id, toItemId: c.id, kind: 'related', category: 'inferred' });
    const before = await fingerprint();

    expect(await domainErrorOf(core.deleteTaskLink(fx.ctx, c.id, ab.id, key()))).toEqual(NOT_FOUND_LINK);
    expect(await domainErrorOf(core.deleteTaskLink(fx.ctx, a.id, mention.id, key()))).toEqual(NOT_FOUND_LINK);
    expect(await domainErrorOf(core.deleteTaskLink(fx.ctx, b.id, extractedRelated.id, key()))).toEqual(NOT_FOUND_LINK);
    expect(await domainErrorOf(core.deleteTaskLink(fx.ctx, a.id, randomUUID(), key()))).toEqual(NOT_FOUND_LINK);
    expect(await domainErrorOf(core.deleteTaskLink(fx.ctx, randomUUID(), ab.id, key()))).toEqual(NOT_FOUND_TASK);
    expect(await fingerprint()).toEqual(before);

    await core.archiveTasks(fx.ctx, { tasks: [{ taskId: b.id, expectedRevision: b.revision }] }, key());
    expect((await core.deleteTaskLink(fx.ctx, a.id, ab.id, key())).response).toEqual({ id: ab.id });
    const [d, e] = [await task('D'), await task('E')];
    const from = (await link(d.id, 'related', e.id)).response;
    await core.archiveTasks(fx.ctx, { tasks: [{ taskId: d.id, expectedRevision: d.revision }] }, key());
    expect(await domainErrorOf(core.deleteTaskLink(fx.ctx, d.id, from.id, key()))).toEqual(invalid('taskId', 'task_archived'));
    expect(await storedLinks().then((rows) => rows.some((row) => row.id === from.id))).toBe(true);
  });

  it('[core:link-refusals] invalid ids in the route are validation on the right path, without touching the database', async () => {
    const before = await fingerprint();

    expect(await domainErrorOf(core.createTaskLink(fx.ctx, 'x', { relation: 'blocks', otherTaskId: randomUUID() }, key()))).toMatchObject({ kind: 'validation', issues: [{ path: ['taskId'] }] });
    expect(await domainErrorOf(core.deleteTaskLink(fx.ctx, randomUUID(), 'x', key()))).toMatchObject({ kind: 'validation', issues: [{ path: ['linkId'] }] });
    expect(await domainErrorOf(core.listTaskLinks(fx.ctx, 'x'))).toMatchObject({ kind: 'validation' });
    expect(await fingerprint()).toEqual(before);
  });
});

describe('[core:link-no-transitive-cycle] blocks never closes a cycle', () => {
  it('[core:link-no-transitive-cycle] A blocks B, B blocks C and C blocks A is would_cycle; the cycle through a longer chain too; related never forms a cycle', async () => {
    const [a, b, c, d, e] = [await task('A'), await task('B'), await task('C'), await task('D'), await task('E')];
    await link(a.id, 'blocks', b.id);
    await link(b.id, 'blocks', c.id);
    await link(c.id, 'blocks', d.id);
    await link(d.id, 'blocks', e.id);
    const before = await fingerprint();

    expect(await domainErrorOf(link(c.id, 'blocks', a.id))).toEqual(invalid('otherTaskId', 'would_cycle'));
    expect(await domainErrorOf(link(a.id, 'blocked_by', c.id))).toEqual(invalid('otherTaskId', 'would_cycle'));
    expect(await domainErrorOf(link(e.id, 'blocks', a.id))).toEqual(invalid('otherTaskId', 'would_cycle'));
    expect(await domainErrorOf(link(a.id, 'blocked_by', e.id))).toEqual(invalid('otherTaskId', 'would_cycle'));
    expect(await domainErrorOf(link(e.id, 'blocks', c.id))).toEqual(invalid('otherTaskId', 'would_cycle'));
    expect(await fingerprint()).toEqual(before);

    expect((await link(e.id, 'related', a.id)).response.relation).toBe('related');
    expect((await link(a.id, 'related', b.id)).response.relation).toBe('related');
    expect((await link(c.id, 'related', a.id)).response.relation).toBe('related');
  });

  it('[core:link-no-transitive-cycle] the chain with no cycle passes: the diamond, the shortcut and the loose end', async () => {
    const [top, left, right, bottom, loose] = [await task('Top'), await task('Left'), await task('Right'), await task('Base'), await task('Loose')];
    await link(top.id, 'blocks', left.id);
    await link(top.id, 'blocks', right.id);
    await link(left.id, 'blocks', bottom.id);
    await link(right.id, 'blocks', bottom.id);

    expect((await link(top.id, 'blocks', bottom.id)).response.relation).toBe('blocks');
    expect((await link(loose.id, 'blocks', top.id)).response.relation).toBe('blocks');
  });

  it('[core:link-no-transitive-cycle] the cycle that goes through an archived task is refused too, and restoring never creates a cycle', async () => {
    const [a, b, c] = [await task('A'), await task('B'), await task('C')];
    await link(a.id, 'blocks', b.id);
    await link(b.id, 'blocks', c.id);
    await core.archiveTasks(fx.ctx, { tasks: [{ taskId: b.id, expectedRevision: b.revision }] }, key());

    expect(await linksOf(a.id)).toEqual([]);
    expect(await domainErrorOf(link(c.id, 'blocks', a.id))).toEqual(invalid('otherTaskId', 'would_cycle'));

    await core.restoreTasks(fx.ctx, { taskIds: [b.id] }, key());
    expect(await relationsOf(a.id)).toEqual([['blocks', b.ref]]);
    expect(await domainErrorOf(link(c.id, 'blocks', a.id))).toEqual(invalid('otherTaskId', 'would_cycle'));
  });

  it('[core:link-no-transitive-cycle] a chain of blocks with more than 5000 visited tasks is links_limit, writing nothing', async () => {
    const origin = await task('Source');
    const root = await task('Root');
    const author = fx.actorId;
    const ids = [root.id, ...Array.from({ length: 5100 }, () => randomUUID())];
    for (let from = 1; from < ids.length; from += 1000) {
      const chunk = ids.slice(from, from + 1000);
      await testDb.db.insert(items).values(chunk.map((id, index) => ({ id, workspaceId: fx.workspaceId, type: 'task' as const, title: `Leaf ${String(from + index)}`, ref: `BULK-${String(from + index)}`, authorActorId: author })));
      await testDb.db.insert(tasks).values(chunk.map((id) => ({ workspaceId: fx.workspaceId, itemId: id, listId: fx.listId, statusId: fx.statusIds.notStarted, position: 'a0' })));
    }
    const edges = ids.slice(1).map((id, index) => ({ workspaceId: fx.workspaceId, fromItemId: ids[Math.floor(index / 20)] ?? root.id, toItemId: id, kind: 'blocks' as const, category: 'manual' as const, authorActorId: author }));
    for (let from = 0; from < edges.length; from += 1000) await testDb.db.insert(links).values(edges.slice(from, from + 1000));
    const before = await fingerprint();

    expect(await domainErrorOf(link(origin.id, 'blocks', root.id))).toEqual(invalid('otherTaskId', 'links_limit'));

    expect(await fingerprint()).toEqual(before);
  }, 120_000);
});

describe('the checks of a new link with links left out (the session undo)', () => {
  it('linkRefusal leaves out the links about to be removed: the limit, the pair and the cycle only count the others', async () => {
    const [a, b, c] = [await task('A'), await task('B'), await task('C')];
    const ab = (await link(a.id, 'blocks', b.id)).response;
    const bc = (await link(b.id, 'blocks', c.id)).response;
    const workspaceId = WorkspaceId.parse(fx.workspaceId);
    const check = (ends: { kind: 'blocks' | 'related'; fromItemId: string; toItemId: string }, excluded?: string[]) =>
      inTransaction(testDb.db, (tx) => linkRefusal(tx, workspaceId, ends, excluded));

    expect(await check({ kind: 'blocks', fromItemId: c.id, toItemId: a.id })).toBe('would_cycle');
    expect(await check({ kind: 'blocks', fromItemId: c.id, toItemId: a.id }, [bc.id])).toBeNull();
    expect(await check({ kind: 'blocks', fromItemId: b.id, toItemId: a.id })).toBe('opposite_link');
    expect(await check({ kind: 'blocks', fromItemId: b.id, toItemId: a.id }, [ab.id])).toBeNull();
    expect(await check({ kind: 'blocks', fromItemId: a.id, toItemId: b.id })).toBe('already_linked');
    expect(await check({ kind: 'related', fromItemId: a.id, toItemId: c.id }, [ab.id, bc.id])).toBeNull();
  });

  it('linkRefusal counts the links about to be created before this one (the session undo recreating in order): the pair and the cycle see them', async () => {
    const [a, b, c, d] = [await task('A'), await task('B'), await task('C'), await task('D')];
    const workspaceId = WorkspaceId.parse(fx.workspaceId);
    type Ends = { kind: 'blocks' | 'related'; fromItemId: string; toItemId: string };
    const blocks = (from: string, to: string): Ends => ({ kind: 'blocks', fromItemId: from, toItemId: to });
    const check = (ends: Ends, added: Ends[]) => inTransaction(testDb.db, (tx) => linkRefusal(tx, workspaceId, ends, [], added));

    expect(await check(blocks(a.id, b.id), [])).toBeNull();
    expect(await check(blocks(a.id, b.id), [blocks(a.id, b.id)])).toBe('already_linked');
    expect(await check(blocks(a.id, b.id), [blocks(b.id, a.id)])).toBe('opposite_link');
    expect(await check(blocks(a.id, b.id), [blocks(b.id, c.id), blocks(c.id, a.id)])).toBe('would_cycle');
    expect(await check(blocks(a.id, b.id), [blocks(a.id, d.id), blocks(d.id, c.id), { kind: 'related', fromItemId: b.id, toItemId: a.id }])).toBeNull();
    expect(await storedLinks()).toEqual([]);
  });
});

describe('[core:concurrent-opposite-link] requests at the same time', () => {
  async function underContention<T>(requests: (() => Promise<T>)[]): Promise<PromiseSettledResult<T>[]> {
    const held = await holdLock(testDb.db, (tx) => lockWorkspaceStructure(tx, WorkspaceId.parse(fx.workspaceId)));
    const running = requests.map((request) => request());
    await waitFor(async () => (await waitingSessions(testDb.pool, 'advisory')) >= requests.length, { timeoutMs: 15_000, description: 'the requests wait for the structural lock' });
    await held.release();
    return Promise.allSettled(running);
  }

  const failureOf = (result: PromiseSettledResult<unknown>) => (result.status === 'rejected' && result.reason instanceof DomainFailure ? result.reason.error : null);

  it('[core:concurrent-opposite-link] A blocks B and B blocks A at the same time: one is created and the other is opposite_link', async () => {
    const [a, b] = [await task('A'), await task('B')];

    const results = await underContention([() => link(a.id, 'blocks', b.id), () => link(b.id, 'blocks', a.id)]);

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.map(failureOf).filter((error) => error !== null)).toEqual([invalid('otherTaskId', 'opposite_link')]);
    expect(await storedLinks()).toHaveLength(1);
  });

  it('[core:concurrent-opposite-link] the concurrent closing of a three-task cycle: two get in and one is would_cycle, and the graph stays without a cycle', async () => {
    const [a, b, c] = [await task('A'), await task('B'), await task('C')];

    const results = await underContention([() => link(a.id, 'blocks', b.id), () => link(b.id, 'blocks', c.id), () => link(c.id, 'blocks', a.id)]);

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(2);
    expect(results.map(failureOf).filter((error) => error !== null)).toEqual([invalid('otherTaskId', 'would_cycle')]);
    expect(await storedLinks()).toHaveLength(2);
  });

  it('[core:concurrent-opposite-link] two equal requests with different keys: one gets in and the other is already_linked, never a database error; related too', async () => {
    const [a, b, c, d] = [await task('A'), await task('B'), await task('C'), await task('D')];

    const blocks = await underContention([() => link(a.id, 'blocks', b.id), () => link(a.id, 'blocks', b.id)]);
    const related = await underContention([() => link(c.id, 'related', d.id), () => link(d.id, 'related', c.id)]);

    for (const results of [blocks, related]) {
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      expect(results.map(failureOf).filter((error) => error !== null)).toEqual([invalid('otherTaskId', 'already_linked')]);
    }
    expect(await storedLinks()).toHaveLength(2);
  });

  it('[core:concurrent-opposite-link] the same request with the same key, at the same time, creates one link only and both responses are the same', async () => {
    const [a, b] = [await task('A'), await task('B')];
    const sameKey = key();

    const results = await Promise.allSettled([link(a.id, 'blocks', b.id, sameKey), link(a.id, 'blocks', b.id, sameKey)]);

    const answers = results.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
    expect(answers).toHaveLength(2);
    expect(answers.map((answer) => answer.replayed).sort()).toEqual([false, true]);
    expect(answers[0]?.response).toEqual(answers[1]?.response);
    expect(await storedLinks()).toHaveLength(1);
    expect(await linkActivity(a.id)).toHaveLength(1);
  });

  it('[core:concurrent-opposite-link] removing the link while another person removes it: one removal counts and the other is not_found', async () => {
    const [a, b] = [await task('A'), await task('B')];
    const created = (await link(a.id, 'related', b.id)).response;

    const results = await Promise.allSettled([core.deleteTaskLink(fx.ctx, a.id, created.id, key()), core.deleteTaskLink(fx.ctx, b.id, created.id, key())]);

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.map(failureOf).filter((error) => error !== null)).toEqual([NOT_FOUND_LINK]);
    expect((await linkActivity(a.id)).filter((entry) => entry.operation === 'remove_link')).toHaveLength(1);
  });
});

describe('[core:idempotent-link] the idempotency key', () => {
  it('[core:idempotent-link] repeating the creation with the same key returns the stored response, with no new link or activity; another request with the key is a conflict', async () => {
    const [a, b, c] = [await task('A'), await task('B'), await task('C')];
    const first = await link(a.id, 'blocks', b.id, 'k-same');
    const activityBefore = await activityCount();

    const again = await link(a.id, 'blocks', b.id, 'k-same');

    expect(first.replayed).toBe(false);
    expect(again).toEqual({ response: first.response, replayed: true });
    expect(await storedLinks()).toHaveLength(1);
    expect(await activityCount()).toBe(activityBefore);
    expect(await domainErrorOf(link(a.id, 'blocks', c.id, 'k-same'))).toEqual({ kind: 'conflict', reason: 'idempotency' });
    expect(await domainErrorOf(link(a.id, 'related', b.id, 'k-same'))).toEqual({ kind: 'conflict', reason: 'idempotency' });
    expect(await storedLinks()).toHaveLength(1);
  });

  it('[core:idempotent-link] repeating the removal returns the stored response, with no new activity, even with the link already removed; another request with the key is a conflict', async () => {
    const [a, b] = [await task('A'), await task('B')];
    const created = (await link(a.id, 'related', b.id)).response;
    const removed = await core.deleteTaskLink(fx.ctx, a.id, created.id, 'k-remove');
    const activityBefore = await activityCount();

    const again = await core.deleteTaskLink(fx.ctx, a.id, created.id, 'k-remove');

    expect(removed.replayed).toBe(false);
    expect(again).toEqual({ response: { id: created.id }, replayed: true });
    expect(await activityCount()).toBe(activityBefore);
    expect(await domainErrorOf(core.deleteTaskLink(fx.ctx, a.id, randomUUID(), 'k-remove'))).toEqual({ kind: 'conflict', reason: 'idempotency' });
    expect(await domainErrorOf(core.deleteTaskLink(fx.ctx, a.id, created.id, 'k-remove-another'))).toEqual(NOT_FOUND_LINK);
  });

  it('[core:idempotent-link] the refusal does not leave the key reserved: the same key serves later once the request becomes valid', async () => {
    const [a, b] = [await task('A'), await task('B')];
    await link(a.id, 'blocks', b.id);

    expect(await domainErrorOf(link(b.id, 'blocks', a.id, 'k-reuse'))).toEqual(invalid('otherTaskId', 'opposite_link'));
    expect((await idempotencyEntries(testDb.db, fx.workspaceId)).filter((entry) => entry.key === 'k-reuse')).toEqual([]);
    expect((await link(b.id, 'related', a.id, 'k-reuse')).replayed).toBe(false);
  });
});

describe('[core:link-person-only] agent reads, but does not write links', () => {
  it('[core:link-person-only] the agent is forbidden on both writes, before reserving the key, without charging the quota or writing; the reads are valid for it', async () => {
    const [a, b] = [await task('A'), await task('B')];
    const created = (await link(a.id, 'blocks', b.id)).response;
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const usageBefore = await sessionUsage(testDb.db, grant.sessionId);
    const before = await fingerprint();

    expect(await domainErrorOf(link(a.id, 'related', b.id, 'agent-1', grant.ctx))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.deleteTaskLink(grant.ctx, a.id, created.id, 'agent-2'))).toEqual({ kind: 'forbidden' });

    expect(await sessionUsage(testDb.db, grant.sessionId)).toEqual(usageBefore);
    expect(await fingerprint()).toEqual(before);
    expect(await linksOf(a.id, grant.ctx)).toEqual([created]);
    expect((await core.listLinkCandidates(grant.ctx, a.id, {})).items.map((item) => item.id)).toEqual([b.id]);
    const stranger = await createCoreFixture(testDb.db, 'Another workspace');
    expect(await domainErrorOf(core.listTaskLinks({ workspaceId: fx.workspaceId, actorId: stranger.actorId }, a.id))).toEqual({ kind: 'forbidden' });
  });
});

describe('[core:link-other-workspace] nothing crosses workspaces', () => {
  it('[core:link-other-workspace] a task and a link from another workspace are not_found in the four operations, without leaking anything', async () => {
    const other = await createCoreFixture(testDb.db, 'Another workspace of the links');
    const theirA = await createTaskViaCore(testDb.db, { workspaceId: other.workspaceId, actorId: other.actorId, listId: other.listId, title: 'Theirs A' });
    const theirB = await createTaskViaCore(testDb.db, { workspaceId: other.workspaceId, actorId: other.actorId, listId: other.listId, title: 'Theirs B' });
    const theirLink = (await core.createTaskLink(other.ctx, theirA.id, { relation: 'blocks', otherTaskId: theirB.id }, key())).response;
    const [mine, mineToo] = [await task('Mine'), await task('Mine too')];
    const mineLink = (await link(mine.id, 'related', mineToo.id)).response;
    const before = await fingerprint();

    expect(await domainErrorOf(core.listTaskLinks(fx.ctx, theirA.id))).toEqual(NOT_FOUND_TASK);
    expect(await domainErrorOf(core.listTaskLinks(fx.ctx, 'TASK-999'))).toEqual(NOT_FOUND_TASK);
    expect(await domainErrorOf(core.listLinkCandidates(fx.ctx, theirA.id, {}))).toEqual(NOT_FOUND_TASK);
    expect(await domainErrorOf(link(theirA.id, 'blocks', mine.id))).toEqual(NOT_FOUND_TASK);
    expect(await domainErrorOf(link(mine.id, 'blocks', theirA.id))).toEqual(NOT_FOUND_TASK);
    expect(await domainErrorOf(core.deleteTaskLink(fx.ctx, theirA.id, theirLink.id, key()))).toEqual(NOT_FOUND_TASK);
    expect(await domainErrorOf(core.deleteTaskLink(fx.ctx, mine.id, theirLink.id, key()))).toEqual(NOT_FOUND_LINK);
    expect(await domainErrorOf(core.deleteTaskLink(other.ctx, theirA.id, mineLink.id, key()))).toEqual(NOT_FOUND_LINK);
    expect((await core.listLinkCandidates(fx.ctx, mine.id, { limit: 500 })).items.map((item) => item.id)).toEqual([mineToo.id]);
    expect(await fingerprint()).toEqual(before);
    expect((await core.listTaskLinks(other.ctx, theirA.id)).items.map((item) => item.id)).toEqual([theirLink.id]);
  });

  it('[core:link-other-workspace] the database refuses a link between workspaces (the composite FK), even without going through the core', async () => {
    const other = await createCoreFixture(testDb.db, 'Another workspace of the links');
    const theirs = await createTaskViaCore(testDb.db, { workspaceId: other.workspaceId, actorId: other.actorId, listId: other.listId, title: 'Theirs' });
    const mine = await task('Mine');

    await expectPostgresRefusal(
      createLink(testDb.db, { workspaceId: fx.workspaceId, fromItemId: mine.id, toItemId: theirs.id, kind: 'blocks', authorActorId: fx.actorId }),
      { code: '23503', constraint: 'links_to_fk' },
    );
  });
});

describe('[core:link-archived-task] archiving one end', () => {
  it('[core:link-archived-task] archiving one end hides the link in the other\'s reads and counts; a write on the archived one is task_archived; restoring brings everything back', async () => {
    const [a, b, c] = [await task('A'), await task('B'), await task('C')];
    const ab = (await link(a.id, 'blocks', b.id)).response;
    await link(a.id, 'related', c.id);
    const blockedBefore = (await core.listTasks(fx.ctx, { listId: fx.listId })).items.find((item) => item.id === b.id);
    expect(blockedBefore).toMatchObject({ blockedBy: 1, blocking: 0 });

    await core.archiveTasks(fx.ctx, { tasks: [{ taskId: a.id, expectedRevision: a.revision }] }, key());

    expect(await linksOf(b.id)).toEqual([]);
    expect(await relationsOf(c.id)).toEqual([]);
    expect((await core.listTasks(fx.ctx, { listId: fx.listId })).items.find((item) => item.id === b.id)).toMatchObject({ blockedBy: 0, blocking: 0 });
    expect(await domainErrorOf(core.listTaskLinks(fx.ctx, a.id))).toEqual(NOT_FOUND_TASK);
    expect(await domainErrorOf(link(a.id, 'blocks', c.id))).toEqual(invalid('taskId', 'task_archived'));
    expect(await storedLinks()).toHaveLength(2);

    await core.restoreTasks(fx.ctx, { taskIds: [a.id] }, key());

    expect(await relationsOf(b.id)).toEqual([['blocked_by', a.ref]]);
    expect(await relationsOf(c.id)).toEqual([['related', a.ref]]);
    expect((await linksOf(b.id))[0]?.id).toBe(ab.id);
    expect((await core.listTasks(fx.ctx, { listId: fx.listId })).items.find((item) => item.id === b.id)).toMatchObject({ blockedBy: 1 });
  });
});

describe('[core:link-candidates] the selector\'s candidates', () => {
  it('[core:link-candidates] without the task itself, without archived ones, without deleted ones, without docs and without another workspace; the ones already linked stay; the order is by update', async () => {
    const [a, b, c, archived, deleted] = [await task('A'), await task('B'), await task('C'), await task('Archived one'), await task('Deleted one')];
    await core.createDoc(fx.ctx, { title: 'Doc', location: { kind: 'space', id: fx.spaceId }, contentMd: 'text' }, key());
    const stranger = await createCoreFixture(testDb.db, 'Foreign');
    await createTaskViaCore(testDb.db, { workspaceId: stranger.workspaceId, actorId: stranger.actorId, listId: stranger.listId, title: 'From other workspace' });
    await core.archiveTasks(fx.ctx, { tasks: [{ taskId: archived.id, expectedRevision: archived.revision }] }, key());
    await testDb.db.update(items).set({ deletedAt: sql`now()` }).where(eq(items.id, deleted.id));
    await link(a.id, 'blocks', b.id);
    await core.updateTask(fx.ctx, { taskId: c.id, expectedRevision: c.revision, changes: { title: 'C updated' } }, key());

    const all = (await core.listLinkCandidates(fx.ctx, a.id, {})).items;

    expect(all.map((item) => item.title)).toEqual(['C updated', 'B']);
    expect(all[1]).toEqual({ id: b.id, ref: b.ref, title: 'B', listId: fx.listId, statusId: fx.statusIds.notStarted, statusGroup: 'not_started' });
    expect((await core.listLinkCandidates(fx.ctx, a.ref, { limit: 1 })).items.map((item) => item.id)).toEqual([c.id]);
    expect(await domainErrorOf(core.listLinkCandidates(fx.ctx, archived.id, {}))).toEqual(NOT_FOUND_TASK);
  });

  it('[core:link-candidates] q matches a part of the title regardless of case, or the exact ref; a fragment with no result is an empty list', async () => {
    const [a, invoice, budget] = [await task('A'), await task('March Invoice'), await task('Budget')];

    const byTitle = await core.listLinkCandidates(fx.ctx, a.id, { q: 'iNVOICE' });
    const byPart = await core.listLinkCandidates(fx.ctx, a.id, { q: 'udge' });
    const byRef = await core.listLinkCandidates(fx.ctx, a.id, { q: ` ${budget.ref.toLowerCase()} ` });
    const none = await core.listLinkCandidates(fx.ctx, a.id, { q: 'nonexistent' });
    const percent = await core.listLinkCandidates(fx.ctx, a.id, { q: '%' });

    expect(byTitle.items.map((item) => item.id)).toEqual([invoice.id]);
    expect(byPart.items.map((item) => item.id)).toEqual([budget.id]);
    expect(byRef.items.map((item) => item.id)).toEqual([budget.id]);
    expect(none.items).toEqual([]);
    expect(percent.items).toEqual([]);
    expect(await domainErrorOf(core.listLinkCandidates(fx.ctx, a.id, { q: 'a\u0000b' }))).toMatchObject({ kind: 'validation' });
  });

  it('[core:link-candidates] the limit cuts the list, and 0 or above 500 is validation', async () => {
    const a = await task('A');
    for (let index = 0; index < 5; index += 1) await task(`Candidate ${String(index)}`);

    expect((await core.listLinkCandidates(fx.ctx, a.id, { limit: 3 })).items).toHaveLength(3);
    expect((await core.listLinkCandidates(fx.ctx, a.id, {})).items).toHaveLength(5);
    expect(await domainErrorOf(core.listLinkCandidates(fx.ctx, a.id, { limit: 0 }))).toMatchObject({ kind: 'validation' });
    expect(await domainErrorOf(core.listLinkCandidates(fx.ctx, a.id, { limit: 501 }))).toMatchObject({ kind: 'validation' });
  });
});
