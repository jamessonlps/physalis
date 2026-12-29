import { ValidationError } from '@physalis/contracts';
import { activity, comments, idempotencyKeys, tasks } from '@physalis/db';
import {
  activityOf,
  archiveTask,
  createCoreFixture,
  createTaskViaCore,
  createUserActor,
  deleteTask,
  grantAgentSession,
  holdLock,
  idempotencyEntries,
  insertCommentRow,
  openTestDb,
  taskState,
  waitFor,
  waitingSessions,
  workspaceSnapshot,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, asc, count, eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { createCore } from '../../../create-core.ts';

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
  fx = await createCoreFixture(testDb.db, 'Workspace of the comments');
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

async function task(title = 'Task') {
  return createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title });
}

const commentRows = async (taskId: string) =>
  testDb.db
    .select({
      id: comments.id,
      authorActorId: comments.authorActorId,
      bodyMd: comments.bodyMd,
      createdAt: comments.createdAt,
      editedAt: comments.editedAt,
      deletedAt: comments.deletedAt,
    })
    .from(comments)
    .where(and(eq(comments.workspaceId, fx.workspaceId), eq(comments.itemId, taskId)))
    .orderBy(asc(comments.createdAt), asc(comments.id));

const commentActivities = async (taskId: string) => (await activityOf(testDb.db, fx.workspaceId, taskId)).filter((row) => row.operation.endsWith('_comment'));

async function listAll(taskId: string, limit: number) {
  const ids: string[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 20; page += 1) {
    const result: Awaited<ReturnType<ApiCore['listComments']>> = await core.listComments(fx.ctx, taskId, cursor === null ? { limit } : { limit, cursor });
    ids.push(...result.items.map((item) => item.id));
    cursor = result.nextCursor;
    if (cursor === null) return ids;
  }
  throw new Error('the pagination did not finish');
}

describe('[core:comment-create-and-list] create and read', () => {
  it('[core:comment-create-and-list] creating records the author, the raw text and the date, and reading comes from the oldest to the newest, with the author and no session', async () => {
    const target = await task();
    const raw = '# Title\n\n- item **strong**\n<img src=x onerror=alert(1)>  \n';

    const first = await core.addComment(fx.ctx, target.id, { bodyMd: raw }, key());
    const second = await core.addComment(fx.ctx, target.id, { bodyMd: 'second' }, key());

    expect(first.replayed).toBe(false);
    expect(first.response).toMatchObject({ taskId: target.id, bodyMd: raw, session: null, editedAt: null });
    expect(first.response.author).toMatchObject({ id: fx.actorId, kind: 'user' });
    expect(new Date(first.response.createdAt).getTime()).toBeGreaterThan(Date.now() - 60_000);
    const rows = await commentRows(target.id);
    expect(rows.map((row) => row.bodyMd)).toEqual([raw, 'second']);
    expect(rows.every((row) => row.authorActorId === fx.actorId && row.deletedAt === null)).toBe(true);

    const listed = await core.listComments(fx.ctx, target.id, {});
    expect(listed.nextCursor).toBeNull();
    expect(listed.items.map((item) => item.id)).toEqual([first.response.id, second.response.id]);
    expect(listed.items[0]).toEqual(first.response);
  });

  it('[core:comment-create-and-list] reading shows the agent\'s comment with the session\'s name, and the text comes out in NFC', async () => {
    const target = await task();
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    await insertCommentRow(testDb.db, {
      workspaceId: fx.workspaceId,
      itemId: target.id,
      authorActorId: fx.agentActorId,
      sessionId: grant.sessionId,
      bodyMd: 'from the agent',
    });
    const created = await core.addComment(fx.ctx, target.id, { bodyMd: 'Café' }, key());

    const listed = await core.listComments(fx.ctx, target.id, {});

    expect(created.response.bodyMd).toBe('Café');
    expect(listed.items).toHaveLength(2);
    const agentComment = listed.items.find((item) => item.bodyMd === 'from the agent');
    expect(agentComment?.author.kind).toBe('agent');
    expect(agentComment?.session).toEqual({ id: grant.sessionId, name: 'Test connection' });
  });

  it('[core:comment-create-and-list] empty text, only spaces and text with NUL are validation on bodyMd, writing nothing', async () => {
    const target = await task();
    const before = await workspaceSnapshot(testDb.db, fx.workspaceId);

    for (const bodyMd of ['', '   \n', 'a\u0000b']) {
      const error = await domainErrorOf(core.addComment(fx.ctx, target.id, { bodyMd }, key()));
      const { issues } = ValidationError.parse(error);
      expect(issues.length).toBeGreaterThan(0);
      expect(issues.every((issue) => JSON.stringify(issue.path) === '["bodyMd"]')).toBe(true);
    }
    expect(await commentRows(target.id)).toEqual([]);
    expect(await workspaceSnapshot(testDb.db, fx.workspaceId)).toEqual(before);
  });
});

