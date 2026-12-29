import { ActorId, WorkspaceId } from '@physalis/contracts';
import { activity, actors, connections, links, notifications, reminders, users } from '@physalis/db';
import {
  createCoreFixture,
  createList,
  createUserActor,
  createSpace,
  domainErrorOf,
  endSession,
  grantAgentSession,
  openTestDb,
  removeWorkspaceMember,
  sessionUsage,
  taskState,
  type AgentGrant,
  type AgentGrantInput,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, eq, inArray } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore as Core } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';
import { dispatchDueReminders, personReminderOwner } from '../../reminders/index.ts';
import { inTransaction } from '../../../shared/persistence/index.ts';
import { listInAgentReach, reminderOwnerOf } from './task-writes.ts';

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
  fx = await createCoreFixture(testDb.db, 'Workspace for the task writes');
});

const key = () => randomUUID();
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const FAR_DUE = '2099-01-10';

const open = async (input: Partial<AgentGrantInput> = {}) => {
  grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId, ...input });
  return grant;
};
const agentCtx = () => ({ ...grant.ctx, traceId: TRACE });
const used = async () => (await sessionUsage(testDb.db, grant.sessionId)).used.update_task;
const newTask = async (title: string, listId: string = fx.listId, dueDate: string | null = null) =>
  (await core.createTask(fx.ctx, { listId, title, ...(dueDate === null ? {} : { dueDate }) }, key())).response;
const archive = async (taskId: string) => core.archiveTasks(fx.ctx, { tasks: [{ taskId, expectedRevision: await revisionOfTask(taskId) }] }, key());
const revisionOfTask = async (taskId: string) => (await taskState(testDb.db, fx.workspaceId, taskId)).revision;
const revisionOf = async (taskId: string) => (await taskState(testDb.db, fx.workspaceId, taskId)).revision;
const activitiesOf = (taskId: string, operations: string[]) =>
  testDb.db
    .select({ operation: activity.operation, actorId: activity.actorId, sessionId: activity.sessionId, traceId: activity.traceId, revision: activity.revision, before: activity.before, after: activity.after })
    .from(activity)
    .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.itemId, taskId), inArray(activity.operation, operations)));
const linkRows = () => testDb.db.select({ id: links.id, kind: links.kind, from: links.fromItemId, to: links.toItemId }).from(links).where(and(eq(links.workspaceId, fx.workspaceId), eq(links.category, 'manual')));

async function setTimeZone(timezone: string): Promise<void> {
  const [person] = await testDb.db.select({ userId: actors.userId }).from(actors).where(eq(actors.id, fx.actorId));
  await testDb.db.update(users).set({ timezone }).where(eq(users.id, String(person?.userId)));
}

