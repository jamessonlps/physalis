import { activity, links, reminders } from '@physalis/db';
import { createCoreFixture, endSession, grantAgentSession, openTestDb, taskState, type AgentGrant, type CoreFixture, type TestDb } from '@physalis/testing';
import { and, eq, isNotNull } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore as Core } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';
import { dispatchDueReminders } from '../../reminders/index.ts';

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
  fx = await createCoreFixture(testDb.db, 'Undo task writes workspace');
});

const key = () => randomUUID();
const TRACE = '0af7651916cd43dd8448eb211c80319c';
const FAR_DUE = '2099-01-10';

const newTask = async (title: string, dueDate: string | null = FAR_DUE) => (await core.createTask(fx.ctx, { listId: fx.listId, title, ...(dueDate === null ? {} : { dueDate }) }, key())).response;
const personLink = async (taskId: string, relation: 'blocks' | 'related', otherTaskId: string) => (await core.createTaskLink(fx.ctx, taskId, { relation, otherTaskId }, key())).response;
const personReminder = async (taskId: string, at: string) => (await core.createReminder(fx.ctx, taskId, { kind: 'at', at }, key(), new Date())).response;
const manualLinks = async () =>
  (await testDb.db.select({ kind: links.kind, from: links.fromItemId, to: links.toItemId }).from(links).where(and(eq(links.workspaceId, fx.workspaceId), eq(links.category, 'manual')))).map(
    (row) => `${row.from}:${row.kind}:${row.to}`,
  );
const removedAt = async (reminderId: string) => (await testDb.db.select({ deletedAt: reminders.deletedAt }).from(reminders).where(eq(reminders.id, reminderId)))[0]?.deletedAt ?? null;
const ruleOf = async (taskId: string) => (await core.getTaskRecurrence(fx.ctx, taskId)).recurrence;
const archive = async (taskId: string) =>
  core.archiveTasks(fx.ctx, { tasks: [{ taskId, expectedRevision: (await taskState(testDb.db, fx.workspaceId, taskId)).revision }] }, key());

async function session(run: (agent: AgentGrant['ctx']) => Promise<void>) {
  const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
  await run(grant.ctx);
  await endSession(core, fx.ctx, grant.sessionId);
  return grant.sessionId;
}

const preview = (sessionId: string) => core.previewUndoAgentSession(fx.ctx, sessionId);
const undo = async (sessionId: string, now?: Date) => (await core.undoAgentSession({ ...fx.ctx, traceId: TRACE }, sessionId, key(), now)).response;
const rows = (items: readonly { ref: string; effect: string; reason: string }[]) => items.map((item) => `${item.ref} ${item.effect} ${item.reason}`);

