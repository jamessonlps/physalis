import { activity, itemTags, tags } from '@physalis/db';
import {
  archiveTask,
  createCoreFixture,
  createTaskViaCore,
  deleteTask,
  expectPostgresRefusal,
  grantAgentSession,
  holdLock,
  idempotencyEntries,
  openTestDb,
  sessionUsage,
  tagItem,
  createTag as insertTag,
  waitFor,
  waitingSessions,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { DatabaseError } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { createCore } from '../../../create-core.ts';
import { isNameTakenViolation } from '../../../shared/persistence/index.ts';
import { PersistenceError } from '../../../shared/persistence/index.ts';

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db);
  await testDb.pool.query(`
    CREATE FUNCTION test_fail_tag_update() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.name LIKE 'failure%' THEN
        RAISE EXCEPTION 'failure caused when changing the name' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER test_fail_tag_update BEFORE UPDATE ON tags FOR EACH ROW EXECUTE FUNCTION test_fail_tag_update();
  `);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the tags');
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

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('should refuse');
}

const tagActivity = (workspaceId = fx.workspaceId) =>
  testDb.db
    .select({ operation: activity.operation, itemId: activity.itemId, before: activity.before, after: activity.after, revision: activity.revision, actorId: activity.actorId, traceId: activity.traceId })
    .from(activity)
    .where(and(eq(activity.workspaceId, workspaceId), isNull(activity.itemId)))
    .orderBy(asc(activity.createdAt), asc(activity.id));

const tagRows = (workspaceId = fx.workspaceId) =>
  testDb.db.select({ id: tags.id, name: tags.name, color: tags.color }).from(tags).where(eq(tags.workspaceId, workspaceId)).orderBy(asc(tags.createdAt), asc(tags.id));

const key = () => randomUUID();
const NAME_TAKEN = { kind: 'validation', issues: [{ path: ['name'], code: 'name_taken' }] };

async function task(title = 'Task', overrides: Record<string, unknown> = {}) {
  return createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title, ...overrides });
}

