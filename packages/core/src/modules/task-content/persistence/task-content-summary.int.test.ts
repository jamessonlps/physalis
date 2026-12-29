import { notFound } from '@physalis/contracts';
import { createChecklist, createCoreFixture, createField, createList, domainErrorOf, insertCommentRow, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb({ max: 10 });
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the summary');
});

const key = () => `k-${randomUUID()}`;
const newTask = async (title = 'Task') => (await core.createTask(fx.ctx, { listId: fx.listId, title }, key())).response;

describe('[core:task-content-summary] the task content summary', () => {
  it('[core:task-content-summary] task with no checklist and no comment: everything empty', async () => {
    const task = await newTask();
    expect(await core.getTaskContentSummary(fx.ctx, task.id)).toEqual({ checklists: [], fields: [], comments: { total: 0, latest: [] } });
  });

  it('[core:task-content-summary] the fields active in the task\'s list, by creation, with type, options and the value (null without a value); the one from another list does not get in', async () => {
    const task = await newTask();
    const active = { workspaceId: fx.workspaceId, listIds: [fx.listId] };
    const text = await createField(testDb.db, { ...active, name: 'Client', type: 'text' });
    const level = await createField(testDb.db, { ...active, name: 'Level', type: 'dropdown', options: [{ label: 'Lowest' }, { label: 'Highest' }] });
    const elsewhere = (await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId })).list.id;
    await createField(testDb.db, { workspaceId: fx.workspaceId, name: 'From another list', type: 'text', listIds: [elsewhere] });
    const high = level.options[1];
    if (high === undefined) throw new Error('options missing');
    await core.setTaskFields(fx.ctx, task.id, { changes: [{ fieldId: level.field.id, value: high.id }] }, key());

    const { fields } = await core.getTaskContentSummary(fx.ctx, task.id);

    expect(fields).toEqual([
      { id: text.field.id, name: 'Client', type: 'text', options: [], value: null },
      { id: level.field.id, name: 'Level', type: 'dropdown', options: level.options.map((option) => ({ id: option.id, label: option.label })), value: high.id },
    ]);
  });

  it('[core:task-content-summary] all the checklists by creation, with the items in order and each one\'s mark, and an empty checklist too', async () => {
    const task = await newTask();
    const other = await newTask('Other');
    const first = await createChecklist(testDb.db, { workspaceId: fx.workspaceId, itemId: task.id, title: 'First', items: [{ text: 'a', done: true }, { text: 'b' }, { text: 'c', done: false }] });
    const empty = await createChecklist(testDb.db, { workspaceId: fx.workspaceId, itemId: task.id, title: 'Empty' });
    await createChecklist(testDb.db, { workspaceId: fx.workspaceId, itemId: other.id, title: 'From another task', items: [{ text: 'x' }] });

    const summary = await core.getTaskContentSummary(fx.ctx, task.ref);
    expect(summary.checklists).toEqual([
      { id: first.checklist.id, title: 'First', items: first.items.map((item) => ({ id: item.id, text: item.text, done: item.done })) },
      { id: empty.checklist.id, title: 'Empty', items: [] },
    ]);
    expect(summary.checklists[0]?.items.map((item) => [item.text, item.done])).toEqual([['a', true], ['b', false], ['c', false]]);
  });

  it('[core:task-content-summary] the total counts the comments that are not deleted, and the last 5 come from the oldest to the newest, without the deleted one', async () => {
    const task = await newTask();
    const written: string[] = [];
    for (let index = 1; index <= 8; index += 1) {
      const { response } = await core.addComment(fx.ctx, task.id, { bodyMd: `Comment ${String(index)}` }, key());
      written.push(response.id);
    }
    await core.deleteComment(fx.ctx, task.id, written[7] ?? '', key());
    await core.editComment(fx.ctx, task.id, written[5] ?? '', { bodyMd: 'Comment 6 edited' }, key());

    const summary = await core.getTaskContentSummary(fx.ctx, task.id);
    expect(summary.comments.total).toBe(7);
    expect(summary.comments.latest.map((comment) => comment.bodyMd)).toEqual(['Comment 3', 'Comment 4', 'Comment 5', 'Comment 6 edited', 'Comment 7']);
    expect(summary.comments.latest.map((comment) => comment.id)).toEqual(written.slice(2, 7));
    const edited = summary.comments.latest.find((comment) => comment.bodyMd.endsWith('edited'));
    expect(edited).toMatchObject({ taskId: task.id, author: { id: fx.actorId, kind: 'user' }, session: null });
    expect(edited?.editedAt).not.toBeNull();
    expect(summary.comments.latest[0]?.editedAt).toBeNull();
  });

  it('[core:task-content-summary] the agent\'s comment comes out with the agent author, and another task\'s does not get in', async () => {
    const task = await newTask();
    const other = await newTask('Other');
    await insertCommentRow(testDb.db, { workspaceId: fx.workspaceId, itemId: other.id, authorActorId: fx.actorId, bodyMd: 'From another' });
    await insertCommentRow(testDb.db, { workspaceId: fx.workspaceId, itemId: task.id, authorActorId: fx.agentActorId, bodyMd: 'Of the agent' });
    const summary = await core.getTaskContentSummary(fx.ctx, task.id);
    expect(summary.comments.total).toBe(1);
    expect(summary.comments.latest[0]).toMatchObject({ bodyMd: 'Of the agent', author: { id: fx.agentActorId, kind: 'agent' }, session: null });
  });

  it('[core:task-content-summary] archived, deleted, other-workspace or nonexistent task is not_found; another text is validation', async () => {
    const [archived, gone, kept] = [await newTask('Archived one'), await newTask('Deleted one'), await newTask('Follows')];
    await testDb.pool.query('UPDATE items SET archived_at = now() WHERE id = $1', [archived.id]);
    await testDb.pool.query('UPDATE items SET deleted_at = now() WHERE id = $1', [gone.id]);
    const other = await createCoreFixture(testDb.db, 'Another workspace of the summary');
    const foreign = (await core.createTask(other.ctx, { listId: other.listId, title: 'From outside' }, key())).response;
    for (const target of [archived.ref, gone.id, foreign.ref, foreign.id, 'TASK-987654', randomUUID()]) {
      expect(await domainErrorOf(core.getTaskContentSummary(fx.ctx, target))).toEqual(notFound('task'));
    }
    expect((await domainErrorOf(core.getTaskContentSummary(fx.ctx, 'is not ref'))).kind).toBe('validation');
    expect((await core.getTaskContentSummary(fx.ctx, kept.ref)).comments.total).toBe(0);
  });

  it('[core:task-content-summary] an actor from outside the workspace is forbidden', async () => {
    const task = await newTask();
    const other = await createCoreFixture(testDb.db, 'Another workspace');
    expect(await domainErrorOf(core.getTaskContentSummary({ workspaceId: fx.workspaceId, actorId: other.actorId }, task.id))).toEqual({ kind: 'forbidden' });
  });
});