describe('[core:agent-links] link_tasks and unlink_tasks by the agent', () => {
  it('[core:agent-links] creates the three kinds (also across lists), with add_link on both tasks, the session, the quota and the revisions intact', async () => {
    await open();
    const a = await newTask('A');
    const b = await newTask('B');
    const otherList = (await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId })).list.id;
    const c = await newTask('C', otherList);
    const d = await newTask('D');

    const blocks = await core.agentLinkTasks(agentCtx(), a.id, { otherTaskId: b.id, kind: 'blocks' }, key());
    const waits = await core.agentLinkTasks(agentCtx(), a.id, { otherTaskId: c.id, kind: 'blocked_by' }, key());
    const related = await core.agentLinkTasks(agentCtx(), a.id, { otherTaskId: d.id, kind: 'related' }, key());

    expect(blocks.replayed).toBe(false);
    expect(blocks.response).toMatchObject({ id: a.id, ref: a.ref, link: { relation: 'blocks', task: { id: b.id, ref: b.ref } } });
    expect(waits.response.link).toMatchObject({ relation: 'blocked_by', task: { id: c.id, listId: otherList } });
    expect(related.response.link.relation).toBe('related');
    expect(await linkRows()).toEqual(
      expect.arrayContaining([
        { id: blocks.response.link.id, kind: 'blocks', from: a.id, to: b.id },
        { id: waits.response.link.id, kind: 'blocks', from: c.id, to: a.id },
        { id: related.response.link.id, kind: 'related', from: a.id, to: d.id },
      ]),
    );
    expect(await activitiesOf(a.id, ['add_link'])).toHaveLength(3);
    expect(await activitiesOf(b.id, ['add_link'])).toEqual([
      { operation: 'add_link', actorId: fx.agentActorId, sessionId: grant.sessionId, traceId: TRACE, revision: null, before: null, after: { linkId: blocks.response.link.id, relation: 'blocked_by', ref: a.ref } },
    ]);
    expect(await used()).toBe(3);
    for (const task of [a, b, c, d]) expect(await revisionOf(task.id)).toBe(1);
    expect((await core.listTaskLinks(fx.ctx, a.id)).items).toHaveLength(3);
  });

  it('[core:agent-links] the five refusals: self_link, links_limit, already_linked, opposite_link and would_cycle, with nothing written and no debit', async () => {
    await open();
    const a = await newTask('A');
    const b = await newTask('B');
    const c = await newTask('C');
    await core.agentLinkTasks(agentCtx(), a.id, { otherTaskId: b.id, kind: 'blocks' }, key());
    await core.agentLinkTasks(agentCtx(), b.id, { otherTaskId: c.id, kind: 'blocks' }, key());
    const before = { links: (await linkRows()).length, used: await used() };
    const refusal = (code: string, path = 'otherTaskId') => ({ kind: 'validation', issues: [expect.objectContaining({ path: [path], code })] });

    expect(await domainErrorOf(core.agentLinkTasks(agentCtx(), a.id, { otherTaskId: a.id, kind: 'related' }, key()))).toEqual(refusal('self_link'));
    expect(await domainErrorOf(core.agentLinkTasks(agentCtx(), a.id, { otherTaskId: b.id, kind: 'blocks' }, key()))).toEqual(refusal('already_linked'));
    expect(await domainErrorOf(core.agentLinkTasks(agentCtx(), b.id, { otherTaskId: a.id, kind: 'blocks' }, key()))).toEqual(refusal('opposite_link'));
    expect(await domainErrorOf(core.agentLinkTasks(agentCtx(), c.id, { otherTaskId: a.id, kind: 'blocks' }, key()))).toEqual(refusal('would_cycle'));
    expect({ links: (await linkRows()).length, used: await used() }).toEqual(before);

    const crowded = await newTask('Full');
    const others = await Promise.all(Array.from({ length: 200 }, (_, index) => newTask(`Other ${String(index)}`)));
    await testDb.db.insert(links).values(others.map((other) => ({ workspaceId: fx.workspaceId, fromItemId: crowded.id, toItemId: other.id, kind: 'related' as const, category: 'manual' as const, authorActorId: fx.actorId })));
    expect(await domainErrorOf(core.agentLinkTasks(agentCtx(), a.id, { otherTaskId: crowded.id, kind: 'related' }, key()))).toEqual(refusal('links_limit'));
    expect(await used()).toBe(before.used);
  });

  it('[core:agent-links] an archived task is task_archived; the other one archived, deleted or missing is not_found', async () => {
    await open();
    const a = await newTask('A');
    const archived = await newTask('Archived one');
    await archive(archived.id);
    expect(await domainErrorOf(core.agentLinkTasks(agentCtx(), archived.id, { otherTaskId: a.id, kind: 'related' }, key()))).toEqual({
      kind: 'validation',
      issues: [expect.objectContaining({ path: ['taskId'], code: 'task_archived' })],
    });
    expect(await domainErrorOf(core.agentLinkTasks(agentCtx(), a.id, { otherTaskId: archived.id, kind: 'related' }, key()))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(await domainErrorOf(core.agentLinkTasks(agentCtx(), randomUUID(), { otherTaskId: a.id, kind: 'related' }, key()))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(await used()).toBe(0);
  });

  it('[core:agent-links] the other task outside the token root or in a "Local only" space is not_found; the task of the call there is forbidden', async () => {
    const otherList = (await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId })).list.id;
    const localSpace = await createSpace(testDb.db, { workspaceId: fx.workspaceId });
    const localList = (await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: localSpace.id })).list.id;
    await core.setSpaceAiPolicy(fx.ctx, localSpace.id, { aiPolicy: 'local_only' }, key());
    const a = await newTask('A');
    const outside = await newTask('Outside', otherList);
    const hidden = await newTask('Local only', localList);

    await open({ root: { kind: 'list', id: fx.listId } });
    expect(await domainErrorOf(core.agentLinkTasks(agentCtx(), a.id, { otherTaskId: outside.id, kind: 'blocks' }, key()))).toEqual({ kind: 'not_found', resource: 'task' });
    await endSession(core, fx.ctx, grant.sessionId);

    await open();
    expect(await domainErrorOf(core.agentLinkTasks(agentCtx(), a.id, { otherTaskId: hidden.id, kind: 'blocks' }, key()))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(await domainErrorOf(core.agentLinkTasks(agentCtx(), hidden.id, { otherTaskId: a.id, kind: 'blocks' }, key()))).toEqual({ kind: 'forbidden' });
    expect(await used()).toBe(0);
    expect(await linkRows()).toEqual([]);
  });

  it('[core:agent-links] unlink_tasks removes a manual link from either end, with remove_link on both tasks; a mention, a link of another task or one whose other end is out of reach is not_found', async () => {
    const otherList = (await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId })).list.id;
    const a = await newTask('A');
    const b = await newTask('B');
    const far = await newTask('Far', otherList);
    const archived = await newTask('Archived one');
    const personLink = (await core.createTaskLink(fx.ctx, a.id, { relation: 'blocks', otherTaskId: b.id }, key())).response;
    const farLink = (await core.createTaskLink(fx.ctx, a.id, { relation: 'related', otherTaskId: far.id }, key())).response;
    const archivedLink = (await core.createTaskLink(fx.ctx, a.id, { relation: 'related', otherTaskId: archived.id }, key())).response;
    await archive(archived.id);
    const [mention] = await testDb.db
      .insert(links)
      .values({ workspaceId: fx.workspaceId, fromItemId: a.id, toItemId: b.id, kind: 'mentions', category: 'extracted', transformVersion: '1', traceId: TRACE, sourceRevision: 1 })
      .returning({ id: links.id });

    await open({ root: { kind: 'list', id: fx.listId } });
    const notFoundLink = { kind: 'not_found', resource: 'link' };
    expect(await domainErrorOf(core.agentUnlinkTasks(agentCtx(), a.id, { linkId: String(mention?.id) }, key()))).toEqual(notFoundLink);
    expect(await domainErrorOf(core.agentUnlinkTasks(agentCtx(), a.id, { linkId: farLink.id }, key()))).toEqual(notFoundLink);
    expect(await domainErrorOf(core.agentUnlinkTasks(agentCtx(), a.id, { linkId: archivedLink.id }, key()))).toEqual(notFoundLink);
    const stranger = await newTask('Strange one');
    expect(await domainErrorOf(core.agentUnlinkTasks(agentCtx(), stranger.id, { linkId: personLink.id }, key()))).toEqual(notFoundLink);
    expect(await used()).toBe(0);

    const removed = await core.agentUnlinkTasks(agentCtx(), b.id, { linkId: personLink.id }, key());
    expect(removed).toEqual({ response: { id: b.id, ref: b.ref, linkId: personLink.id }, replayed: false });
    expect((await linkRows()).map((row) => row.id)).not.toContain(personLink.id);
    expect(await activitiesOf(b.id, ['remove_link'])).toEqual([
      { operation: 'remove_link', actorId: fx.agentActorId, sessionId: grant.sessionId, traceId: TRACE, revision: null, before: { linkId: personLink.id, relation: 'blocked_by', ref: a.ref }, after: null },
    ]);
    expect(await activitiesOf(a.id, ['remove_link'])).toHaveLength(1);
    expect(await used()).toBe(1);
    expect(await revisionOf(a.id)).toBe(1);
    expect(await domainErrorOf(core.agentUnlinkTasks(agentCtx(), a.id, { linkId: personLink.id }, key()))).toEqual(notFoundLink);
  });
});

