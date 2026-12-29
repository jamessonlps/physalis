import {
  AI_CONTEXT_CHECKLIST_ITEM_CHARS,
  AI_CONTEXT_CHECKLIST_ITEMS,
  AI_CONTEXT_COMMENT_CHARS,
  AI_CONTEXT_COMMENTS,
  AI_CONTEXT_DESCRIPTION_CHARS,
  AI_CONTEXT_SUBTASKS,
} from '@physalis/contracts';
import { createCoreFixture, createTaskViaCore, deleteTask, archiveTask, domainErrorOf, openTestDb, workspaceSnapshot, type CoreFixture, type TaskFactoryInput, type TestDb } from '@physalis/testing';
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
  fx = await createCoreFixture(testDb.db, 'AI context workspace');
});

const key = () => randomUUID();
const agentCtx = () => ({ workspaceId: fx.workspaceId, actorId: fx.agentActorId });

function createTask(overrides: Partial<TaskFactoryInput> = {}) {
  return createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, ...overrides });
}

describe('AI context of a task in the app', () => {
  it('[core:ai-app-task-context] gathers the task text, the parent, the subtasks, the checklist and the comments, in the order they exist', async () => {
    const parent = await createTask({ title: 'Launch version 2', taskType: 'improvement' });
    const task = await createTask({ title: 'Write the notes', taskType: 'bug', parentTaskId: parent.id, descriptionMd: 'Text of the current description.' });
    await core.addComment(fx.ctx, task.id, { bodyMd: 'first' }, key());
    await core.addComment(fx.ctx, task.id, { bodyMd: 'second' }, key());
    const checklist = (await core.createChecklist(fx.ctx, task.id, { title: 'Steps' }, key())).response;
    await core.addChecklistItem(fx.ctx, checklist.id, { text: 'Review it' }, key());
    await core.addChecklistItem(fx.ctx, checklist.id, { text: 'Publish' }, key());

    expect(await core.getTaskAiContext(fx.ctx, task.id, 'description')).toEqual({
      spaceId: fx.spaceId,
      localOnly: false,
      title: 'Write the notes',
      taskType: 'bug',
      description: 'Text of the current description.',
      parentTitle: 'Launch version 2',
      subtasks: [],
      checklist: ['Review it', 'Publish'],
      comments: ['first', 'second'],
      counts: { subtasks: 0, checklist: 2, comments: 2 },
    });

    await createTask({ title: 'Child A', parentTaskId: parent.id });
    const sub = await core.getTaskAiContext(fx.ctx, parent.ref, 'subtasks');
    expect(sub).toMatchObject({ title: 'Launch version 2', taskType: 'improvement', parentTitle: null, description: '', subtasks: ['Write the notes', 'Child A'] });
    expect(sub.counts).toEqual({ subtasks: 2, checklist: 0, comments: 0 });
  });

  it('[core:ai-app-task-context] cuts at the limits: description, the 10 most recent comments at 500 characters, checklist and subtasks, with the totals that exist', async () => {
    const task = await createTask({ title: 'Task large', descriptionMd: 'd'.repeat(AI_CONTEXT_DESCRIPTION_CHARS + 500) });
    const total = AI_CONTEXT_COMMENTS + 2;
    for (let n = 1; n <= total; n += 1) {
      await core.addComment(fx.ctx, task.id, { bodyMd: n === total ? `c${String(n)}${'x'.repeat(AI_CONTEXT_COMMENT_CHARS + 100)}` : `c${String(n)}` }, key());
    }
    const checklist = (await core.createChecklist(fx.ctx, task.id, { title: 'Many' }, key())).response;
    for (let n = 1; n <= AI_CONTEXT_CHECKLIST_ITEMS + 2; n += 1) {
      await core.addChecklistItem(fx.ctx, checklist.id, { text: n === 1 ? `i1${'y'.repeat(AI_CONTEXT_CHECKLIST_ITEM_CHARS + 50)}` : `i${String(n)}` }, key());
    }
    for (let n = 1; n <= AI_CONTEXT_SUBTASKS + 2; n += 1) await createTask({ title: `Child ${String(n).padStart(2, '0')}`, parentTaskId: task.id });

    const context = await core.getTaskAiContext(fx.ctx, task.id, 'subtasks');

    expect(context.description).toHaveLength(AI_CONTEXT_DESCRIPTION_CHARS);
    expect(context.comments).toHaveLength(AI_CONTEXT_COMMENTS);
    expect(context.comments[0]).toBe('c3');
    expect(context.comments.at(-1)).toHaveLength(AI_CONTEXT_COMMENT_CHARS);
    expect(context.comments.at(-1)?.startsWith(`c${String(total)}x`)).toBe(true);
    expect(context.checklist).toHaveLength(AI_CONTEXT_CHECKLIST_ITEMS);
    expect(context.checklist[0]).toHaveLength(AI_CONTEXT_CHECKLIST_ITEM_CHARS);
    expect(context.subtasks).toHaveLength(AI_CONTEXT_SUBTASKS);
    expect(context.subtasks[0]).toBe('Child 01');
    expect(context.counts).toEqual({ subtasks: AI_CONTEXT_SUBTASKS + 2, checklist: AI_CONTEXT_CHECKLIST_ITEMS + 2, comments: total });
  });

  it('[core:ai-app-task-context] a deleted comment and a deleted or archived subtask do not come in', async () => {
    const task = await createTask({ title: 'With leftovers' });
    const kept = await core.addComment(fx.ctx, task.id, { bodyMd: 'stays' }, key());
    const gone = await core.addComment(fx.ctx, task.id, { bodyMd: 'gone' }, key());
    await core.deleteComment(fx.ctx, task.id, gone.response.id, key());
    const live = await createTask({ title: 'Alive', parentTaskId: task.id });
    await archiveTask(testDb.db, (await createTask({ title: 'Archived one', parentTaskId: task.id })).id);
    await deleteTask(testDb.db, (await createTask({ title: 'Deleted one', parentTaskId: task.id })).id);

    const context = await core.getTaskAiContext(fx.ctx, task.id, 'subtasks');

    expect(kept.response.bodyMd).toBe('stays');
    expect(context.comments).toEqual(['stays']);
    expect(context.counts.comments).toBe(1);
    expect(context.subtasks).toEqual([live.title]);
    expect(context.counts.subtasks).toBe(1);
  });

  it('[core:ai-app-task-context] `localOnly` comes from the space policy and goes back to false when the policy returns to `allowed`', async () => {
    const task = await createTask({ title: 'Private' });
    expect((await core.getTaskAiContext(fx.ctx, task.id, 'description')).localOnly).toBe(false);
    await core.setSpaceAiPolicy(fx.ctx, fx.spaceId, { aiPolicy: 'local_only' }, key());
    expect((await core.getTaskAiContext(fx.ctx, task.id, 'description')).localOnly).toBe(true);
    await core.setSpaceAiPolicy(fx.ctx, fx.spaceId, { aiPolicy: 'allowed' }, key());
    expect((await core.getTaskAiContext(fx.ctx, task.id, 'description')).localOnly).toBe(false);
  });

  it('[core:ai-app-task-context] a subtask asks for subtasks with `task_is_subtask`, but can have its description written', async () => {
    const parent = await createTask({ title: 'Parent' });
    const child = await createTask({ title: 'Child', parentTaskId: parent.id });

    expect(await domainErrorOf(core.getTaskAiContext(fx.ctx, child.id, 'subtasks'))).toEqual({
      kind: 'validation',
      issues: [{ path: ['path', 'task'], code: 'task_is_subtask' }],
    });
    expect((await core.getTaskAiContext(fx.ctx, child.id, 'description')).parentTitle).toBe('Parent');
  });

  it('[core:ai-app-task-context] a deleted, archived, non-existent or other-workspace task is not_found; agent is forbidden', async () => {
    const task = await createTask({ title: 'Target' });
    const other = await createCoreFixture(testDb.db, 'Another workspace of AI context');
    const foreign = await createTaskViaCore(testDb.db, { workspaceId: other.workspaceId, actorId: other.actorId, listId: other.listId, title: 'From B' });
    const deleted = await createTask({ title: 'Deleted one' });
    const archived = await createTask({ title: 'Archived one' });
    await deleteTask(testDb.db, deleted.id);
    await archiveTask(testDb.db, archived.id);

    for (const target of [deleted.id, archived.id, randomUUID(), foreign.id, 'TASK-9999']) {
      expect(await domainErrorOf(core.getTaskAiContext(fx.ctx, target, 'description'))).toEqual({ kind: 'not_found', resource: 'task' });
    }
    expect(await domainErrorOf(core.getTaskAiContext(agentCtx(), task.id, 'description'))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.getTaskAiContext({ workspaceId: fx.workspaceId, actorId: randomUUID() }, task.id, 'description'))).toEqual({ kind: 'forbidden' });
  });

  it('[core:ai-app-task-context] writes nothing: items, tasks, activity and idempotency keys stay as they were', async () => {
    const task = await createTask({ title: 'Read only', descriptionMd: 'text' });
    await core.addComment(fx.ctx, task.id, { bodyMd: 'one' }, key());
    const before = await workspaceSnapshot(testDb.db, fx.workspaceId);
    const revision = (await core.getTask(fx.ctx, task.id)).revision;

    await core.getTaskAiContext(fx.ctx, task.id, 'description');
    await core.getTaskAiContext(fx.ctx, task.id, 'subtasks');
    await core.getListAiContext(fx.ctx, fx.listId);
    await domainErrorOf(core.getTaskAiContext(agentCtx(), task.id, 'description'));

    expect(await workspaceSnapshot(testDb.db, fx.workspaceId)).toEqual(before);
    expect((await core.getTask(fx.ctx, task.id)).revision).toBe(revision);
  });
});