describe('[core:comment-pagination] keyset', () => {
  it('[core:comment-pagination] with equal created_at across comments, pagination neither repeats nor skips, at any page size', async () => {
    const target = await task();
    const sameInstant = new Date('2026-11-06T12:00:00.000Z');
    const inserted = [];
    for (let index = 0; index < 7; index += 1) {
      inserted.push(await insertCommentRow(testDb.db, { workspaceId: fx.workspaceId, itemId: target.id, authorActorId: fx.actorId, createdAt: sameInstant, bodyMd: `c${String(index)}` }));
    }
    const expected = inserted.map((row) => row.id).sort();

    for (const limit of [1, 2, 3, 7, 100]) {
      expect(await listAll(target.id, limit), `limit ${String(limit)}`).toEqual(expected);
    }
  });

  it('[core:comment-pagination] the cursor keeps the microseconds: comments in the same millisecond follow the database order', async () => {
    const target = await task();
    const rows = [];
    for (const micros of ['123789', '123456', '123123']) {
      const row = await insertCommentRow(testDb.db, { workspaceId: fx.workspaceId, itemId: target.id, authorActorId: fx.actorId, bodyMd: micros });
      await testDb.pool.query(`UPDATE comments SET created_at = $1::timestamptz WHERE id = $2`, [`2026-11-06T12:00:00.${micros}Z`, row.id]);
      rows.push(row);
    }

    const ordered = await listAll(target.id, 1);

    expect(ordered).toEqual([rows[2]?.id, rows[1]?.id, rows[0]?.id]);
  });

  it('[core:comment-pagination] a new comment between two reads does not shift the page; the deleted one does not count', async () => {
    const target = await task();
    const a = (await core.addComment(fx.ctx, target.id, { bodyMd: 'a' }, key())).response;
    const b = (await core.addComment(fx.ctx, target.id, { bodyMd: 'b' }, key())).response;
    const c = (await core.addComment(fx.ctx, target.id, { bodyMd: 'c' }, key())).response;
    await core.deleteComment(fx.ctx, target.id, b.id, key());

    const firstPage = await core.listComments(fx.ctx, target.id, { limit: 1 });
    const added = (await core.addComment(fx.ctx, target.id, { bodyMd: 'd' }, key())).response;
    const rest = await core.listComments(fx.ctx, target.id, { limit: 10, cursor: firstPage.nextCursor });

    expect(firstPage.items.map((item) => item.id)).toEqual([a.id]);
    expect(rest.items.map((item) => item.id)).toEqual([c.id, added.id]);
    expect(rest.nextCursor).toBeNull();
  });
});