describe('[core:agent-recurrence] set_task_recurrence by the agent', () => {
  it('[core:agent-recurrence] sets, changes and stops the rule; the same rule again writes no activity; each call debits the quota and the revision stays', async () => {
    await open();
    const task = await newTask('Repeats', fx.listId, FAR_DUE);
    const weekly = { rule: { kind: 'weekly' as const, weekdays: [5, 1, 1] }, from: 'due' as const };

    const set = await core.agentSetTaskRecurrence(agentCtx(), task.id, { recurrence: weekly }, key());
    expect(set.response).toEqual({ id: task.id, ref: task.ref, recurrence: { rule: { kind: 'weekly', weekdays: [1, 5] }, from: 'due' } });
    await core.agentSetTaskRecurrence(agentCtx(), task.id, { recurrence: { rule: { kind: 'weekly', weekdays: [1, 5] }, from: 'due' } }, key());
    const monthly = await core.agentSetTaskRecurrence(agentCtx(), task.id, { recurrence: { rule: { kind: 'monthly' }, from: 'closed' } }, key());
    expect(monthly.response.recurrence).toEqual({ rule: { kind: 'monthly' }, from: 'closed' });
    expect((await core.getTaskRecurrence(fx.ctx, task.id)).recurrence).toEqual({ rule: { kind: 'monthly' }, from: 'closed' });
    const stopped = await core.agentSetTaskRecurrence(agentCtx(), task.id, { recurrence: null }, key());
    expect(stopped.response.recurrence).toBeNull();
    expect((await core.getTaskRecurrence(fx.ctx, task.id)).recurrence).toBeNull();

    const rows = await activitiesOf(task.id, ['set_recurrence']);
    expect(rows.map((row) => row.after)).toEqual([{ rule: { kind: 'weekly', weekdays: [1, 5] }, from: 'due' }, { rule: { kind: 'monthly' }, from: 'closed' }, null]);
    expect(rows.every((row) => row.actorId === fx.agentActorId && row.sessionId === grant.sessionId && row.revision === null)).toBe(true);
    expect(await used()).toBe(4);
    expect(await revisionOf(task.id)).toBe(1);
  });

  it('[core:agent-recurrence] an invalid rule is validation; an archived task is task_archived; a "Local only" space is forbidden', async () => {
    await open();
    const task = await newTask('Repeats');
    expect((await domainErrorOf(core.agentSetTaskRecurrence(agentCtx(), task.id, { recurrence: { rule: { kind: 'every_n_days', interval: 0 }, from: 'due' } }, key()))).kind).toBe('validation');
    const archived = await newTask('Archived one');
    await archive(archived.id);
    expect(await domainErrorOf(core.agentSetTaskRecurrence(agentCtx(), archived.id, { recurrence: null }, key()))).toEqual({
      kind: 'validation',
      issues: [expect.objectContaining({ path: ['taskId'], code: 'task_archived' })],
    });
    await core.setSpaceAiPolicy(fx.ctx, fx.spaceId, { aiPolicy: 'local_only' }, key());
    expect(await domainErrorOf(core.agentSetTaskRecurrence(agentCtx(), task.id, { recurrence: { rule: { kind: 'daily' }, from: 'due' } }, key()))).toEqual({ kind: 'forbidden' });
    expect(await used()).toBe(0);
  });
});