describe('AI context of a list in the app', () => {
  it('[core:ai-app-list-context] gathers the active fields in the list (with options), the statuses, the people with `isSelf` and the tags', async () => {
    const dropdown = (
      await core.createField(
        fx.ctx,
        { name: 'Risk', type: 'dropdown', options: [{ label: 'Lowest', color: 'green' }, { label: 'Highest', color: 'red' }], listIds: [fx.listId] },
        key(),
      )
    ).response;
    const text = (await core.createField(fx.ctx, { name: 'Client', type: 'text', options: [], listIds: [fx.listId] }, key())).response;
    const urgent = (await core.createTag(fx.ctx, { name: 'Urgent', color: 'red' }, key())).response;

    const context = await core.getListAiContext(fx.ctx, fx.listId);

    expect(context.spaceId).toBe(fx.spaceId);
    expect(context.localOnly).toBe(false);
    expect(context.fields).toEqual([
      { id: dropdown.id, name: 'Risk', type: 'dropdown', options: dropdown.options.map((option) => ({ id: option.id, label: option.label })) },
      { id: text.id, name: 'Client', type: 'text', options: [] },
    ]);
    expect(context.fields[0]?.options.map((option) => option.label)).toEqual(['Lowest', 'Highest']);
    expect(context.statuses.map((status) => status.id).sort()).toEqual(Object.values(fx.statusIds).sort());
    expect(context.statuses.map((status) => status.group).sort()).toEqual(['active', 'closed', 'not_started']);
    expect(context.people).toEqual(
      expect.arrayContaining([
        { id: fx.actorId, name: 'Test person', kind: 'user', isSelf: true },
        { id: fx.agentActorId, name: 'Test agent', kind: 'agent', isSelf: false },
      ]),
    );
    expect(context.people).toHaveLength(2);
    expect(context.tags).toEqual([{ id: urgent.id, name: 'Urgent' }]);
  });

  it('[core:ai-app-list-context] a field from another list, a field with no list, or one from another workspace does not appear, and neither do the tags of B', async () => {
    const otherList = await core.createField(fx.ctx, { name: 'Another list', type: 'text', options: [], listIds: [] }, key());
    const other = await createCoreFixture(testDb.db, 'Another workspace of the AI list');
    await core.createField(other.ctx, { name: 'Field of B', type: 'text', options: [], listIds: [other.listId] }, key());
    await core.createTag(other.ctx, { name: 'Tag of B', color: 'blue' }, key());
    await core.createTag(fx.ctx, { name: 'Tag of A', color: 'blue' }, key());

    const context = await core.getListAiContext(fx.ctx, fx.listId);

    expect(context.fields).toEqual([]);
    expect(otherList.response.name).toBe('Another list');
    expect(context.tags.map((tag) => tag.name)).toEqual(['Tag of A']);
    expect(context.people.map((person) => person.id).sort()).toEqual([fx.actorId, fx.agentActorId].sort());
    expect(JSON.stringify(context)).not.toContain(other.actorId);
  });

  it('[core:ai-app-list-context] `localOnly` comes from the space; an archived, non-existent or other-workspace list is not_found; agent is forbidden', async () => {
    await core.setSpaceAiPolicy(fx.ctx, fx.spaceId, { aiPolicy: 'local_only' }, key());
    expect((await core.getListAiContext(fx.ctx, fx.listId)).localOnly).toBe(true);

    const other = await createCoreFixture(testDb.db, 'Another workspace of the AI list');
    await testDb.pool.query('UPDATE lists SET archived_at = now() WHERE id = $1', [fx.listId]);
    for (const target of [fx.listId, randomUUID(), other.listId]) {
      expect(await domainErrorOf(core.getListAiContext(fx.ctx, target))).toEqual({ kind: 'not_found', resource: 'list' });
    }
    expect(await domainErrorOf(core.getListAiContext(agentCtx(), other.listId))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.getListAiContext({ workspaceId: fx.workspaceId, actorId: randomUUID() }, fx.listId))).toEqual({ kind: 'forbidden' });
  });

  it('[core:ai-app-invalid-list-id] an id that is not a UUID is not_found `list`, as in the other list reads, and does not become a PersistenceError from Postgres; agent stays forbidden', async () => {
    for (const target of ['not-a-uuid', '', '12345', `${fx.listId}x`, 'TASK-1']) {
      expect(await domainErrorOf(core.getListAiContext(fx.ctx, target)), target).toEqual({ kind: 'not_found', resource: 'list' });
      expect(await domainErrorOf(core.getListStatuses(fx.ctx, target)), target).toEqual({ kind: 'not_found', resource: 'list' });
    }
    expect(await domainErrorOf(core.getListAiContext(agentCtx(), 'not-a-uuid'))).toEqual({ kind: 'forbidden' });
  });
});
