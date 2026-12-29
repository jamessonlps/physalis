import type { TaskOutput } from '@physalis/contracts';
import { activity, agentSessions, comments, lists } from '@physalis/db';
import {
  createCoreFixture,
  endSession,
  grantAgentSession,
  holdLock,
  issueConnection,
  openTestDb,
  taskState,
  waitFor,
  waitingSessions,
  type AgentGrant,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore as Core } from '../../../api-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { createCore } from '../../../create-core.ts';

let testDb: TestDb;
let core: Core;
let fx: CoreFixture;

const TRACE = '0af7651916cd43dd8448eb211c80319c';

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Undo cleanup workspace');
});

type AgentCtx = AgentGrant['ctx'];

async function agentSession(run: (agent: AgentCtx) => Promise<void>): Promise<string> {
  const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
  await run(grant.ctx);
  await endSession(core, fx.ctx, grant.sessionId);
  return grant.sessionId;
}

async function create(ctx: AgentCtx | CoreFixture['ctx'], title: string, listId: string = fx.listId): Promise<TaskOutput> {
  const { response } = await core.createTask(ctx, { listId, title }, randomUUID());
  return core.getTask(fx.ctx, response.id);
}

async function agentComment(ctx: AgentCtx, taskId: string, bodyMd: string): Promise<string> {
  return (await core.addAgentComment(ctx, taskId, { bodyMd }, randomUUID())).response.id;
}

function undo(sessionId: string, key: string = randomUUID()) {
  return core.undoAgentSession({ ...fx.ctx, traceId: TRACE }, sessionId, key);
}

async function domainErrorOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should refuse');
}

async function undoEntries() {
  return testDb.db
    .select({
      itemId: activity.itemId,
      actorId: activity.actorId,
      sessionId: activity.sessionId,
      before: activity.before,
      after: activity.after,
      revision: activity.revision,
      traceId: activity.traceId,
      compensatedActivityId: activity.compensatedActivityId,
    })
    .from(activity)
    .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.operation, 'undo_session'), eq(activity.actorId, fx.actorId)))
    .orderBy(asc(activity.createdAt), asc(activity.id));
}

async function sessionActivityFor(sessionId: string, key: 'commentId' | 'id', id: string): Promise<string> {
  const rows = await testDb.db
    .select({ id: activity.id, after: activity.after })
    .from(activity)
    .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.sessionId, sessionId)));
  const found = rows.find((row) => typeof row.after === 'object' && row.after !== null && key in row.after && Object.entries(row.after).some(([name, value]) => name === key && value === id));
  if (found === undefined) throw new Error('session activity missing');
  return found.id;
}

async function deletedComments(ids: readonly string[]): Promise<Record<string, boolean>> {
  const rows = await testDb.db.select({ id: comments.id, deletedAt: comments.deletedAt }).from(comments).where(inArray(comments.id, [...ids]));
  return Object.fromEntries(rows.map((row) => [row.id, row.deletedAt !== null]));
}

const isArchived = async (table: 'spaces' | 'folders' | 'lists', id: string) =>
  (await testDb.pool.query<{ archived: boolean }>(`SELECT archived_at IS NOT NULL AS archived FROM ${table} WHERE id = $1`, [id])).rows[0]?.archived;