describe('[core:agent-reminders] add_reminder and remove_reminder by the agent', () => {
  it('[core:agent-reminders] before the due date and at a fixed instant: the reminder belongs to the person who authorized the session, in the time zone of their profile, and the notification goes to them', async () => {
    await setTimeZone('Asia/Tokyo');
    await open();
    const task = await newTask('Remind', fx.listId, FAR_DUE);

    const before = await core.agentAddReminder(agentCtx(), task.id, { trigger: { kind: 'before_due', daysBefore: 1, time: '09:00' } }, key());
    const fixed = await core.agentAddReminder(agentCtx(), task.id, { trigger: { kind: 'at', at: '2099-01-05T10:00:00-03:00' } }, key());

    expect(before.response).toEqual({
      id: task.id,
      ref: task.ref,
      reminder: { id: before.response.reminder.id, trigger: { kind: 'before_due', daysBefore: 1, time: '09:00' }, fireAt: '2099-01-09T00:00:00.000Z', state: 'scheduled' },
    });
    expect(before.response.reminder.id).not.toBe(fixed.response.reminder.id);
    expect(fixed.response.reminder).toMatchObject({ trigger: { kind: 'at', at: '2099-01-05T13:00:00.000Z' }, fireAt: '2099-01-05T13:00:00.000Z' });
    const owners = await testDb.db.select({ author: reminders.authorActorId }).from(reminders).where(eq(reminders.itemId, task.id));
    expect(owners).toEqual([{ author: fx.actorId }, { author: fx.actorId }]);
    expect(await activitiesOf(task.id, ['add_reminder'])).toEqual(
      expect.arrayContaining([
        { operation: 'add_reminder', actorId: fx.agentActorId, sessionId: grant.sessionId, traceId: TRACE, revision: null, before: null, after: { kind: 'before_due', daysBefore: 1, time: '09:00', reminderId: before.response.reminder.id } },
      ]),
    );
    expect(await used()).toBe(2);
    expect(await revisionOf(task.id)).toBe(1);
    expect(await core.listTaskReminderSummaries(grant.ctx, task.ref)).toEqual([before.response.reminder, fixed.response.reminder]);

    await dispatchDueReminders(testDb.db, fx.workspaceId, new Date('2099-01-09T00:00:01Z'), { lastAttempt: false });
    const sent = await testDb.db.select({ recipient: notifications.recipientActorId }).from(notifications).where(eq(notifications.workspaceId, fx.workspaceId));
    expect(sent).toEqual([{ recipient: fx.actorId }, { recipient: fx.actorId }]);
  });

  it('[core:agent-reminders] an instant in the past is in_the_past and before_due without a due date is due_date_required, with no debit', async () => {
    await open();
    const task = await newTask('No due date');
    expect(await domainErrorOf(core.agentAddReminder(agentCtx(), task.id, { trigger: { kind: 'at', at: '2001-01-01T00:00:00Z' } }, key()))).toEqual({
      kind: 'validation',
      issues: [expect.objectContaining({ path: ['trigger', 'at'], code: 'in_the_past' })],
    });
    expect(await domainErrorOf(core.agentAddReminder(agentCtx(), task.id, { trigger: { kind: 'before_due', daysBefore: 0, time: '08:00' } }, key()))).toEqual({
      kind: 'validation',
      issues: [expect.objectContaining({ path: ['trigger'], code: 'due_date_required' })],
    });
    expect(await used()).toBe(0);
  });

  it('[core:agent-reminders] remove_reminder removes a reminder of the task in any state, with the activity; one of another task or already removed is not_found', async () => {
    await open();
    const task = await newTask('Remind', fx.listId, FAR_DUE);
    const other = await newTask('Other', fx.listId, FAR_DUE);
    const own = (await core.createReminder(fx.ctx, task.id, { kind: 'at', at: '2099-01-02T00:00:00Z' }, key(), new Date())).response;
    const foreign = (await core.createReminder(fx.ctx, other.id, { kind: 'at', at: '2099-01-02T00:00:00Z' }, key(), new Date())).response;
    await dispatchDueReminders(testDb.db, fx.workspaceId, new Date('2099-01-03T00:00:00Z'), { lastAttempt: false });

    expect(await domainErrorOf(core.agentRemoveReminder(agentCtx(), task.id, { reminderId: foreign.id }, key()))).toEqual({ kind: 'not_found', resource: 'reminder' });
    const removed = await core.agentRemoveReminder(agentCtx(), task.id, { reminderId: own.id }, key());
    expect(removed.response).toEqual({ id: task.id, ref: task.ref, reminderId: own.id });
    expect(await core.listTaskReminderSummaries(fx.ctx, task.id)).toEqual([]);
    expect(await activitiesOf(task.id, ['remove_reminder'])).toEqual([
      { operation: 'remove_reminder', actorId: fx.agentActorId, sessionId: grant.sessionId, traceId: TRACE, revision: null, before: { kind: 'at', at: '2099-01-02T00:00:00.000Z', reminderId: own.id }, after: null },
    ]);
    expect(await domainErrorOf(core.agentRemoveReminder(agentCtx(), task.id, { reminderId: own.id }, key()))).toEqual({ kind: 'not_found', resource: 'reminder' });
    expect(await used()).toBe(1);
  });

  it('[core:agent-reminders] the reminders read for get_item: up to 20, without the removed ones; an archived task is not_found', async () => {
    const task = await newTask('Many', fx.listId, FAR_DUE);
    const created = [];
    for (let day = 1; day <= 21; day += 1) created.push((await core.createReminder(fx.ctx, task.id, { kind: 'at', at: `2098-12-${String(day).padStart(2, '0')}T00:00:00Z` }, key(), new Date())).response);
    await core.deleteReminder(fx.ctx, String(created[0]?.id), key(), new Date());
    const listed = await core.listTaskReminderSummaries(fx.ctx, task.id);
    expect(listed).toHaveLength(20);
    expect(listed.map((reminder) => reminder.id)).toEqual(created.slice(1).map((reminder) => reminder.id));
    await archive(task.id);
    expect(await domainErrorOf(core.listTaskReminderSummaries(fx.ctx, task.id))).toEqual({ kind: 'not_found', resource: 'task' });
  });

  it('[core:agent-reminders] the reach and the owner helpers: the person (no agent scope) reaches every list and owns the reminders they schedule', async () => {
    await setTimeZone('Europe/Lisbon');
    const ctx = { workspaceId: WorkspaceId.parse(fx.workspaceId), actorId: ActorId.parse(fx.actorId) };
    const result = await inTransaction(testDb.db, async (tx) => ({
      reach: await listInAgentReach(tx, ctx.workspaceId, null, fx.listId),
      owner: await reminderOwnerOf(tx, ctx, null),
    }));
    expect(result).toEqual({ reach: true, owner: { actorId: fx.actorId, timeZone: 'Europe/Lisbon' } });
  });

  it('[core:agent-reminders] whoever authorized the session with no actor in the workspace is forbidden, not an internal error; after leaving the workspace, add_reminder is forbidden with nothing written', async () => {
    const elsewhere = await createCoreFixture(testDb.db, 'Another workspace of the reminders');
    const { user: stranger } = await createUserActor(testDb.db, { workspaceId: elsewhere.workspaceId, name: 'No actor here' });
    const refused = await domainErrorOf(inTransaction(testDb.db, (tx) => personReminderOwner(tx, WorkspaceId.parse(fx.workspaceId), stranger.id)));
    expect(refused).toEqual({ kind: 'forbidden' });

    const { user, actor } = await createUserActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Who authorized and left' });
    await open({ ctx: { workspaceId: fx.workspaceId, actorId: actor.id } });
    const task = await newTask('With reminder', fx.listId, FAR_DUE);
    await removeWorkspaceMember(testDb.db, fx.workspaceId, user.id);
    expect(await domainErrorOf(core.agentAddReminder(agentCtx(), task.id, { trigger: { kind: 'at', at: '2099-01-02T00:00:00Z' } }, key()))).toEqual({ kind: 'forbidden' });
    expect(await core.listTaskReminderSummaries(fx.ctx, task.id)).toEqual([]);
  });
});

