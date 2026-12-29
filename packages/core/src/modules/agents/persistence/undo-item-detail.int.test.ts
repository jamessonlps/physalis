import { createCoreFixture, endSession, grantAgentSession, openTestDb, taskState, type AgentGrant, type CoreFixture, type TestDb } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore as Core } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';

let testDb: TestDb;
let core: Core;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace for the undo detail');
});

const key = () => randomUUID();
const FAR_DUE = '2099-01-10';
const newTask = async (title: string) => (await core.createTask(fx.ctx, { listId: fx.listId, title, dueDate: FAR_DUE }, key())).response;
const revisionOf = async (taskId: string) => (await taskState(testDb.db, fx.workspaceId, taskId)).revision;

async function session(run: (agent: AgentGrant['ctx']) => Promise<void>) {
  const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
  await run(grant.ctx);
  await endSession(core, fx.ctx, grant.sessionId);
  return grant.sessionId;
}

describe('[core:undo-item-detail] what each undo row is about', () => {
  it('[core:undo-item-detail] three links on the same task are three different rows: the relation seen from the task and the ref of the other task', async () => {
    const a = await newTask('A');
    const b = await newTask('B');
    const c = await newTask('C');
    const d = await newTask('D');
    const sessionId = await session(async (agent) => {
      await core.agentLinkTasks(agent, a.id, { otherTaskId: b.id, kind: 'blocks' }, key());
      await core.agentLinkTasks(agent, a.id, { otherTaskId: c.id, kind: 'blocked_by' }, key());
      await core.agentLinkTasks(agent, a.id, { otherTaskId: d.id, kind: 'related' }, key());
    });

    const preview = await core.previewUndoAgentSession(fx.ctx, sessionId);

    expect(preview.items.map((item) => [item.ref, item.reason, item.detail])).toEqual([
      [a.ref, 'link_added_by_session', { kind: 'link', relation: 'blocks', otherRef: b.ref }],
      [a.ref, 'link_added_by_session', { kind: 'link', relation: 'blocked_by', otherRef: c.ref }],
      [a.ref, 'link_added_by_session', { kind: 'link', relation: 'related', otherRef: d.ref }],
    ]);
    const { response } = await core.undoAgentSession(fx.ctx, sessionId, key());
    expect(response.items).toEqual(preview.items);
  });

  it('[core:undo-item-detail] the link the session removed says the relation and the other task; the ref of an other end the person does not see (archived or in the "Trash") is null, in the preview and in the response', async () => {
    const a = await newTask('A');
    const archived = await newTask('Archived one');
    const trashed = await newTask('In the trash');
    const visible = await newTask('Visible');
    const toVisible = (await core.createTaskLink(fx.ctx, a.id, { relation: 'related', otherTaskId: visible.id }, key())).response;
    const sessionId = await session(async (agent) => {
      await core.agentUnlinkTasks(agent, a.id, { linkId: toVisible.id }, key());
      await core.agentLinkTasks(agent, a.id, { otherTaskId: trashed.id, kind: 'blocked_by' }, key());
      await core.agentLinkTasks(agent, a.id, { otherTaskId: archived.id, kind: 'blocks' }, key());
    });
    await core.archiveTasks(fx.ctx, { tasks: [{ taskId: archived.id, expectedRevision: await revisionOf(archived.id) }] }, key());
    await core.deleteTask(fx.ctx, trashed.id, { expectedRevision: await revisionOf(trashed.id) }, key());

    const preview = await core.previewUndoAgentSession(fx.ctx, sessionId);

    expect(preview.items.map((item) => [item.ref, item.reason, item.detail])).toEqual([
      [a.ref, 'link_removed_by_session', { kind: 'link', relation: 'related', otherRef: visible.ref }],
      [a.ref, 'link_added_by_session', { kind: 'link', relation: 'blocked_by', otherRef: null }],
      [a.ref, 'link_added_by_session', { kind: 'link', relation: 'blocks', otherRef: null }],
    ]);
    expect(JSON.stringify(preview)).not.toContain(archived.ref);
    expect(JSON.stringify(preview)).not.toContain(trashed.ref);
    expect(JSON.stringify(preview)).not.toContain('In the trash');
    const { response } = await core.undoAgentSession(fx.ctx, sessionId, key());
    expect(response.items.map((item) => item.detail)).toEqual(preview.items.map((item) => item.detail));
  });

  it('[core:undo-item-detail] a link whose task was archived after the session is a conflict that still says which link; the other end that is archived has a null ref', async () => {
    const a = await newTask('A');
    const b = await newTask('B');
    const link = (await core.createTaskLink(fx.ctx, a.id, { relation: 'blocks', otherTaskId: b.id }, key())).response;
    const sessionId = await session(async (agent) => {
      await core.agentUnlinkTasks(agent, a.id, { linkId: link.id }, key());
    });
    await core.archiveTasks(fx.ctx, { tasks: [{ taskId: b.id, expectedRevision: await revisionOf(b.id) }] }, key());

    const preview = await core.previewUndoAgentSession(fx.ctx, sessionId);

    expect(preview.items.map((item) => [item.effect, item.reason, item.detail])).toEqual([['conflict', 'task_gone', { kind: 'link', relation: 'blocks', otherRef: null }]]);
  });

  it('[core:undo-item-detail] a link whose other task was purged from the "Trash" after the session (its activities went with it) still says the relation, with a null ref and no name', async () => {
    const a = await newTask('A');
    const b = await newTask('Deleted one, not to return');
    const link = (await core.createTaskLink(fx.ctx, a.id, { relation: 'related', otherTaskId: b.id }, key())).response;
    const sessionId = await session(async (agent) => {
      await core.agentUnlinkTasks(agent, a.id, { linkId: link.id }, key());
    });
    await core.deleteTask(fx.ctx, b.id, { expectedRevision: await revisionOf(b.id) }, key());
    await core.purgeTrashedTask(fx.ctx, b.id, key());

    const preview = await core.previewUndoAgentSession(fx.ctx, sessionId);

    expect(preview.items.map((item) => [item.ref, item.effect, item.reason, item.detail])).toEqual([[a.ref, 'conflict', 'task_gone', { kind: 'link', relation: 'related', otherRef: null }]]);
    expect(JSON.stringify(preview)).not.toContain(b.ref);
    expect(JSON.stringify(preview)).not.toContain('Deleted one, not to return');
  });

  it('[core:undo-item-detail] the reminder says the trigger, and the one already due (preserve) too; the rule says the one from before the session, or null when the task did not repeat', async () => {
    const a = await newTask('A');
    const b = await newTask('B');
    await core.setTaskRecurrence(fx.ctx, b.id, { recurrence: { rule: { kind: 'monthly' }, from: 'due' } }, key());
    const past = (await core.createReminder(fx.ctx, b.id, { kind: 'at', at: '2099-01-02T00:00:00Z' }, key(), new Date())).response;
    const sessionId = await session(async (agent) => {
      await core.agentAddReminder(agent, a.id, { trigger: { kind: 'before_due', daysBefore: 2, time: '09:30' } }, key());
      await core.agentSetTaskRecurrence(agent, a.id, { recurrence: { rule: { kind: 'daily' }, from: 'due' } }, key());
      await core.agentSetTaskRecurrence(agent, a.id, { recurrence: { rule: { kind: 'weekly', weekdays: [1, 3] }, from: 'closed' } }, key());
      await core.agentSetTaskRecurrence(agent, b.id, { recurrence: { rule: { kind: 'daily' }, from: 'due' } }, key());
      await core.agentRemoveReminder(agent, b.id, { reminderId: past.id }, key());
    });

    const preview = await core.previewUndoAgentSession(fx.ctx, sessionId);

    expect(preview.items.map((item) => [item.ref, item.reason, item.detail])).toEqual([
      [a.ref, 'recurrence_by_session', { kind: 'recurrence', before: null }],
      [b.ref, 'recurrence_by_session', { kind: 'recurrence', before: { rule: { kind: 'monthly' }, from: 'due' } }],
      [a.ref, 'reminder_added_by_session', { kind: 'reminder', trigger: { kind: 'before_due', daysBefore: 2, time: '09:30' } }],
      [b.ref, 'reminder_removed_by_session', { kind: 'reminder', trigger: { kind: 'at', at: '2099-01-02T00:00:00.000Z' } }],
    ]);
    const { response } = await core.undoAgentSession(fx.ctx, sessionId, key());
    expect(response.items).toEqual(preview.items);
  });

  it('[core:undo-item-detail] the next occurrence born when the session closed a recurring task is preserved with no detail (null)', async () => {
    const recurring = await newTask('Recurring');
    await core.setTaskRecurrence(fx.ctx, recurring.id, { recurrence: { rule: { kind: 'daily' }, from: 'due' } }, key());
    const sessionId = await session(async (agent) => {
      await core.updateTask(agent, { taskId: recurring.id, expectedRevision: await revisionOf(recurring.id), changes: { statusId: fx.statusIds.closed } }, key());
    });

    const preview = await core.previewUndoAgentSession(fx.ctx, sessionId);

    expect(preview.items.map((item) => [item.reason, item.effect, item.detail])).toEqual([
      ['changed_by_session', 'restore', null],
      ['occurrence_by_recurrence', 'preserve', null],
    ]);
    expect((await core.undoAgentSession(fx.ctx, sessionId, key())).response.items.map((item) => item.detail)).toEqual([null, null]);
  });

  it('[core:undo-item-detail] the tasks the session created or changed, the comments, the docs and the containers carry no detail (null); the renames carry the names', async () => {
    const existing = await newTask('Existing');
    const sessionId = await session(async (agent) => {
      await core.createTask(agent, { listId: fx.listId, title: 'Created' }, key());
      await core.updateTask(agent, { taskId: existing.id, expectedRevision: 1, changes: { title: 'Changed' } }, key());
      await core.agentRenameList(agent, fx.listId, { name: 'New list' }, key());
    });

    const preview = await core.previewUndoAgentSession(fx.ctx, sessionId);

    expect(preview.items.map((item) => [item.reason, item.detail])).toEqual([
      ['created_by_session', null],
      ['changed_by_session', null],
    ]);
    expect(preview.renames).toHaveLength(1);
    expect(preview.renames[0]?.detail).toMatchObject({ kind: 'rename', to: 'New list' });
    expect(preview.renames[0]?.detail.from).not.toBe('New list');
  });
});