describe('[core:undo-session-comments] the session\'s comments', () => {
  it('[core:undo-session-comments] deletes only the session\'s comments, without touching the revision; the person\'s and another session\'s stay', async () => {
    const existing = await create(fx.ctx, 'Contract');
    const longBody = `First line\n\n${'text '.repeat(40)}`;
    let commentOnExisting = '';
    let commentOnImported = '';
    let imported: TaskOutput | undefined;
    const sessionId = await agentSession(async (agent) => {
      commentOnExisting = await agentComment(agent, existing.id, longBody);
      imported = await create(agent, 'Imported');
      commentOnImported = await agentComment(agent, imported.id, 'In the imported one');
    });
    if (imported === undefined) throw new Error('task missing');
    const personComment = (await core.addComment(fx.ctx, existing.id, { bodyMd: 'From the person' }, randomUUID())).response.id;
    let otherSessionComment = '';
    await agentSession(async (agent) => {
      otherSessionComment = await agentComment(agent, existing.id, 'From another session');
    });
    const existingBefore = await taskState(testDb.db, fx.workspaceId, existing.id);

    const preview = await core.previewUndoAgentSession(fx.ctx, sessionId);
    expect(preview.comments).toEqual([
      { commentId: commentOnExisting, taskId: existing.id, taskRef: existing.ref, excerpt: `${`First line ${'text '.repeat(40)}`.slice(0, 119).trimEnd()}…`, effect: 'delete', reason: 'comment_by_session' },
      { commentId: commentOnImported, taskId: imported.id, taskRef: imported.ref, excerpt: 'In the imported one', effect: 'delete', reason: 'comment_by_session' },
    ].sort((a, b) => (a.commentId < b.commentId ? -1 : 1)));
    expect(preview.comments[0]?.excerpt.length).toBeLessThanOrEqual(120);

    const first = await undo(sessionId, 'undo-comments');

    expect(first.response.comments).toEqual(preview.comments);
    expect(first.response.items.map((item) => [item.itemId, item.effect])).toEqual([[imported.id, 'archive']]);
    expect(await deletedComments([commentOnExisting, commentOnImported, personComment, otherSessionComment])).toEqual({
      [commentOnExisting]: true,
      [commentOnImported]: true,
      [personComment]: false,
      [otherSessionComment]: false,
    });
    expect(await taskState(testDb.db, fx.workspaceId, existing.id)).toEqual(existingBefore);
    expect((await core.listComments(fx.ctx, existing.id, {})).items.map((entry) => entry.id)).toEqual([personComment, otherSessionComment]);
    const commentUndo = (await undoEntries()).filter((entry) => entry.before !== null && typeof entry.before === 'object' && 'commentId' in entry.before);
    expect(commentUndo).toEqual(
      expect.arrayContaining([
        {
          itemId: null,
          actorId: fx.actorId,
          sessionId: null,
          before: { commentId: commentOnExisting, taskId: existing.id },
          after: null,
          revision: null,
          traceId: TRACE,
          compensatedActivityId: await sessionActivityFor(sessionId, 'commentId', commentOnExisting),
        },
        {
          itemId: null,
          actorId: fx.actorId,
          sessionId: null,
          before: { commentId: commentOnImported, taskId: imported.id },
          after: null,
          revision: null,
          traceId: TRACE,
          compensatedActivityId: await sessionActivityFor(sessionId, 'commentId', commentOnImported),
        },
      ]),
    );
    expect(commentUndo).toHaveLength(2);
    expect((await core.listTaskActivity(fx.ctx, existing.id, {})).items.map((entry) => entry.operation)).not.toContain('undo_session');

    const again = await undo(sessionId, 'undo-comments');
    expect(again).toEqual({ response: first.response, replayed: true });
    const other = await undo(sessionId, 'undo-new-again');
    expect(other.response).toEqual({ sessionId, items: [], comments: [], docs: [], containers: [], renames: [], moves: [], alreadyUndone: 3 });
    expect(await undoEntries()).toHaveLength(3);
  });

  it('[core:undo-session-comments] a session of comments only, after being undone, shows as undone', async () => {
    const existing = await create(fx.ctx, 'Only comment');
    const sessionId = await agentSession(async (agent) => {
      await agentComment(agent, existing.id, 'Single');
    });

    await undo(sessionId);

    expect(await core.previewUndoAgentSession(fx.ctx, sessionId)).toEqual({ sessionId, items: [], comments: [], docs: [], containers: [], renames: [], moves: [], alreadyUndone: 1 });
  });
});