describe('[core:idempotent-comment] the same key returns the stored response', () => {
  it('[core:idempotent-comment] repeating create, edit and delete returns the snapshot from the first time, with no extra comment or activity', async () => {
    const target = await task();
    const created = await core.addComment(fx.ctx, target.id, { bodyMd: 'original' }, 'k-create');
    const edited = await core.editComment(fx.ctx, target.id, created.response.id, { bodyMd: 'edited' }, 'k-edit');
    await core.editComment(fx.ctx, target.id, created.response.id, { bodyMd: 'edited again' }, key());
    const deleted = await core.deleteComment(fx.ctx, target.id, created.response.id, 'k-delete');
    const activitiesBefore = await commentActivities(target.id);
    const keysBefore = await idempotencyEntries(testDb.db, fx.workspaceId);

    const createdAgain = await core.addComment(fx.ctx, target.id, { bodyMd: 'original' }, 'k-create');
    const editedAgain = await core.editComment(fx.ctx, target.id, created.response.id, { bodyMd: 'edited' }, 'k-edit');
    const deletedAgain = await core.deleteComment(fx.ctx, target.id, created.response.id, 'k-delete');

    expect(createdAgain).toEqual({ response: created.response, replayed: true });
    expect(editedAgain).toEqual({ response: edited.response, replayed: true });
    expect(editedAgain.response.bodyMd).toBe('edited');
    expect(deletedAgain).toEqual({ response: deleted.response, replayed: true });
    expect(await commentRows(target.id)).toHaveLength(1);
    expect(await commentActivities(target.id)).toEqual(activitiesBefore);
    expect(await idempotencyEntries(testDb.db, fx.workspaceId)).toEqual(keysBefore);
  });

  it('[core:idempotent-comment] the same key with another request is conflict idempotency, and one operation\'s key does not count for another', async () => {
    const target = await task();
    const created = await core.addComment(fx.ctx, target.id, { bodyMd: 'one' }, 'same');

    expect(await domainErrorOf(core.addComment(fx.ctx, target.id, { bodyMd: 'other' }, 'same'))).toEqual({ kind: 'conflict', reason: 'idempotency' });
    expect(await domainErrorOf(core.addComment(fx.ctx, (await task('Other')).id, { bodyMd: 'one' }, 'same'))).toEqual({ kind: 'conflict', reason: 'idempotency' });
    expect((await core.editComment(fx.ctx, target.id, created.response.id, { bodyMd: 'new' }, 'same')).replayed).toBe(false);
    expect(await commentRows(target.id)).toHaveLength(1);
  });

  it('[core:idempotent-comment] the same key at the same time creates one comment and one activity only', async () => {
    const target = await task();

    const results = await Promise.all(Array.from({ length: 5 }, () => core.addComment(fx.ctx, target.id, { bodyMd: 'race' }, 'race')));

    expect(results.filter((result) => !result.replayed)).toHaveLength(1);
    expect(new Set(results.map((result) => result.response.id)).size).toBe(1);
    expect(await commentRows(target.id)).toHaveLength(1);
    expect((await commentActivities(target.id)).filter((row) => row.operation === 'add_comment')).toHaveLength(1);
    const [keys] = await testDb.db
      .select({ total: count() })
      .from(idempotencyKeys)
      .where(and(eq(idempotencyKeys.workspaceId, fx.workspaceId), eq(idempotencyKeys.operation, 'add_comment')));
    expect(keys?.total).toBe(1);
  });
});

describe('[core:comment-only-author-edits] editing and deleting', () => {
  it('[core:comment-only-author-edits] editing and deleting another person\'s comment or an agent\'s gives forbidden and nothing changes', async () => {
    const target = await task();
    const other = await createUserActor(testDb.db, { workspaceId: fx.workspaceId });
    const byOther = await insertCommentRow(testDb.db, { workspaceId: fx.workspaceId, itemId: target.id, authorActorId: other.actor.id, bodyMd: 'from another person' });
    const byAgent = await insertCommentRow(testDb.db, { workspaceId: fx.workspaceId, itemId: target.id, authorActorId: fx.agentActorId, bodyMd: 'from the agent' });
    const before = await commentRows(target.id);
    const snapshot = await workspaceSnapshot(testDb.db, fx.workspaceId);

    for (const row of [byOther, byAgent]) {
      expect(await domainErrorOf(core.editComment(fx.ctx, target.id, row.id, { bodyMd: 'invaded' }, key()))).toEqual({ kind: 'forbidden' });
      expect(await domainErrorOf(core.deleteComment(fx.ctx, target.id, row.id, key()))).toEqual({ kind: 'forbidden' });
    }

    expect(await commentRows(target.id)).toEqual(before);
    expect(await workspaceSnapshot(testDb.db, fx.workspaceId)).toEqual(snapshot);
  });

  it('[core:comment-only-author-edits] the author edits (edited_at changes) and deletes their own; another person also edits theirs', async () => {
    const target = await task();
    const other = await createUserActor(testDb.db, { workspaceId: fx.workspaceId });
    const mine = (await core.addComment(fx.ctx, target.id, { bodyMd: 'mine' }, key())).response;
    const theirs = (await core.addComment({ ...fx.ctx, actorId: other.actor.id }, target.id, { bodyMd: 'theirs' }, key())).response;

    const edited = await core.editComment(fx.ctx, target.id, mine.id, { bodyMd: 'mine, edited' }, key());
    await core.editComment({ ...fx.ctx, actorId: other.actor.id }, target.id, theirs.id, { bodyMd: 'theirs, edited' }, key());

    expect(edited.response).toMatchObject({ id: mine.id, bodyMd: 'mine, edited', createdAt: mine.createdAt });
    expect(edited.response.editedAt).not.toBeNull();
    const rows = await commentRows(target.id);
    expect(rows.map((row) => row.bodyMd).sort()).toEqual(['mine, edited', 'theirs, edited']);
  });

  it('[core:comment-only-author-edits] the comment from another task of the route is not_found; an invalid comment id is validation', async () => {
    const target = await task();
    const elsewhere = await task('Other');
    const created = (await core.addComment(fx.ctx, elsewhere.id, { bodyMd: 'in another' }, key())).response;

    expect(await domainErrorOf(core.editComment(fx.ctx, target.id, created.id, { bodyMd: 'x' }, key()))).toEqual({ kind: 'not_found', resource: 'comment' });
    expect(await domainErrorOf(core.deleteComment(fx.ctx, target.id, created.id, key()))).toEqual({ kind: 'not_found', resource: 'comment' });
    expect(await domainErrorOf(core.deleteComment(fx.ctx, target.id, 'x', key()))).toMatchObject({ kind: 'validation', issues: [{ path: ['commentId'] }] });
    expect((await commentRows(elsewhere.id))[0]?.deletedAt).toBeNull();
  });
});