describe('[core:tag-crud] creating, listing, renaming and changing the color', () => {
  it('[core:tag-crud] creates the tag with the name in NFC and trimmed, lists by creation with the taskCount, and writes one workspace activity', async () => {
    const created = await core.createTag(fx.ctx, { name: '  Café ', color: 'brown' }, key());
    const second = await core.createTag({ ...fx.ctx, traceId: '4bf92f3577b34da6a3ce929d0e0e4736' }, { name: 'backend', color: 'blue' }, key());

    expect(created.replayed).toBe(false);
    expect(created.response).toMatchObject({ name: 'Café', color: 'brown' });
    expect(created.response.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(await core.listTags(fx.ctx)).toEqual({
      items: [
        { ...created.response, taskCount: 0 },
        { ...second.response, taskCount: 0 },
      ],
    });
    expect(await tagActivity()).toEqual([
      { operation: 'create_tag', itemId: null, before: null, after: created.response, revision: null, actorId: fx.actorId, traceId: null },
      { operation: 'create_tag', itemId: null, before: null, after: second.response, revision: null, actorId: fx.actorId, traceId: '4bf92f3577b34da6a3ce929d0e0e4736' },
    ]);
  });

  it('[core:tag-crud] the taskCount counts the visible tasks (subtasks and closed ones included), without the archived ones, the deleted ones or the docs', async () => {
    const tag = (await core.createTag(fx.ctx, { name: 'account', color: 'teal' }, key())).response;
    const parent = await task('Parent');
    const child = await task('Child', { parentTaskId: parent.id });
    const closed = await task('Closed one', { statusId: fx.statusIds.closed });
    const archived = await task('Archived one');
    const deleted = await task('Deleted one');
    for (const [position, item] of [parent, child, closed, archived, deleted].entries()) await tagItem(testDb.db, { workspaceId: fx.workspaceId, itemId: item.id, tagId: tag.id, position });
    await archiveTask(testDb.db, archived.id);
    await deleteTask(testDb.db, deleted.id);

    expect((await core.listTags(fx.ctx)).items).toEqual([{ ...tag, taskCount: 3 }]);
  });

  it('[core:tag-crud] renames and changes the color, each with its own activity (before and after of only what changed), and returns the tag as it stands', async () => {
    const tag = (await core.createTag(fx.ctx, { name: 'backend', color: 'blue' }, key())).response;

    const renamed = await core.updateTag(fx.ctx, tag.id, { name: ' API ' }, key());
    const recolored = await core.updateTag(fx.ctx, tag.id, { color: 'red' }, key());
    const both = await core.updateTag(fx.ctx, tag.id, { name: 'server', color: 'green' }, key());

    expect(renamed.response).toEqual({ id: tag.id, name: 'API', color: 'blue' });
    expect(recolored.response).toEqual({ id: tag.id, name: 'API', color: 'red' });
    expect(both.response).toEqual({ id: tag.id, name: 'server', color: 'green' });
    expect((await tagActivity()).slice(1)).toEqual([
      { operation: 'update_tag', itemId: null, before: { id: tag.id, name: 'backend' }, after: { id: tag.id, name: 'API' }, revision: null, actorId: fx.actorId, traceId: null },
      { operation: 'update_tag', itemId: null, before: { id: tag.id, color: 'blue' }, after: { id: tag.id, color: 'red' }, revision: null, actorId: fx.actorId, traceId: null },
      { operation: 'update_tag', itemId: null, before: { id: tag.id, name: 'API', color: 'red' }, after: { id: tag.id, name: 'server', color: 'green' }, revision: null, actorId: fx.actorId, traceId: null },
    ]);
    expect(await tagRows()).toEqual([{ id: tag.id, name: 'server', color: 'green' }]);
  });

  it('[core:tag-crud] a change with no effect (the same name and the same color) only stores the response, with no activity', async () => {
    const tag = (await core.createTag(fx.ctx, { name: 'backend', color: 'blue' }, key())).response;
    const activityBefore = await tagActivity();

    const same = await core.updateTag(fx.ctx, tag.id, { name: 'backend', color: 'blue' }, 'no-effect');
    const sameName = await core.updateTag(fx.ctx, tag.id, { name: ' backend ' }, key());

    expect(same).toEqual({ response: tag, replayed: false });
    expect(sameName.response).toEqual(tag);
    expect(await tagActivity()).toEqual(activityBefore);
    expect((await idempotencyEntries(testDb.db, fx.workspaceId)).some((entry) => entry.key === 'no-effect' && entry.operation === 'update_tag')).toBe(true);
  });

  it('[core:tag-crud] validations: an empty request is empty_changes, an invalid id is validation on tagId, an invalid name and a nonexistent tag', async () => {
    const tag = (await core.createTag(fx.ctx, { name: 'backend', color: 'blue' }, key())).response;

    expect(await domainErrorOf(core.updateTag(fx.ctx, tag.id, {}, key()))).toEqual({ kind: 'validation', issues: [{ path: [], code: 'empty_changes' }] });
    expect(await domainErrorOf(core.updateTag(fx.ctx, 'x', { name: 'a' }, key()))).toMatchObject({ kind: 'validation', issues: [{ path: ['tagId'] }] });
    expect(await domainErrorOf(core.updateTag(fx.ctx, randomUUID(), { name: 'a' }, key()))).toEqual({ kind: 'not_found', resource: 'tag' });
    expect(await domainErrorOf(core.createTag(fx.ctx, { name: 'a\u0000b', color: 'blue' }, key()))).toEqual({ kind: 'validation', issues: [{ path: ['name'], code: 'invalid_character' }] });
    expect(await domainErrorOf(core.createTag(fx.ctx, { name: ' ', color: 'blue' }, key()))).toMatchObject({ kind: 'validation', issues: [{ path: ['name'] }] });
    expect(await domainErrorOf(core.deleteTag(fx.ctx, randomUUID(), key()))).toEqual({ kind: 'not_found', resource: 'tag' });
    expect(await tagRows()).toEqual([tag]);
  });

  it('[core:tag-crud] only the repeated-name error of the index is translated; another database error when renaming surfaces as a persistence failure, without the name', async () => {
    const tag = (await core.createTag(fx.ctx, { name: 'backend', color: 'blue' }, key())).response;

    const error = await rejectionOf(core.updateTag(fx.ctx, tag.id, { name: 'failure confidential' }, 'will-fail'));

    expect(error).toBeInstanceOf(PersistenceError);
    expect(error).toMatchObject({ code: 'P0001' });
    expect(JSON.stringify(error)).not.toContain('confidential');
    expect(await tagRows()).toEqual([tag]);
    expect((await core.updateTag(fx.ctx, tag.id, { name: 'api' }, 'will-fail')).response.name).toBe('api');
  });

  it('[core:tag-crud] isNameTakenViolation recognizes only the name index\'s violation, also when wrapped in another error', () => {
    const violation = (constraint: string, code = '23505') => Object.assign(new DatabaseError('x', 1, 'error'), { code, constraint });

    expect(isNameTakenViolation(violation('tags_name_unique_idx'))).toBe(true);
    expect(isNameTakenViolation(new Error('wrapping', { cause: violation('tags_name_unique_idx') }))).toBe(true);
    expect(isNameTakenViolation(violation('tags_pkey'))).toBe(false);
    expect(isNameTakenViolation(violation('tags_name_unique_idx', '23503'))).toBe(false);
    expect(isNameTakenViolation(new Error('other'))).toBe(false);
    expect(isNameTakenViolation('text')).toBe(false);
  });
});

describe('[core:duplicate-tag-name] the name is unique per workspace, ignoring case and telling accents apart', () => {
  it('[core:duplicate-tag-name] another case is refused and another accent gets in, and the refused one leaves no activity and no key', async () => {
    await core.createTag(fx.ctx, { name: 'Backend', color: 'blue' }, key());
    const activityBefore = await tagActivity();
    const keysBefore = await idempotencyEntries(testDb.db, fx.workspaceId);

    expect(await domainErrorOf(core.createTag(fx.ctx, { name: 'backend', color: 'red' }, 'repeated'))).toEqual(NAME_TAKEN);
    expect(await domainErrorOf(core.createTag(fx.ctx, { name: 'BACKEND', color: 'red' }, key()))).toEqual(NAME_TAKEN);
    await core.createTag(fx.ctx, { name: 'Café', color: 'brown' }, key());
    await core.createTag(fx.ctx, { name: 'Cafe', color: 'brown' }, key());

    expect((await tagRows()).map((row) => row.name)).toEqual(['Backend', 'Café', 'Cafe']);
    expect((await tagActivity()).length).toBe(activityBefore.length + 2);
    expect((await idempotencyEntries(testDb.db, fx.workspaceId)).length).toBe(keysBefore.length + 2);
  });

  it('[core:duplicate-tag-name] the same name in another workspace gets in', async () => {
    const other = await createCoreFixture(testDb.db, 'Other workspace');
    await core.createTag(fx.ctx, { name: 'Backend', color: 'blue' }, key());

    const created = await core.createTag(other.ctx, { name: 'backend', color: 'red' }, key());

    expect(created.response.name).toBe('backend');
    expect((await tagRows(other.workspaceId)).map((row) => row.name)).toEqual(['backend']);
  });

  it('[core:duplicate-tag-name] renaming to another tag\'s name is refused (in any case) and nothing changes; swapping only the case of one\'s own name is allowed', async () => {
    const backend = (await core.createTag(fx.ctx, { name: 'backend', color: 'blue' }, key())).response;
    const ui = (await core.createTag(fx.ctx, { name: 'ui', color: 'pink' }, key())).response;
    const activityBefore = await tagActivity();

    expect(await domainErrorOf(core.updateTag(fx.ctx, ui.id, { name: 'Backend' }, 'rouba'))).toEqual(NAME_TAKEN);
    expect(await domainErrorOf(core.updateTag(fx.ctx, ui.id, { name: 'backend', color: 'red' }, key()))).toEqual(NAME_TAKEN);
    expect(await tagRows()).toEqual([backend, ui]);
    expect(await tagActivity()).toEqual(activityBefore);

    const upper = await core.updateTag(fx.ctx, backend.id, { name: 'BACKEND' }, key());
    expect(upper.response.name).toBe('BACKEND');
    expect(await core.updateTag(fx.ctx, ui.id, { name: 'back' }, 'rouba')).toMatchObject({ replayed: false });
  });
});

describe('[core:concurrent-duplicate-tag-name] two requests with the same name at the same time', () => {
  it('[core:concurrent-duplicate-tag-name] the request that waits for the winner\'s transaction ends in name_taken, with no database error and no key left held', async () => {
    const held = await holdLock(testDb.db, (tx) => tx.insert(tags).values({ workspaceId: fx.workspaceId, name: 'Race', color: 'blue' }));
    const loser = domainErrorOf(core.createTag(fx.ctx, { name: 'race', color: 'red' }, 'loser'));
    await waitFor(async () => (await waitingSessions(testDb.pool, 'transactionid')) === 1, { timeoutMs: 10_000, description: 'the second request waits for the name index' });
    await held.release();

    expect(await loser).toEqual(NAME_TAKEN);
    expect((await tagRows()).map((row) => [row.name, row.color])).toEqual([['Race', 'blue']]);
    expect((await idempotencyEntries(testDb.db, fx.workspaceId)).filter((entry) => entry.key === 'loser')).toEqual([]);
    expect((await core.createTag(fx.ctx, { name: 'another', color: 'red' }, 'loser')).replayed).toBe(false);
  });

  it('[core:concurrent-duplicate-tag-name] two simultaneous create_tag calls: one wins and the other gets name_taken; two renames to the same name too', async () => {
    const [first, second] = await Promise.allSettled([
      core.createTag(fx.ctx, { name: 'naïve', color: 'blue' }, key()),
      core.createTag(fx.ctx, { name: 'NAÏVE', color: 'red' }, key()),
    ]);
    const outcomes = [first, second];
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    const refused = outcomes.filter((outcome) => outcome.status === 'rejected');
    expect(refused).toHaveLength(1);
    expect(refused[0]?.reason).toBeInstanceOf(DomainFailure);
    expect(refused[0]?.reason instanceof DomainFailure ? refused[0].reason.error : null).toEqual(NAME_TAKEN);

    const a = (await core.createTag(fx.ctx, { name: 'a', color: 'gray' }, key())).response;
    const b = (await core.createTag(fx.ctx, { name: 'b', color: 'gray' }, key())).response;
    const renames = await Promise.allSettled([core.updateTag(fx.ctx, a.id, { name: 'target' }, key()), core.updateTag(fx.ctx, b.id, { name: 'TARGET' }, key())]);
    expect(renames.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    const lost = renames.find((outcome) => outcome.status === 'rejected');
    expect(lost?.reason instanceof DomainFailure ? lost.reason.error : lost?.reason).toEqual(NAME_TAKEN);
    expect((await tagRows()).filter((row) => row.name.toLowerCase() === 'target')).toHaveLength(1);
  });
});

describe('[core:idempotent-tag-write] the same key returns the stored response', () => {
  it('[core:idempotent-tag-write] repeating create, rename, delete and apply with the same key returns the stored response, with no new activity', async () => {
    const target = await task('Target');
    const created = await core.createTag(fx.ctx, { name: 'backend', color: 'blue' }, 'k-create');
    const doomed = (await core.createTag(fx.ctx, { name: 'ephemeral', color: 'red' }, key())).response;
    const renamed = await core.updateTag(fx.ctx, created.response.id, { name: 'api' }, 'k-rename');
    const applied = await core.setTaskTags(fx.ctx, target.id, { tagIds: [created.response.id] }, 'k-apply');
    const deleted = await core.deleteTag(fx.ctx, doomed.id, 'k-remove');
    const total = async () => (await testDb.db.select().from(activity).where(eq(activity.workspaceId, fx.workspaceId))).length;
    const before = await total();

    const again = [
      await core.createTag(fx.ctx, { name: 'backend', color: 'blue' }, 'k-create'),
      await core.updateTag(fx.ctx, created.response.id, { name: 'api' }, 'k-rename'),
      await core.setTaskTags(fx.ctx, target.id, { tagIds: [created.response.id] }, 'k-apply'),
      await core.deleteTag(fx.ctx, doomed.id, 'k-remove'),
    ];

    expect(again.map((outcome) => outcome.replayed)).toEqual([true, true, true, true]);
    expect(again.map((outcome) => outcome.response)).toEqual([created.response, renamed.response, applied.response, deleted.response]);
    expect(await total()).toBe(before);
  });

  it('[core:idempotent-tag-write] the same key with another request is conflict idempotency, in the four writes', async () => {
    const target = await task('Target');
    const tag = (await core.createTag(fx.ctx, { name: 'backend', color: 'blue' }, 'k-create')).response;
    await core.updateTag(fx.ctx, tag.id, { name: 'api' }, 'k-rename');
    await core.setTaskTags(fx.ctx, target.id, { tagIds: [tag.id] }, 'k-apply');
    const other = (await core.createTag(fx.ctx, { name: 'ui', color: 'pink' }, key())).response;
    await core.deleteTag(fx.ctx, other.id, 'k-remove');
    const conflict = { kind: 'conflict', reason: 'idempotency' };

    expect(await domainErrorOf(core.createTag(fx.ctx, { name: 'other', color: 'blue' }, 'k-create'))).toEqual(conflict);
    expect(await domainErrorOf(core.updateTag(fx.ctx, tag.id, { name: 'different' }, 'k-rename'))).toEqual(conflict);
    expect(await domainErrorOf(core.setTaskTags(fx.ctx, target.id, { tagIds: [] }, 'k-apply'))).toEqual(conflict);
    expect(await domainErrorOf(core.deleteTag(fx.ctx, tag.id, 'k-remove'))).toEqual(conflict);
  });

  it('[core:idempotent-tag-write] the key is per operation: the same key in create and in apply are separate requests', async () => {
    const target = await task('Target');
    const tag = (await core.createTag(fx.ctx, { name: 'backend', color: 'blue' }, 'same')).response;

    const applied = await core.setTaskTags(fx.ctx, target.id, { tagIds: [tag.id] }, 'same');

    expect(applied.replayed).toBe(false);
  });
});

describe('[core:tag-person-only] agent reads, but does not write tags', () => {
  it('[core:tag-person-only] the agent is forbidden in the five writes, before reserving the key, without charging the quota or writing', async () => {
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const target = await task('Target');
    const tag = (await core.createTag(fx.ctx, { name: 'backend', color: 'blue' }, key())).response;
    const usageBefore = await sessionUsage(testDb.db, grant.sessionId);
    const keysBefore = await idempotencyEntries(testDb.db, fx.workspaceId);
    const activityBefore = await tagActivity();
    const forbidden = { kind: 'forbidden' };

    expect(await domainErrorOf(core.createTag(grant.ctx, { name: 'from the agent', color: 'blue' }, 'agent-1'))).toEqual(forbidden);
    expect(await domainErrorOf(core.updateTag(grant.ctx, tag.id, { name: 'from the agent' }, 'agent-2'))).toEqual(forbidden);
    expect(await domainErrorOf(core.deleteTag(grant.ctx, tag.id, 'agent-3'))).toEqual(forbidden);
    expect(await domainErrorOf(core.setTaskTags(grant.ctx, target.id, { tagIds: [tag.id] }, 'agent-4'))).toEqual(forbidden);

    expect(await sessionUsage(testDb.db, grant.sessionId)).toEqual(usageBefore);
    expect(await idempotencyEntries(testDb.db, fx.workspaceId)).toEqual(keysBefore);
    expect(await tagActivity()).toEqual(activityBefore);
    expect(await tagRows()).toEqual([tag]);
    expect((await core.listTags(grant.ctx)).items).toEqual([{ ...tag, taskCount: 0 }]);
    expect(await core.listTaskTags(grant.ctx, target.id)).toEqual({ items: [] });
    const stranger = await createCoreFixture(testDb.db, 'Another workspace');
    expect(await domainErrorOf(core.listTags({ workspaceId: fx.workspaceId, actorId: stranger.actorId }))).toEqual(forbidden);
  });
});

describe('[core:tag-delete] deleting the tag', () => {
  it('[core:tag-delete] it disappears from all tasks (archived ones included), with no activity on them, and leaves one delete_tag on the workspace', async () => {
    const tag = (await core.createTag(fx.ctx, { name: 'backend', color: 'blue' }, key())).response;
    const keep = (await core.createTag(fx.ctx, { name: 'ui', color: 'pink' }, key())).response;
    const open = await task('Open one');
    const archived = await task('Archived one');
    await core.setTaskTags(fx.ctx, open.id, { tagIds: [tag.id, keep.id] }, key());
    await core.setTaskTags(fx.ctx, archived.id, { tagIds: [tag.id] }, key());
    await archiveTask(testDb.db, archived.id);
    const taskActivity = async (id: string) => (await testDb.db.select({ operation: activity.operation }).from(activity).where(eq(activity.itemId, id)).orderBy(asc(activity.createdAt), asc(activity.id))).map((row) => row.operation);
    const openBefore = await taskActivity(open.id);
    const archivedBefore = await taskActivity(archived.id);

    const deleted = await core.deleteTag(fx.ctx, tag.id, key());

    expect(deleted.response).toEqual({ id: tag.id });
    expect(await tagRows()).toEqual([keep]);
    expect(await testDb.db.select().from(itemTags).where(eq(itemTags.workspaceId, fx.workspaceId))).toEqual([expect.objectContaining({ itemId: open.id, tagId: keep.id })]);
    expect(await taskActivity(open.id)).toEqual(openBefore);
    expect(await taskActivity(archived.id)).toEqual(archivedBefore);
    const log = await tagActivity();
    expect(log.at(-1)).toEqual({ operation: 'delete_tag', itemId: null, before: tag, after: null, revision: null, actorId: fx.actorId, traceId: null });
    expect(log.filter((entry) => entry.operation === 'delete_tag')).toHaveLength(1);
    expect((await core.listTags(fx.ctx)).items).toEqual([{ ...keep, taskCount: 1 }]);
    expect((await core.listTaskTags(fx.ctx, open.id)).items).toEqual([keep]);
  });

  it('[core:tag-delete] another workspace\'s tag is not_found and stays there', async () => {
    const other = await createCoreFixture(testDb.db, 'Another workspace');
    const theirs = await insertTag(testDb.db, { workspaceId: other.workspaceId, name: 'theirs' });

    expect(await domainErrorOf(core.deleteTag(fx.ctx, theirs.id, key()))).toEqual({ kind: 'not_found', resource: 'tag' });
    expect(await domainErrorOf(core.updateTag(fx.ctx, theirs.id, { name: 'my' }, key()))).toEqual({ kind: 'not_found', resource: 'tag' });
    expect((await tagRows(other.workspaceId)).map((row) => row.name)).toEqual(['theirs']);
  });
});

describe('[core:duplicate-tag-name] the database also refuses the repeated name', () => {
  it('[core:duplicate-tag-name] the database\'s unique index is the arbiter: inserting the same name in another case directly is refused', async () => {
    await insertTag(testDb.db, { workspaceId: fx.workspaceId, name: 'Direct' });

    await expectPostgresRefusal(insertTag(testDb.db, { workspaceId: fx.workspaceId, name: 'direct' }), { code: '23505', constraint: 'tags_name_unique_idx' });
  });
});