describe('[core:undo-empty-container-archived] containers that end up empty', () => {
  it('[core:undo-empty-container-archived] the session\'s space, folder and list, whose tasks the undo archives, are archived bottom-up', async () => {
    const ids = { space: '', folder: '', list: '' };
    const tasks: TaskOutput[] = [];
    const sessionId = await agentSession(async (agent) => {
      ids.space = (await core.createSpace(agent, { name: 'Imported' }, randomUUID())).response.id;
      ids.folder = (await core.createFolder(agent, { spaceId: ids.space, name: 'Folder' }, randomUUID())).response.id;
      ids.list = (await core.createList(agent, { spaceId: ids.space, folderId: ids.folder, name: 'List' }, randomUUID())).response.id;
      const parent = await create(agent, 'Parent', ids.list);
      tasks.push(parent);
      const { response } = await core.createTask(agent, { listId: ids.list, title: 'Child', parentTaskId: parent.id }, randomUUID());
      tasks.push(await core.getTask(fx.ctx, response.id));
    });

    const preview = await core.previewUndoAgentSession(fx.ctx, sessionId);
    const expected = [
      { kind: 'list', id: ids.list, name: 'List', effect: 'archive', reason: 'created_by_session' },
      { kind: 'folder', id: ids.folder, name: 'Folder', effect: 'archive', reason: 'created_by_session' },
      { kind: 'space', id: ids.space, name: 'Imported', effect: 'archive', reason: 'created_by_session' },
    ];
    expect(preview.containers).toEqual(expected);

    const { response } = await undo(sessionId);

    expect(response.containers).toEqual(expected);
    expect(response.items.map((item) => item.effect)).toEqual(['archive', 'archive']);
    expect([await isArchived('lists', ids.list), await isArchived('folders', ids.folder), await isArchived('spaces', ids.space)]).toEqual([true, true, true]);
    const containerUndo = (await undoEntries()).filter((entry) => entry.before !== null && typeof entry.before === 'object' && 'kind' in entry.before);
    expect(containerUndo).toEqual([
      { itemId: null, actorId: fx.actorId, sessionId: null, before: { kind: 'list', id: ids.list }, after: null, revision: null, traceId: TRACE, compensatedActivityId: await sessionActivityFor(sessionId, 'id', ids.list) },
      { itemId: null, actorId: fx.actorId, sessionId: null, before: { kind: 'folder', id: ids.folder }, after: null, revision: null, traceId: TRACE, compensatedActivityId: await sessionActivityFor(sessionId, 'id', ids.folder) },
      { itemId: null, actorId: fx.actorId, sessionId: null, before: { kind: 'space', id: ids.space }, after: null, revision: null, traceId: TRACE, compensatedActivityId: await sessionActivityFor(sessionId, 'id', ids.space) },
    ]);
    expect(await core.previewUndoAgentSession(fx.ctx, sessionId)).toEqual({ sessionId, items: [], comments: [], docs: [], containers: [], renames: [], moves: [], alreadyUndone: 5 });
    expect((await core.getHierarchy(fx.ctx)).spaces.map((space) => space.id)).toEqual([fx.spaceId]);
  });
});