describe('[core:comment-agent-forbidden] agent does not write comments', () => {
  it('[core:comment-agent-forbidden] agent does not create, edit or delete, and nothing is written (not even the key)', async () => {
    const target = await task();
    const mine = (await core.addComment(fx.ctx, target.id, { bodyMd: 'mine' }, key())).response;
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const agentCtx = { ...fx.ctx, actorId: fx.agentActorId, sessionId: grant.sessionId };
    const before = await workspaceSnapshot(testDb.db, fx.workspaceId);
    const rowsBefore = await commentRows(target.id);

    expect(await domainErrorOf(core.addComment(agentCtx, target.id, { bodyMd: 'from the agent' }, key()))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.editComment(agentCtx, target.id, mine.id, { bodyMd: 'x' }, key()))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.deleteComment(agentCtx, target.id, mine.id, key()))).toEqual({ kind: 'forbidden' });

    expect(await commentRows(target.id)).toEqual(rowsBefore);
    expect(await workspaceSnapshot(testDb.db, fx.workspaceId)).toEqual(before);
  });

  it('[core:comment-agent-forbidden] reading is valid for the agent', async () => {
    const target = await task();
    await core.addComment(fx.ctx, target.id, { bodyMd: 'visible' }, key());

    const listed = await core.listComments({ ...fx.ctx, actorId: fx.agentActorId }, target.id, {});

    expect(listed.items.map((item) => item.bodyMd)).toEqual(['visible']);
  });
});

describe('[core:comment-does-not-change-revision] the task is not touched', () => {
  it('[core:comment-does-not-change-revision] creating, editing and deleting leave revision, updated_at, tasks and updatedByActorId as they were, and an update_task with the revision read before goes through', async () => {
    const target = await task();
    const other = await createUserActor(testDb.db, { workspaceId: fx.workspaceId });
    const stateBefore = await taskState(testDb.db, fx.workspaceId, target.id);
    const readBefore = await core.getTask(fx.ctx, target.id);
    const [rowBefore] = await testDb.db.select().from(tasks).where(and(eq(tasks.workspaceId, fx.workspaceId), eq(tasks.itemId, target.id)));

    const created = (await core.addComment({ ...fx.ctx, actorId: other.actor.id }, target.id, { bodyMd: 'one' }, key())).response;
    await core.editComment({ ...fx.ctx, actorId: other.actor.id }, target.id, created.id, { bodyMd: 'two' }, key());
    await core.deleteComment({ ...fx.ctx, actorId: other.actor.id }, target.id, created.id, key());

    expect(await taskState(testDb.db, fx.workspaceId, target.id)).toEqual(stateBefore);
    const [rowAfter] = await testDb.db.select().from(tasks).where(and(eq(tasks.workspaceId, fx.workspaceId), eq(tasks.itemId, target.id)));
    expect(rowAfter).toEqual(rowBefore);
    const readAfter = await core.getTask(fx.ctx, target.id);
    expect(readAfter.revision).toBe(readBefore.revision);
    expect(readAfter.updatedByActorId).toBe(readBefore.updatedByActorId);
    const updated = await core.updateTask(fx.ctx, { taskId: target.id, expectedRevision: readBefore.revision, changes: { title: 'New title' } }, key());
    expect(updated.response.revision).toBe(readBefore.revision + 1);
  });
});