function writes(ctx: { workspaceId: string; actorId: string; tokenId?: string }, ids: { task: string; other: string; link: string; reminder: string }, now?: Date) {
  return {
    link_tasks: () => core.agentLinkTasks(ctx, ids.task, { otherTaskId: ids.other, kind: 'related' }, key(), now),
    unlink_tasks: () => core.agentUnlinkTasks(ctx, ids.task, { linkId: ids.link }, key(), now),
    set_task_recurrence: () => core.agentSetTaskRecurrence(ctx, ids.task, { recurrence: { rule: { kind: 'daily' }, from: 'due' } }, key(), now),
    add_reminder: () => core.agentAddReminder(ctx, ids.task, { trigger: { kind: 'at', at: '2099-01-01T00:00:00Z' } }, key(), now),
    remove_reminder: () => core.agentRemoveReminder(ctx, ids.task, { reminderId: ids.reminder }, key(), now),
  };
}

describe('[core:agent-task-writes-without-session] the five writes require an active session and quota', () => {
  async function scene() {
    const task = await newTask('Target', fx.listId, FAR_DUE);
    const other = await newTask('Other');
    const link = (await core.createTaskLink(fx.ctx, task.id, { relation: 'blocks', otherTaskId: other.id }, key())).response;
    const reminder = (await core.createReminder(fx.ctx, task.id, { kind: 'at', at: '2099-01-02T00:00:00Z' }, key(), new Date())).response;
    return { task: task.id, other: other.id, link: link.id, reminder: reminder.id };
  }

  async function footprint(taskId: string) {
    const rows = await testDb.db.select({ operation: activity.operation }).from(activity).where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.actorId, fx.agentActorId)));
    return {
      activities: rows.length,
      links: (await linkRows()).length,
      reminders: (await core.listTaskReminderSummaries(fx.ctx, taskId)).length,
      recurrence: (await core.getTaskRecurrence(fx.ctx, taskId)).recurrence,
    };
  }

  async function expectAllRefused(ctx: Parameters<typeof writes>[0], ids: Awaited<ReturnType<typeof scene>>, expected: unknown, now?: Date) {
    const before = await footprint(ids.task);
    for (const write of Object.values(writes(ctx, ids, now))) expect(await domainErrorOf(write())).toEqual(expected);
    expect(await footprint(ids.task)).toEqual(before);
  }

  it('[core:agent-task-writes-without-session] with the connection revoked or expired: forbidden on all five, with nothing written; a closed period does not refuse', async () => {
    const ids = await scene();
    const now = new Date();
    await open({ now });
    await testDb.db.update(connections).set({ expiresAt: new Date(now.getTime() + 60 * 60 * 1000) }).where(eq(connections.id, grant.tokenId));
    await expectAllRefused(grant.ctx, ids, { kind: 'forbidden' }, new Date(now.getTime() + 2 * 60 * 60 * 1000));
    await testDb.db.update(connections).set({ revokedAt: now }).where(eq(connections.id, grant.tokenId));
    await expectAllRefused(grant.ctx, ids, { kind: 'forbidden' });
    expect(await used()).toBe(0);

    await open();
    await endSession(core, fx.ctx, grant.sessionId);
    await core.agentSetTaskRecurrence(grant.ctx, ids.task, { recurrence: { rule: { kind: 'monthly' }, from: 'due' } }, key());
  });

  it('[core:agent-task-writes-without-session] the person does not use the agent writes: forbidden on all five, before reserving the key', async () => {
    const ids = await scene();
    await expectAllRefused(fx.ctx, ids, { kind: 'forbidden' });
    const keys = await testDb.pool.query<{ total: string }>(
      `SELECT count(*) AS total FROM idempotency_keys WHERE workspace_id = $1 AND operation IN ('link_tasks', 'unlink_tasks', 'set_task_recurrence', 'add_reminder', 'remove_reminder')`,
      [fx.workspaceId],
    );
    expect(keys.rows[0]?.total).toBe('0');
  });

  it('[core:agent-task-writes-without-session] without tasks:write: forbidden naming the scope on all five, with nothing written', async () => {
    const ids = await scene();
    await open({ scopes: ['docs:write', 'structure:write'] });
    await expectAllRefused(grant.ctx, ids, { kind: 'forbidden', scope: 'tasks:write' });
    expect(await used()).toBe(0);
  });
});