describe('[core:undo-container-with-preserved-child] containers with content', () => {
  it('[core:undo-container-with-preserved-child] the person\'s task, a preserved task or an outside list keep the container and the parents; in a later undo it is evaluated again', async () => {
    const ids = { spaceA: '', listA: '', spaceB: '', folderB: '', spaceC: '', listC: '' };
    let preserved: TaskOutput | undefined;
    const sessionId = await agentSession(async (agent) => {
      ids.spaceA = (await core.createSpace(agent, { name: 'A' }, randomUUID())).response.id;
      ids.listA = (await core.createList(agent, { spaceId: ids.spaceA, name: 'List A' }, randomUUID())).response.id;
      preserved = await create(agent, 'Changed after', ids.listA);
      ids.spaceB = (await core.createSpace(agent, { name: 'B' }, randomUUID())).response.id;
      ids.folderB = (await core.createFolder(agent, { spaceId: ids.spaceB, name: 'Folder B' }, randomUUID())).response.id;
      ids.spaceC = (await core.createSpace(agent, { name: 'C' }, randomUUID())).response.id;
      ids.listC = (await core.createList(agent, { spaceId: ids.spaceC, name: 'List C' }, randomUUID())).response.id;
    });
    if (preserved === undefined) throw new Error('task missing');
    await core.updateTask(fx.ctx, { taskId: preserved.id, expectedRevision: preserved.revision, changes: { title: 'From the person now' } }, randomUUID());
    const outsideList = (await core.createList(fx.ctx, { spaceId: ids.spaceB, folderId: ids.folderB, name: 'From outside' }, randomUUID())).response.id;
    const personTask = await create(fx.ctx, 'From the person', ids.listC);

    const keep = (kind: string, id: string, name: string) => ({ kind, id, name, effect: 'preserve', reason: 'container_not_empty' });
    const expected = [
      keep('list', ids.listA, 'List A'),
      keep('list', ids.listC, 'List C'),
      keep('folder', ids.folderB, 'Folder B'),
      keep('space', ids.spaceA, 'A'),
      keep('space', ids.spaceB, 'B'),
      keep('space', ids.spaceC, 'C'),
    ];
    expect((await core.previewUndoAgentSession(fx.ctx, sessionId)).containers).toEqual(expected);

    const first = await undo(sessionId);

    expect(first.response.containers).toEqual(expected);
    expect(first.response.items.map((item) => [item.itemId, item.effect, item.reason])).toEqual([[preserved.id, 'preserve', 'changed_after_session']]);
    for (const [table, id] of [['lists', ids.listA], ['lists', ids.listC], ['folders', ids.folderB], ['spaces', ids.spaceB]] as const) {
      expect(await isArchived(table, id)).toBe(false);
    }
    expect(await isArchived('lists', outsideList)).toBe(false);
    expect(await undoEntries()).toEqual([]);

    await testDb.pool.query('UPDATE items SET deleted_at = now() WHERE id = $1', [personTask.id]);
    const later = await core.previewUndoAgentSession(fx.ctx, sessionId);
    expect(later.containers).toEqual([
      keep('list', ids.listA, 'List A'),
      { kind: 'list', id: ids.listC, name: 'List C', effect: 'archive', reason: 'created_by_session' },
      keep('folder', ids.folderB, 'Folder B'),
      keep('space', ids.spaceA, 'A'),
      keep('space', ids.spaceB, 'B'),
      { kind: 'space', id: ids.spaceC, name: 'C', effect: 'archive', reason: 'created_by_session' },
    ]);
    const second = await undo(sessionId);
    expect(second.response.containers).toEqual(later.containers);
    expect([await isArchived('lists', ids.listC), await isArchived('spaces', ids.spaceC)]).toEqual([true, true]);
    expect((await core.previewUndoAgentSession(fx.ctx, sessionId)).alreadyUndone).toBe(2);
  });
});

describe('[core:archived-container-outside-hierarchy] container archived by the undo', () => {
  it('[core:archived-container-outside-hierarchy] it disappears from the hierarchy, and creating, moving, filtering or using it as a root gives not_found', async () => {
    const ids = { space: '', folder: '', list: '' };
    const sessionId = await agentSession(async (agent) => {
      ids.space = (await core.createSpace(agent, { name: 'Empty' }, randomUUID())).response.id;
      ids.folder = (await core.createFolder(agent, { spaceId: fx.spaceId, name: 'Empty folder' }, randomUUID())).response.id;
      ids.list = (await core.createList(agent, { spaceId: fx.spaceId, folderId: ids.folder, name: 'List empty' }, randomUUID())).response.id;
    });
    const task = await create(fx.ctx, 'To move');

    await undo(sessionId);

    const hierarchy = await core.getHierarchy(fx.ctx);
    expect(hierarchy.spaces.map((space) => space.id)).toEqual([fx.spaceId]);
    expect(hierarchy.spaces[0]?.folders).toEqual([]);
    expect(hierarchy.spaces[0]?.lists.map((list) => list.id)).toEqual([fx.listId]);

    expect(await domainErrorOf(core.createTask(fx.ctx, { listId: ids.list, title: 'Does not go in' }, randomUUID()))).toEqual({ kind: 'not_found', resource: 'list' });
    expect(await domainErrorOf(core.createFolder(fx.ctx, { spaceId: ids.space, name: 'Does not go in' }, randomUUID()))).toEqual({ kind: 'not_found', resource: 'space' });
    expect(await domainErrorOf(core.createList(fx.ctx, { spaceId: ids.space, name: 'Does not go in' }, randomUUID()))).toEqual({ kind: 'not_found', resource: 'space' });
    expect(await domainErrorOf(core.createList(fx.ctx, { spaceId: fx.spaceId, folderId: ids.folder, name: 'Does not go in' }, randomUUID()))).toEqual({ kind: 'not_found', resource: 'folder' });
    expect(
      await domainErrorOf(core.moveTasks(fx.ctx, { tasks: [{ taskId: task.id, expectedRevision: task.revision }], toListId: ids.list }, randomUUID())),
    ).toEqual({ kind: 'not_found', resource: 'list' });
    expect(await domainErrorOf(core.searchTasks(fx.ctx, { q: 'move', listIds: [ids.list] }))).toEqual({ kind: 'not_found', resource: 'list' });
    for (const [root, resource] of [
      [{ kind: 'space', id: ids.space }, 'space'],
      [{ kind: 'folder', id: ids.folder }, 'folder'],
      [{ kind: 'list', id: ids.list }, 'list'],
    ] as const) {
      expect(await domainErrorOf(issueConnection(core, fx.ctx, { name: 'Archived place', scopes: [], places: [root] }))).toEqual({ kind: 'not_found', resource });
    }
    expect((await core.listTasks(fx.ctx, { listId: ids.list })).total).toBe(0);
  });
});