describe('[core:undo-session-task-writes] the undo of links, rules and reminders', () => {
  it('[core:undo-session-task-writes] the preview and the application undo the five writes as the person, and the second application only counts them', async () => {
    const a = await newTask('A');
    const b = await newTask('B');
    const c = await newTask('C');
    const before = await personLink(a.id, 'blocks', c.id);
    await core.setTaskRecurrence(fx.ctx, a.id, { recurrence: { rule: { kind: 'daily' }, from: 'due' } }, key());
    const kept = await personReminder(a.id, '2099-01-02T00:00:00Z');

    let added = '';
    const sessionId = await session(async (agent) => {
      await core.agentLinkTasks(agent, a.id, { otherTaskId: b.id, kind: 'blocks' }, key());
      await core.agentUnlinkTasks(agent, a.id, { linkId: before.id }, key());
      await core.agentSetTaskRecurrence(agent, a.id, { recurrence: { rule: { kind: 'monthly' }, from: 'due' } }, key());
      await core.agentSetTaskRecurrence(agent, a.id, { recurrence: { rule: { kind: 'every_n_days', interval: 3 }, from: 'closed' } }, key());
      added = (await core.agentAddReminder(agent, a.id, { trigger: { kind: 'at', at: '2099-01-03T00:00:00Z' } }, key())).response.reminder.id;
      await core.agentRemoveReminder(agent, a.id, { reminderId: kept.id }, key());
    });

    const expected = [
      `${a.ref} restore link_added_by_session`,
      `${a.ref} restore link_removed_by_session`,
      `${a.ref} restore recurrence_by_session`,
      `${a.ref} restore reminder_added_by_session`,
      `${a.ref} restore reminder_removed_by_session`,
    ];
    const seen = await preview(sessionId);
    expect(rows(seen.items)).toEqual(expected);
    expect(seen.alreadyUndone).toBe(0);
    expect(seen.items.every((item) => item.itemId === a.id && item.title === 'A')).toBe(true);

    const applied = await undo(sessionId);
    expect(rows(applied.items)).toEqual(expected);
    expect(await manualLinks()).toEqual([`${a.id}:blocks:${c.id}`]);
    expect(await ruleOf(a.id)).toEqual({ rule: { kind: 'daily' }, from: 'due' });
    expect(await removedAt(added)).not.toBeNull();
    expect(await removedAt(kept.id)).toBeNull();
    expect((await core.listTaskReminderSummaries(fx.ctx, a.id)).map((reminder) => [reminder.id, reminder.fireAt])).toEqual([[kept.id, '2099-01-02T00:00:00.000Z']]);

    const compensations = await testDb.db
      .select({ operation: activity.operation, actorId: activity.actorId, sessionId: activity.sessionId, itemId: activity.itemId })
      .from(activity)
      .where(and(eq(activity.workspaceId, fx.workspaceId), isNotNull(activity.compensatedActivityId)));
    expect(compensations.map((row) => row.operation).sort()).toEqual(['add_link', 'add_reminder', 'remove_link', 'remove_reminder', 'set_recurrence']);
    expect(compensations.every((row) => row.actorId === fx.actorId && row.sessionId === null && row.itemId === a.id)).toBe(true);
    const history = (await core.listTaskActivity(fx.ctx, c.id, {})).items.map((entry) => [entry.operation, entry.actor.kind, entry.detail?.kind]);
    expect(history.slice(-2)).toEqual([
      ['remove_link', 'agent', 'link'],
      ['add_link', 'user', 'link'],
    ]);

    const again = await undo(sessionId);
    expect(again.items).toEqual([]);
    expect(again.alreadyUndone).toBe(5);
    expect(await manualLinks()).toEqual([`${a.id}:blocks:${c.id}`]);
  });

  it('[core:undo-session-task-writes] what changed after the session stays and is listed with the reason: the rule changed, the link that would close a cycle, the archived task and the reminder already due', async () => {
    const a = await newTask('A');
    const b = await newTask('B');
    const c = await newTask('C');
    const d = await newTask('D');
    const e = await newTask('E');
    const x = await newTask('X');
    const y = await newTask('Y');
    const ac = await personLink(a.id, 'blocks', c.id);
    const xy = await personLink(x.id, 'related', y.id);
    const past = await personReminder(d.id, '2099-01-05T00:00:00Z');
    const future = await personReminder(d.id, '2099-03-01T00:00:00Z');
    const sent = await personReminder(d.id, '2099-01-02T00:00:00Z');
    await dispatchDueReminders(testDb.db, fx.workspaceId, new Date('2099-01-03T00:00:00Z'), { lastAttempt: false });

    let gone = '';
    let ab = '';
    const sessionId = await session(async (agent) => {
      ab = (await core.agentLinkTasks(agent, a.id, { otherTaskId: b.id, kind: 'blocks' }, key())).response.link.id;
      await core.agentUnlinkTasks(agent, a.id, { linkId: ac.id }, key());
      await core.agentUnlinkTasks(agent, x.id, { linkId: xy.id }, key());
      await core.agentSetTaskRecurrence(agent, d.id, { recurrence: { rule: { kind: 'daily' }, from: 'due' } }, key());
      gone = (await core.agentAddReminder(agent, d.id, { trigger: { kind: 'at', at: '2099-02-01T00:00:00Z' } }, key())).response.reminder.id;
      for (const reminder of [past, future, sent]) await core.agentRemoveReminder(agent, d.id, { reminderId: reminder.id }, key());
    });

    await core.deleteTaskLink(fx.ctx, a.id, ab, key());
    await core.deleteReminder(fx.ctx, gone, key(), new Date());
    await core.setTaskRecurrence(fx.ctx, d.id, { recurrence: { rule: { kind: 'monthly' }, from: 'due' } }, key());
    await personLink(c.id, 'blocks', e.id);
    await personLink(e.id, 'blocks', a.id);
    await archive(y.id);

    const applied = await undo(sessionId, new Date('2099-01-06T00:00:00Z'));
    expect(rows(applied.items)).toEqual([
      `${a.ref} conflict would_cycle`,
      `${x.ref} conflict task_gone`,
      `${d.ref} preserve changed_after_session`,
      `${d.ref} preserve reminder_past`,
      `${d.ref} restore reminder_removed_by_session`,
      `${d.ref} preserve reminder_past`,
    ]);
    expect(await manualLinks()).not.toContain(`${a.id}:blocks:${c.id}`);
    expect(await ruleOf(d.id)).toEqual({ rule: { kind: 'monthly' }, from: 'due' });
    expect(await removedAt(past.id)).not.toBeNull();
    expect(await removedAt(sent.id)).not.toBeNull();
    expect(await removedAt(future.id)).toBeNull();

    expect(rows((await preview(sessionId)).items).filter((row) => row.includes('conflict'))).toEqual([`${a.ref} conflict would_cycle`, `${x.ref} conflict task_gone`]);
  });

  it('[core:undo-session-task-writes] two links that each fit alone but close a cycle together: the preview already says what the application does (the first comes back, the second is would_cycle); a link stored from the other end goes too', async () => {
    const p = await newTask('P');
    const q = await newTask('Q');
    const r = await newTask('R');
    const s = await newTask('S');
    const pq = await personLink(p.id, 'blocks', q.id);
    const qr = await personLink(q.id, 'blocks', r.id);
    const sessionId = await session(async (agent) => {
      await core.agentUnlinkTasks(agent, p.id, { linkId: pq.id }, key());
      await core.agentUnlinkTasks(agent, q.id, { linkId: qr.id }, key());
      await core.agentLinkTasks(agent, s.id, { otherTaskId: p.id, kind: 'blocked_by' }, key());
    });
    await personLink(r.id, 'blocks', p.id);
    expect(await manualLinks()).toContain(`${p.id}:blocks:${s.id}`);

    const expected = [`${p.ref} restore link_removed_by_session`, `${q.ref} conflict would_cycle`, `${s.ref} restore link_added_by_session`];
    const seen = await preview(sessionId);
    expect(rows(seen.items)).toEqual(expected);
    const applied = await undo(sessionId);
    expect(rows(applied.items)).toEqual(rows(seen.items));
    expect((await manualLinks()).sort()).toEqual([`${p.id}:blocks:${q.id}`, `${r.id}:blocks:${p.id}`].sort());
    const history = (await core.listTaskActivity(fx.ctx, s.id, {})).items.map((entry) => [entry.operation, entry.actor.kind]);
    expect(history.slice(-2)).toEqual([
      ['add_link', 'agent'],
      ['remove_link', 'user'],
    ]);
    expect(rows((await preview(sessionId)).items)).toEqual([`${q.ref} conflict would_cycle`]);
  });

  it('[core:undo-session-task-writes] a task the session created and the undo archives gets no rule, link or reminder row, and its rule is not written again; a task it only changed keeps its rows', async () => {
    const a = await newTask('A');
    let made = { id: '', ref: '' };
    const sessionId = await session(async (agent) => {
      const created = (await core.createTask(agent, { listId: fx.listId, title: 'From the session', dueDate: FAR_DUE }, key())).response;
      made = { id: created.id, ref: created.ref };
      await core.agentLinkTasks(agent, created.id, { otherTaskId: a.id, kind: 'blocks' }, key());
      await core.agentLinkTasks(agent, a.id, { otherTaskId: created.id, kind: 'related' }, key());
      await core.agentSetTaskRecurrence(agent, created.id, { recurrence: { rule: { kind: 'daily' }, from: 'due' } }, key());
      await core.agentAddReminder(agent, created.id, { trigger: { kind: 'at', at: '2099-01-03T00:00:00Z' } }, key());
      await core.updateTask(agent, { taskId: a.id, expectedRevision: (await taskState(testDb.db, fx.workspaceId, a.id)).revision, changes: { priority: 'urgent' } }, key());
      await core.agentAddReminder(agent, a.id, { trigger: { kind: 'at', at: '2099-01-04T00:00:00Z' } }, key());
    });

    const expected = [`${made.ref} archive created_by_session`, `${a.ref} restore changed_by_session`, `${a.ref} restore reminder_added_by_session`];
    expect(rows((await preview(sessionId)).items)).toEqual(expected);
    const applied = await undo(sessionId);
    expect(rows(applied.items)).toEqual(expected);
    expect((await taskState(testDb.db, fx.workspaceId, made.id)).archivedAt).not.toBeNull();
    const rewrites = await testDb.db
      .select({ operation: activity.operation })
      .from(activity)
      .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.itemId, made.id), isNotNull(activity.compensatedActivityId)));
    for (const operation of ['set_recurrence', 'add_link', 'remove_link', 'add_reminder', 'remove_reminder']) expect(rewrites.map((row) => row.operation)).not.toContain(operation);

    const again = await undo(sessionId);
    expect(again.items).toEqual([]);
    expect(again.alreadyUndone).toBe(3);
  });
});