describe('[core:agent-task-writes-idempotency] the key of the five writes', () => {
  it('[core:agent-task-writes-idempotency] the same key returns the stored response with no new effect nor debit; the same key with another request is conflict idempotency', async () => {
    await open();
    const a = await newTask('A', fx.listId, FAR_DUE);
    const b = await newTask('B');
    const c = await newTask('C');
    const keys = { link: key(), unlink: key(), recurrence: key(), add: key(), remove: key() };

    const linked = await core.agentLinkTasks(agentCtx(), a.id, { otherTaskId: b.id, kind: 'blocks' }, keys.link);
    const unlinked = await core.agentUnlinkTasks(agentCtx(), a.id, { linkId: linked.response.link.id }, keys.unlink);
    const ruled = await core.agentSetTaskRecurrence(agentCtx(), a.id, { recurrence: { rule: { kind: 'daily' }, from: 'due' } }, keys.recurrence);
    const added = await core.agentAddReminder(agentCtx(), a.id, { trigger: { kind: 'at', at: '2099-01-01T00:00:00Z' } }, keys.add);
    const removed = await core.agentRemoveReminder(agentCtx(), a.id, { reminderId: added.response.reminder.id }, keys.remove);
    const counts = async () => ({ used: await used(), activities: (await activitiesOf(a.id, ['add_link', 'remove_link', 'set_recurrence', 'add_reminder', 'remove_reminder'])).length, links: (await linkRows()).length });
    const before = await counts();

    expect(await core.agentLinkTasks(agentCtx(), a.id, { otherTaskId: b.id, kind: 'blocks' }, keys.link)).toEqual({ ...linked, replayed: true });
    expect(await core.agentUnlinkTasks(agentCtx(), a.id, { linkId: linked.response.link.id }, keys.unlink)).toEqual({ ...unlinked, replayed: true });
    expect(await core.agentSetTaskRecurrence(agentCtx(), a.id, { recurrence: { rule: { kind: 'daily' }, from: 'due' } }, keys.recurrence)).toEqual({ ...ruled, replayed: true });
    expect(await core.agentAddReminder(agentCtx(), a.id, { trigger: { kind: 'at', at: '2098-12-31T21:00:00-03:00' } }, keys.add)).toEqual({ ...added, replayed: true });
    expect(await core.agentRemoveReminder(agentCtx(), a.id, { reminderId: added.response.reminder.id }, keys.remove)).toEqual({ ...removed, replayed: true });
    expect(await counts()).toEqual(before);

    const idempotency = { kind: 'conflict', reason: 'idempotency' };
    expect(await domainErrorOf(core.agentLinkTasks(agentCtx(), a.id, { otherTaskId: c.id, kind: 'blocks' }, keys.link))).toEqual(idempotency);
    expect(await domainErrorOf(core.agentUnlinkTasks(agentCtx(), a.id, { linkId: randomUUID() }, keys.unlink))).toEqual(idempotency);
    expect(await domainErrorOf(core.agentSetTaskRecurrence(agentCtx(), a.id, { recurrence: null }, keys.recurrence))).toEqual(idempotency);
    expect(await domainErrorOf(core.agentAddReminder(agentCtx(), a.id, { trigger: { kind: 'at', at: '2099-02-01T00:00:00Z' } }, keys.add))).toEqual(idempotency);
    expect(await domainErrorOf(core.agentRemoveReminder(agentCtx(), a.id, { reminderId: randomUUID() }, keys.remove))).toEqual(idempotency);
    expect(await counts()).toEqual(before);
  });
});