describe('[core:comment-logical-delete] deleting is logical', () => {
  it('[core:comment-logical-delete] the row stays in the database with deleted_at, disappears from reads, and editing or deleting again is not_found even with another key', async () => {
    const target = await task();
    const keep = (await core.addComment(fx.ctx, target.id, { bodyMd: 'stays' }, key())).response;
    const gone = (await core.addComment(fx.ctx, target.id, { bodyMd: 'some' }, key())).response;

    const deleted = await core.deleteComment(fx.ctx, target.id, gone.id, key());

    expect(deleted).toEqual({ response: { id: gone.id }, replayed: false });
    const rows = await commentRows(target.id);
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.id === gone.id)?.deletedAt).toBeInstanceOf(Date);
    expect(rows.find((row) => row.id === gone.id)?.bodyMd).toBe('some');
    expect((await core.listComments(fx.ctx, target.id, {})).items.map((item) => item.id)).toEqual([keep.id]);
    expect(await domainErrorOf(core.editComment(fx.ctx, target.id, gone.id, { bodyMd: 'revives' }, key()))).toEqual({ kind: 'not_found', resource: 'comment' });
    expect(await domainErrorOf(core.deleteComment(fx.ctx, target.id, gone.id, key()))).toEqual({ kind: 'not_found', resource: 'comment' });
    expect((await commentRows(target.id)).find((row) => row.id === gone.id)?.bodyMd).toBe('some');
  });
});

describe('[core:comment-activity] activity per operation', () => {
  it('[core:comment-activity] one activity per operation, with the actor and the task\'s item, null revision, no session and no text', async () => {
    const target = await task();
    const secret = 'confidential-text-of-the-comment';

    const created = (await core.addComment(fx.ctx, target.id, { bodyMd: secret }, key())).response;
    await core.editComment(fx.ctx, target.id, created.id, { bodyMd: `${secret} edited` }, key());
    await core.deleteComment(fx.ctx, target.id, created.id, key());

    const rows = await testDb.db
      .select({ operation: activity.operation, actorId: activity.actorId, itemId: activity.itemId, revision: activity.revision, sessionId: activity.sessionId, before: activity.before, after: activity.after })
      .from(activity)
      .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.itemId, target.id)))
      .orderBy(asc(activity.createdAt), asc(activity.id));
    const commentRowsOnly = rows.filter((row) => row.operation.endsWith('_comment'));
    expect(commentRowsOnly.map((row) => row.operation)).toEqual(['add_comment', 'edit_comment', 'delete_comment']);
    for (const row of commentRowsOnly) {
      expect(row).toMatchObject({ actorId: fx.actorId, itemId: target.id, revision: null, sessionId: null });
    }
    expect(commentRowsOnly.map((row) => [row.before, row.after])).toEqual([
      [null, { commentId: created.id }],
      [{ commentId: created.id }, { commentId: created.id }],
      [{ commentId: created.id }, null],
    ]);
    expect(JSON.stringify(rows)).not.toContain('confidential');
  });

  it('[core:comment-activity] editing with the current text writes nothing (neither edited_at nor activity); the task\'s history shows the three with no changes', async () => {
    const target = await task();
    const created = (await core.addComment(fx.ctx, target.id, { bodyMd: 'same' }, key())).response;
    const rowsBefore = await commentRows(target.id);
    const activitiesBefore = await commentActivities(target.id);

    const same = await core.editComment(fx.ctx, target.id, created.id, { bodyMd: 'same' }, key());

    expect(same.replayed).toBe(false);
    expect(same.response).toEqual(created);
    expect(await commentRows(target.id)).toEqual(rowsBefore);
    expect(await commentActivities(target.id)).toEqual(activitiesBefore);
    await core.editComment(fx.ctx, target.id, created.id, { bodyMd: 'different' }, key());
    await core.deleteComment(fx.ctx, target.id, created.id, key());
    const history = await core.listTaskActivity(fx.ctx, target.id, {});
    const commentEntries = history.items.filter((entry) => entry.operation.endsWith('_comment'));
    expect(commentEntries.map((entry) => entry.operation)).toEqual(['add_comment', 'edit_comment', 'delete_comment']);
    expect(commentEntries.every((entry) => entry.changes.length === 0 && entry.detail === null && entry.revision === null)).toBe(true);
  });
});