describe('[core:undo-container-concurrent-with-creation] undo and task creation in the session\'s list', () => {
  async function emptyListSession(): Promise<{ sessionId: string; listId: string }> {
    let listId = '';
    const sessionId = await agentSession(async (agent) => {
      listId = (await core.createList(agent, { spaceId: fx.spaceId, name: 'Contested' }, randomUUID())).response.id;
    });
    return { sessionId, listId };
  }

  async function waitForWaiting(total: number, description: string): Promise<void> {
    await waitFor(
      async () =>
        (await waitingSessions(testDb.pool, 'transactionid')) +
          (await waitingSessions(testDb.pool, 'tuple')) +
          (await waitingSessions(testDb.pool, 'advisory')) ===
        total,
      { timeoutMs: 10_000, description },
    );
  }

  it('[core:undo-container-concurrent-with-creation] the creation goes in first: the task stays and the container is kept', async () => {
    const { sessionId, listId } = await emptyListSession();
    const held = await holdLock(testDb.db, (tx) => tx.select({ id: agentSessions.id }).from(agentSessions).where(eq(agentSessions.id, sessionId)).for('update'));
    const undoing = undo(sessionId);
    await waitForWaiting(1, 'the undo waiting for the session');

    const created = await core.createTask(fx.ctx, { listId, title: 'Entered before' }, randomUUID());
    await held.release();
    const { response } = await undoing;

    expect(response.containers).toEqual([{ kind: 'list', id: listId, name: 'Contested', effect: 'preserve', reason: 'container_not_empty' }]);
    expect(await isArchived('lists', listId)).toBe(false);
    expect((await core.listTasks(fx.ctx, { listId })).items.map((entry) => entry.id)).toEqual([created.response.id]);
  });

  it('[core:undo-container-concurrent-with-creation] the undo goes in first: the container is archived and the creation gets not_found', async () => {
    const { sessionId, listId } = await emptyListSession();
    const held = await holdLock(testDb.db, (tx) => tx.select({ id: lists.id }).from(lists).where(eq(lists.id, listId)).for('update'));
    const undoing = undo(sessionId);
    await waitForWaiting(1, 'the undo waiting for the list');
    const creating = domainErrorOf(core.createTask(fx.ctx, { listId, title: 'Entered after' }, randomUUID()));
    await waitForWaiting(2, 'the creation waiting for the structural lock');

    await held.release();
    const { response } = await undoing;

    expect(await creating).toEqual({ kind: 'not_found', resource: 'list' });
    expect(response.containers).toEqual([{ kind: 'list', id: listId, name: 'Contested', effect: 'archive', reason: 'created_by_session' }]);
    expect(await isArchived('lists', listId)).toBe(true);
    expect((await core.listTasks(fx.ctx, { listId })).total).toBe(0);
  });
});