describe('[core:comment-other-workspace] isolation', () => {
  it('[core:comment-other-workspace] a task or comment from another workspace is not_found, without leaking anything', async () => {
    const target = await task();
    const created = (await core.addComment(fx.ctx, target.id, { bodyMd: 'mine' }, key())).response;
    const foreign = await createCoreFixture(testDb.db, 'Another workspace of the comments');
    const foreignTask = await createTaskViaCore(testDb.db, { workspaceId: foreign.workspaceId, actorId: foreign.actorId, listId: foreign.listId, title: 'From outside' });
    const foreignComment = (await core.addComment(foreign.ctx, foreignTask.id, { bodyMd: 'from outside' }, key())).response;
    const snapshot = await workspaceSnapshot(testDb.db, fx.workspaceId);
    const foreignSnapshot = await workspaceSnapshot(testDb.db, foreign.workspaceId);

    const notFoundTask = { kind: 'not_found', resource: 'task' };
    expect(await domainErrorOf(core.listComments(fx.ctx, foreignTask.id, {}))).toEqual(notFoundTask);
    expect(await domainErrorOf(core.addComment(fx.ctx, foreignTask.id, { bodyMd: 'x' }, key()))).toEqual(notFoundTask);
    expect(await domainErrorOf(core.editComment(fx.ctx, foreignTask.id, foreignComment.id, { bodyMd: 'x' }, key()))).toEqual(notFoundTask);
    expect(await domainErrorOf(core.deleteComment(fx.ctx, foreignTask.id, foreignComment.id, key()))).toEqual(notFoundTask);
    const notFoundComment = { kind: 'not_found', resource: 'comment' };
    expect(await domainErrorOf(core.editComment(fx.ctx, target.id, foreignComment.id, { bodyMd: 'x' }, key()))).toEqual(notFoundComment);
    expect(await domainErrorOf(core.deleteComment(foreign.ctx, foreignTask.id, created.id, key()))).toEqual(notFoundComment);
    expect(await domainErrorOf(core.listComments({ ...foreign.ctx, actorId: fx.actorId }, foreignTask.id, {}))).toEqual({ kind: 'forbidden' });

    expect(await workspaceSnapshot(testDb.db, fx.workspaceId)).toEqual(snapshot);
    expect(await workspaceSnapshot(testDb.db, foreign.workspaceId)).toEqual(foreignSnapshot);
    expect((await core.listComments(foreign.ctx, foreignTask.id, {})).items.map((item) => item.bodyMd)).toEqual(['from outside']);
  });
});

describe('[core:comment-archived-task] archived or deleted task', () => {
  it('[core:comment-archived-task] writing to an archived task gives task_archived in the three writes; reading is not_found; a deleted one is not_found in everything', async () => {
    const archived = await task('Archived one');
    const deleted = await task('Deleted one');
    const comment = (await core.addComment(fx.ctx, archived.id, { bodyMd: 'before archiving' }, key())).response;
    const deletedComment = (await core.addComment(fx.ctx, deleted.id, { bodyMd: 'before deleting' }, key())).response;
    await archiveTask(testDb.db, archived.id);
    await deleteTask(testDb.db, deleted.id);
    const snapshot = await workspaceSnapshot(testDb.db, fx.workspaceId);

    const taskArchived = { kind: 'validation', issues: [{ path: ['taskId'], code: 'task_archived' }] };
    expect(await domainErrorOf(core.addComment(fx.ctx, archived.id, { bodyMd: 'new' }, key()))).toEqual(taskArchived);
    expect(await domainErrorOf(core.editComment(fx.ctx, archived.id, comment.id, { bodyMd: 'new' }, key()))).toEqual(taskArchived);
    expect(await domainErrorOf(core.deleteComment(fx.ctx, archived.id, comment.id, key()))).toEqual(taskArchived);
    const notFoundTask = { kind: 'not_found', resource: 'task' };
    expect(await domainErrorOf(core.listComments(fx.ctx, archived.id, {}))).toEqual(notFoundTask);
    expect(await domainErrorOf(core.listComments(fx.ctx, deleted.id, {}))).toEqual(notFoundTask);
    expect(await domainErrorOf(core.addComment(fx.ctx, deleted.id, { bodyMd: 'new' }, key()))).toEqual(notFoundTask);
    expect(await domainErrorOf(core.editComment(fx.ctx, deleted.id, deletedComment.id, { bodyMd: 'new' }, key()))).toEqual(notFoundTask);
    expect(await domainErrorOf(core.deleteComment(fx.ctx, deleted.id, deletedComment.id, key()))).toEqual(notFoundTask);
    expect(await domainErrorOf(core.addComment(fx.ctx, randomUUID(), { bodyMd: 'new' }, key()))).toEqual(notFoundTask);

    expect(await workspaceSnapshot(testDb.db, fx.workspaceId)).toEqual(snapshot);
  });

  it('[core:comment-archived-task] a subtask receives a comment', async () => {
    const parent = await task('Parent');
    const child = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Child', parentTaskId: parent.id });

    expect((await core.addComment(fx.ctx, child.id, { bodyMd: 'in the child' }, key())).response.taskId).toBe(child.id);
  });
});

describe('[core:concurrent-comment-edit-and-delete] editing and deleting at the same time', () => {
  it('[core:concurrent-comment-edit-and-delete] the deletion in progress makes the edit wait and, once confirmed, the edit is not_found and brings nothing back', async () => {
    const target = await task();
    const created = (await core.addComment(fx.ctx, target.id, { bodyMd: 'disputed' }, key())).response;
    const held = await holdLock(testDb.db, (tx) =>
      tx.update(comments).set({ deletedAt: sql`clock_timestamp()` }).where(and(eq(comments.workspaceId, fx.workspaceId), eq(comments.id, created.id))),
    );

    const edit = domainErrorOf(core.editComment(fx.ctx, target.id, created.id, { bodyMd: 'too late' }, key()));
    await waitFor(async () => (await waitingSessions(testDb.pool, 'transactionid')) >= 1, { timeoutMs: 10_000, description: 'the write waits for the lock' });
    await held.release();

    expect(await edit).toEqual({ kind: 'not_found', resource: 'comment' });
    const [row] = await commentRows(target.id);
    expect(row).toMatchObject({ bodyMd: 'disputed', editedAt: null });
    expect(row?.deletedAt).toBeInstanceOf(Date);
    expect(await commentActivities(target.id)).toHaveLength(1);
  });

  it('[core:concurrent-comment-edit-and-delete] the edit in progress makes the deletion wait, and the deletion takes effect after it', async () => {
    const target = await task();
    const created = (await core.addComment(fx.ctx, target.id, { bodyMd: 'disputed' }, key())).response;
    const held = await holdLock(testDb.db, (tx) =>
      tx.update(comments).set({ bodyMd: 'edited from outside' }).where(and(eq(comments.workspaceId, fx.workspaceId), eq(comments.id, created.id))),
    );

    const removal = core.deleteComment(fx.ctx, target.id, created.id, key());
    await waitFor(async () => (await waitingSessions(testDb.pool, 'transactionid')) >= 1, { timeoutMs: 10_000, description: 'the write waits for the lock' });
    await held.release();

    expect((await removal).response).toEqual({ id: created.id });
    expect((await core.listComments(fx.ctx, target.id, {})).items).toEqual([]);
    expect((await commentRows(target.id))[0]).toMatchObject({ bodyMd: 'edited from outside' });
  });

  it('[core:concurrent-comment-edit-and-delete] simultaneous edit and delete end coherent: deleted, and the edit either happened before or was not_found, never a database error', async () => {
    for (let round = 0; round < 8; round += 1) {
      const target = await task(`Race ${String(round)}`);
      const created = (await core.addComment(fx.ctx, target.id, { bodyMd: 'original' }, key())).response;

      const [edit, removal] = await Promise.allSettled([
        core.editComment(fx.ctx, target.id, created.id, { bodyMd: `edited ${String(round)}` }, key()),
        core.deleteComment(fx.ctx, target.id, created.id, key()),
      ]);

      expect(removal.status, `round ${String(round)}`).toBe('fulfilled');
      if (edit.status === 'rejected') {
        expect(edit.reason).toBeInstanceOf(DomainFailure);
        expect(edit.reason instanceof DomainFailure ? edit.reason.error : null).toEqual({ kind: 'not_found', resource: 'comment' });
      }
      const [row] = await commentRows(target.id);
      expect(row?.deletedAt).toBeInstanceOf(Date);
      expect(row?.bodyMd).toBe(edit.status === 'fulfilled' ? `edited ${String(round)}` : 'original');
      expect((await core.listComments(fx.ctx, target.id, {})).items).toEqual([]);
    }
  });
});
