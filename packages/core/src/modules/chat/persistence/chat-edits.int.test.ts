import { FileRef, type ChatPart, type ChatTaskAttachInput, type ChatTaskEditInput } from '@physalis/contracts';
import { activity, actors, attachments, chatMessages, chatTaskEdits, files, idempotencyKeys, items, spaces, tasks } from '@physalis/db';
import { createChatConversation, createCoreFixture, createUserActor, domainErrorOf, grantAgentSession, insertChatMessage, insertFileRow, openTestDb, sessionUsage, type CoreFixture, type TestDb } from '@physalis/testing';
import { and, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb({ max: 10 });
  core = createCore(testDb.db, { indexDebounceSeconds: 0 });
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the edit');
});

const key = () => randomUUID();
const CLOUD = { hideLocalOnly: true } as const;

interface Answer {
  readonly conversationId: string;
  readonly messageId: string;
}

async function streamingAnswer(authorActorId = fx.actorId): Promise<Answer> {
  const { item } = await createChatConversation(testDb.db, { workspaceId: fx.workspaceId, authorActorId, title: 'Adjustments' });
  await insertChatMessage(testDb.db, { workspaceId: fx.workspaceId, conversationItemId: item.id, authorActorId, parts: [{ type: 'text', text: 'change' }] });
  const answer = await insertChatMessage(testDb.db, { workspaceId: fx.workspaceId, conversationItemId: item.id, role: 'assistant', status: 'streaming', parts: [] });
  return { conversationId: item.id, messageId: answer.id };
}

async function newTask(title = 'Review the contract'): Promise<{ readonly id: string; readonly ref: string }> {
  const { response } = await core.createTask(fx.ctx, { listId: fx.listId, title, descriptionMd: 'Old text', priority: 'normal' }, key());
  return { id: response.id, ref: response.ref };
}

async function taskRow(id: string) {
  const [row] = await testDb.db.select().from(tasks).where(and(eq(tasks.workspaceId, fx.workspaceId), eq(tasks.itemId, id)));
  return row;
}

async function activityOf(itemId: string) {
  return testDb.db
    .select({ id: activity.id, actorId: activity.actorId, operation: activity.operation, before: activity.before, after: activity.after, revision: activity.revision, compensated: activity.compensatedActivityId })
    .from(activity)
    .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.itemId, itemId), eq(activity.operation, 'update_task')))
    .orderBy(activity.createdAt);
}

async function editRows() {
  return testDb.db.select().from(chatTaskEdits).where(eq(chatTaskEdits.workspaceId, fx.workspaceId));
}

async function brainActors(workspaceId = fx.workspaceId) {
  return testDb.db.select({ id: actors.id, name: actors.name, kind: actors.kind }).from(actors).where(and(eq(actors.workspaceId, workspaceId), eq(actors.systemKey, 'brain')));
}

async function finishWith(answer: Answer, parts: ChatPart[]): Promise<void> {
  await testDb.db.update(chatMessages).set({ status: 'done', parts: [{ type: 'text', text: 'I changed it.' }, ...parts] }).where(eq(chatMessages.id, answer.messageId));
}

const edit = (answer: Answer, seq: number, input: ChatTaskEditInput, options: { hideLocalOnly: boolean } = CLOUD) =>
  core.applyChatTaskEdit(fx.ctx, { conversationId: answer.conversationId, messageId: answer.messageId, seq }, input, options);

describe('[core:chat-edit-applies] the Brain edit', () => {
  it('[core:chat-edit-applies] applies as the Brain actor, with the activity, the new revision, the chat_task_edits row and the reading texts; repeating the key returns the same without writing', async () => {
    const task = await newTask();
    const answer = await streamingAnswer();
    const input: ChatTaskEditInput = { ref: task.ref, expectedRevision: 1, changes: { status: 'in PROGRESS', dueDate: '2026-11-27', assignee: 'me', priority: 'high', descriptionMd: 'New text' } };

    const result = await edit(answer, 1, input);

    const [brain] = await brainActors();
    expect(brain).toMatchObject({ name: 'Brain', kind: 'agent' });
    if (result.kind !== 'applied') throw new Error('should apply');
    expect(result.revision).toBe(2);
    expect(result.edit).toEqual({
      editId: (await editRows())[0]?.id,
      taskId: task.id,
      ref: task.ref,
      title: 'Review the contract',
      changes: [
        { field: 'descriptionMd', label: 'Description', before: 'previous', after: 'changed' },
        { field: 'status', label: 'Status', before: 'To do', after: 'In progress' },
        { field: 'priority', label: 'Priority', before: 'Normal', after: 'High' },
        { field: 'dueDate', label: 'Due date', before: '—', after: 'Nov 27, 2026' },
        { field: 'assignee', label: 'Assignee', before: '—', after: 'You' },
      ],
      state: 'applied',
    });
    expect(await taskRow(task.id)).toMatchObject({ statusId: fx.statusIds.active, dueDate: '2026-11-27', assigneeActorId: fx.actorId, priority: 'high', descriptionMd: 'New text' });
    const [written] = await activityOf(task.id);
    expect(written).toMatchObject({
      actorId: brain?.id,
      revision: 2,
      before: { statusId: fx.statusIds.notStarted, dueDate: null, assigneeActorId: null, priority: 'normal', descriptionMd: 'Old text' },
      after: { statusId: fx.statusIds.active, dueDate: '2026-11-27', assigneeActorId: fx.actorId, priority: 'high', descriptionMd: 'New text' },
    });
    expect(await editRows()).toEqual([
      expect.objectContaining({ id: result.edit.editId, messageId: answer.messageId, seq: 1, taskId: task.id, revisionAfter: 2, activityId: written?.id, requestedByActorId: fx.actorId, state: 'applied', undoneAt: null }),
    ]);
    const [idempotency] = await testDb.db.select({ key: idempotencyKeys.key, actorId: idempotencyKeys.actorId }).from(idempotencyKeys).where(eq(idempotencyKeys.operation, 'chat_edit_task'));
    expect(idempotency).toEqual({ key: `${answer.messageId}:1`, actorId: brain?.id });

    expect(await edit(answer, 1, input)).toEqual(result);
    expect(await activityOf(task.id)).toHaveLength(1);
    expect(await editRows()).toHaveLength(1);
    expect(await brainActors()).toHaveLength(1);

    await finishWith(answer, [{ type: 'task_edit', ...result.edit }]);
    const read = await core.getConversation(fx.ctx, answer.conversationId, {});
    expect(read.messages.at(-1)?.edits).toEqual([result.edit]);
  });

  it('[core:chat-edit-applies] the status by name without accents; with no real change it does not write; a status that does not exist returns the valid ones and does not spend the key', async () => {
    const task = await newTask();
    const answer = await streamingAnswer();
    const unknown = await edit(answer, 1, { ref: task.ref, expectedRevision: 1, changes: { status: 'Blocked' } });
    expect(unknown).toEqual({ kind: 'unknown_status', ref: task.ref, statuses: ['To do', 'In progress', 'Done'] });
    expect(await editRows()).toEqual([]);

    const unchanged = await edit(answer, 2, { ref: task.ref, expectedRevision: 1, changes: { priority: 'normal' } });
    expect(unchanged).toEqual({ kind: 'unchanged', ref: task.ref, revision: 1 });
    expect(await activityOf(task.id)).toEqual([]);

    const done = await edit(answer, 1, { ref: task.ref, expectedRevision: 1, changes: { status: 'dóne', title: 'Contract reviewed', estimateMinutes: 90, taskType: 'bug', startDate: '2026-11-20' } });
    if (done.kind !== 'applied') throw new Error('should apply');
    expect(done.edit.title).toBe('Contract reviewed');
    expect(done.edit.changes).toEqual([
      { field: 'title', label: 'Title', before: 'Review the contract', after: 'Contract reviewed' },
      { field: 'status', label: 'Status', before: 'To do', after: 'Done' },
      { field: 'taskType', label: 'Type', before: 'Task', after: 'Bug' },
      { field: 'startDate', label: 'Start date', before: '—', after: 'Nov 20, 2026' },
      { field: 'estimateMinutes', label: 'Estimate', before: '—', after: '1 h 30 min' },
    ]);
  });

  it('[core:chat-edit-applies] the update_task core is the same: the agent path goes through the session and spends the quota; the Brain path does not', async () => {
    const agentTask = await newTask();
    const agent = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    await core.updateTask(agent.ctx, { taskId: agentTask.id, expectedRevision: 1, changes: { priority: 'high' } }, key());
    expect((await sessionUsage(testDb.db, agent.sessionId)).used.update_task).toBe(1);
    const brainTask = await newTask();
    expect((await edit(await streamingAnswer(), 1, { ref: brainTask.ref, expectedRevision: 1, changes: { priority: 'high' } })).kind).toBe('applied');
    expect((await sessionUsage(testDb.db, agent.sessionId)).used.update_task).toBe(1);
  });

  it('[core:chat-edit-applies] the assignee who was another person appears by name; removing it becomes "—"; a task that does not exist, a response that is not running, the conversation of another person and the agent are refused', async () => {
    const task = await newTask();
    const { actor: other } = await createUserActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Carla' });
    await core.updateTask(fx.ctx, { taskId: task.id, expectedRevision: 1, changes: { assigneeActorId: other.id } }, key());
    const answer = await streamingAnswer();
    const cleared = await edit(answer, 1, { ref: task.ref, expectedRevision: 2, changes: { assignee: null } });
    expect(cleared.kind === 'applied' ? cleared.edit.changes : null).toEqual([{ field: 'assignee', label: 'Assignee', before: 'Carla', after: '—' }]);

    expect(await domainErrorOf(edit(answer, 2, { ref: 'TASK-999999', expectedRevision: 1, changes: { title: 'x' } }))).toEqual({ kind: 'not_found', resource: 'task' });
    await finishWith(answer, []);
    expect(await domainErrorOf(edit(answer, 3, { ref: task.ref, expectedRevision: 3, changes: { title: 'x' } }))).toEqual({ kind: 'not_found', resource: 'chat_message' });
    const theirs = await streamingAnswer(other.id);
    expect(await domainErrorOf(edit(theirs, 1, { ref: task.ref, expectedRevision: 3, changes: { title: 'x' } }))).toEqual({ kind: 'not_found', resource: 'conversation' });
    const fresh = await streamingAnswer();
    expect(
      await domainErrorOf(core.applyChatTaskEdit({ workspaceId: fx.workspaceId, actorId: fx.agentActorId }, { ...fresh, seq: 1 }, { ref: task.ref, expectedRevision: 3, changes: { title: 'x' } }, CLOUD)),
    ).toEqual({ kind: 'forbidden' });
    expect((await taskRow(task.id))?.assigneeActorId).toBeNull();
  });
});

describe('[core:chat-edit-conflict] the different revision', () => {
  it('[core:chat-edit-conflict] the revision the model read is not the current one: conflict revision, without touching the task, without activity, without an edit and without spending the key', async () => {
    const task = await newTask();
    await core.updateTask(fx.ctx, { taskId: task.id, expectedRevision: 1, changes: { title: 'Changed before' } }, key());
    const answer = await streamingAnswer();
    expect(await domainErrorOf(edit(answer, 1, { ref: task.ref, expectedRevision: 1, changes: { status: 'In progress' } }))).toEqual({ kind: 'conflict', reason: 'revision' });
    expect((await taskRow(task.id))?.statusId).toBe(fx.statusIds.notStarted);
    expect((await activityOf(task.id)).map((row) => row.actorId)).toEqual([fx.actorId]);
    expect(await editRows()).toEqual([]);
    expect((await edit(answer, 1, { ref: task.ref, expectedRevision: 2, changes: { status: 'In progress' } })).kind).toBe('applied');
  });
});

async function appliedEdit(task: { readonly ref: string }, revision: number, changes: ChatTaskEditInput['changes']) {
  const answer = await streamingAnswer();
  const result = await edit(answer, 1, { ref: task.ref, expectedRevision: revision, changes });
  if (result.kind !== 'applied') throw new Error('should apply');
  await finishWith(answer, [{ type: 'task_edit', ...result.edit }]);
  return { answer, edit: result.edit };
}

describe('[core:chat-edit-undo] the undo of the person', () => {
  it('[core:chat-edit-undo] brings back only the fields of the edit, with the activity of the person offsetting the one of the Brain; the conversation shows it undone; repeating writes nothing', async () => {
    const task = await newTask();
    await core.updateTask(fx.ctx, { taskId: task.id, expectedRevision: 1, changes: { estimateMinutes: 30 } }, key());
    const { answer, edit: applied } = await appliedEdit(task, 2, { status: 'In progress', dueDate: '2026-11-27' });
    const undoKey = key();

    const undone = await core.undoChatTaskEdit(fx.ctx, answer.conversationId, answer.messageId, applied.editId, undoKey);

    expect(undone).toEqual({ response: { edit: { ...applied, state: 'undone' } }, replayed: false });
    expect(await taskRow(task.id)).toMatchObject({ statusId: fx.statusIds.notStarted, dueDate: null, estimateMinutes: 30 });
    const history = await activityOf(task.id);
    const [brain] = await brainActors();
    expect(history.map((row) => row.actorId)).toEqual([fx.actorId, brain?.id, fx.actorId]);
    expect(history[2]).toMatchObject({ before: { statusId: fx.statusIds.active, dueDate: '2026-11-27' }, after: { statusId: fx.statusIds.notStarted, dueDate: null }, revision: 4, compensated: history[1]?.id });
    const [undoneRow] = await editRows();
    expect(undoneRow).toMatchObject({ id: applied.editId, state: 'undone' });
    expect(undoneRow?.undoneAt).toBeInstanceOf(Date);
    const read = await core.getConversation(fx.ctx, answer.conversationId, {});
    expect(read.messages.at(-1)?.edits).toEqual([{ ...applied, state: 'undone' }]);
    const exported = await core.exportChatConversation(fx.ctx, answer.conversationId, { format: 'md' });
    expect(exported.markdown).toContain(`**Brain edit:** ${task.ref} — Review the contract (undone)\n- Status: To do → In progress\n- Due date: — → Nov 27, 2026`);

    expect(await core.undoChatTaskEdit(fx.ctx, answer.conversationId, answer.messageId, applied.editId, undoKey)).toEqual({ response: undone.response, replayed: true });
    expect(await core.undoChatTaskEdit(fx.ctx, answer.conversationId, answer.messageId, applied.editId, key())).toEqual({ response: undone.response, replayed: false });
    expect(await activityOf(task.id)).toHaveLength(3);
  });

  it('[core:chat-edit-undo] only the author undoes: the agent is forbidden, the conversation of another person is not_found conversation, and the edit of another response is not_found chat_message', async () => {
    const task = await newTask();
    const { answer, edit: applied } = await appliedEdit(task, 1, { priority: 'urgent' });
    const { actor: other } = await createUserActor(testDb.db, { workspaceId: fx.workspaceId });
    expect(await domainErrorOf(core.undoChatTaskEdit({ workspaceId: fx.workspaceId, actorId: fx.agentActorId }, answer.conversationId, answer.messageId, applied.editId, key()))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.undoChatTaskEdit({ workspaceId: fx.workspaceId, actorId: other.id }, answer.conversationId, answer.messageId, applied.editId, key()))).toEqual({
      kind: 'not_found',
      resource: 'conversation',
    });
    const elsewhere = await streamingAnswer();
    expect(await domainErrorOf(core.undoChatTaskEdit(fx.ctx, elsewhere.conversationId, elsewhere.messageId, applied.editId, key()))).toEqual({ kind: 'not_found', resource: 'chat_message' });
    expect(await domainErrorOf(core.undoChatTaskEdit(fx.ctx, answer.conversationId, randomUUID(), applied.editId, key()))).toEqual({ kind: 'not_found', resource: 'chat_message' });
    expect((await taskRow(task.id))?.priority).toBe('urgent');
  });
});

describe('[core:chat-edit-undo-changed-after] the task changed after the edit', () => {
  it('[core:chat-edit-undo-changed-after] the check is per field: the person changed the same field, validation edit_changed_after on editId, without writing; another field does not block it', async () => {
    const task = await newTask();
    const { answer, edit: applied } = await appliedEdit(task, 1, { status: 'In progress' });
    await core.updateTask(fx.ctx, { taskId: task.id, expectedRevision: 2, changes: { statusId: fx.statusIds.closed } }, key());

    expect(await domainErrorOf(core.undoChatTaskEdit(fx.ctx, answer.conversationId, answer.messageId, applied.editId, key()))).toEqual({
      kind: 'validation',
      issues: [{ path: ['editId'], code: 'edit_changed_after' }],
    });
    expect(await taskRow(task.id)).toMatchObject({ statusId: fx.statusIds.closed });
    expect(await activityOf(task.id)).toHaveLength(2);
    expect(await editRows()).toEqual([expect.objectContaining({ state: 'applied', undoneAt: null })]);

    const other = await newTask('Other');
    const second = await appliedEdit(other, 1, { status: 'In progress' });
    await core.updateTask(fx.ctx, { taskId: other.id, expectedRevision: 2, changes: { title: 'Other change' } }, key());
    await core.undoChatTaskEdit(fx.ctx, second.answer.conversationId, second.answer.messageId, second.edit.editId, key());
    expect(await taskRow(other.id)).toMatchObject({ statusId: fx.statusIds.notStarted });
    expect((await core.getTask(fx.ctx, other.id)).title).toBe('Other change');
  });

  it('[core:chat-edit-undo-changed-after] two edits of the same task in the same response: undoing the second and then the first brings back the original', async () => {
    const task = await newTask();
    const answer = await streamingAnswer();
    const first = await edit(answer, 1, { ref: task.ref, expectedRevision: 1, changes: { status: 'In progress' } });
    const second = await edit(answer, 2, { ref: task.ref, expectedRevision: 2, changes: { status: 'Done', priority: 'urgent' } });
    if (first.kind !== 'applied' || second.kind !== 'applied') throw new Error('should apply');
    await finishWith(answer, []);
    expect(await domainErrorOf(core.undoChatTaskEdit(fx.ctx, answer.conversationId, answer.messageId, first.edit.editId, key()))).toMatchObject({ kind: 'validation' });
    await core.undoChatTaskEdit(fx.ctx, answer.conversationId, answer.messageId, second.edit.editId, key());
    await core.undoChatTaskEdit(fx.ctx, answer.conversationId, answer.messageId, first.edit.editId, key());
    expect(await taskRow(task.id)).toMatchObject({ statusId: fx.statusIds.notStarted, priority: 'normal' });
    expect((await core.getConversation(fx.ctx, answer.conversationId, {})).messages.at(-1)?.edits?.map((item) => item.state)).toEqual(['undone', 'undone']);
  });

  it('[core:chat-edit-undo] the task in the "Trash" is nonexistent: neither the edit nor the undo finds it (not_found task); permanently deleted, the edit goes with it', async () => {
    const task = await newTask();
    const { answer, edit: applied } = await appliedEdit(task, 1, { priority: 'high' });
    await core.deleteTask(fx.ctx, task.id, { expectedRevision: 2 }, key());
    expect((await core.getConversation(fx.ctx, answer.conversationId, {})).messages.at(-1)?.edits).toEqual([{ ...applied, title: task.ref }]);
    expect(await domainErrorOf(core.undoChatTaskEdit(fx.ctx, answer.conversationId, answer.messageId, applied.editId, key()))).toEqual({ kind: 'not_found', resource: 'task' });
    const next = await streamingAnswer();
    expect(await domainErrorOf(edit(next, 1, { ref: task.ref, expectedRevision: 3, changes: { priority: 'urgent' } }))).toEqual({ kind: 'not_found', resource: 'task' });
    expect((await editRows()).map((row) => row.state)).toEqual(['applied']);
    await core.purgeTrashedTask(fx.ctx, task.id, key());
    expect(await editRows()).toEqual([]);
    expect((await core.getConversation(fx.ctx, answer.conversationId, {})).messages.at(-1)?.edits).toEqual([{ ...applied, title: task.ref }]);
  });
});

describe('[core:chat-edit-undo-recurring] the next occurrence that the edit created', () => {
  async function closedByBrain() {
    const recurring = await newTask('Pay the bill');
    await core.updateTask(fx.ctx, { taskId: recurring.id, expectedRevision: 1, changes: { dueDate: '2026-11-21' } }, key());
    await core.setTaskRecurrence(fx.ctx, recurring.id, { recurrence: { rule: { kind: 'daily' }, from: 'due' } }, key());
    const { revision } = await core.getTask(fx.ctx, recurring.id);
    const answer = await streamingAnswer();
    const result = await edit(answer, 1, { ref: recurring.ref, expectedRevision: revision, changes: { status: 'done' } });
    if (result.kind !== 'applied') throw new Error('should apply');
    await finishWith(answer, []);
    const occurrenceId = (await taskRow(recurring.id))?.recurrenceSpawnedTaskId;
    if (occurrenceId === null || occurrenceId === undefined) throw new Error('should generate the occurrence');
    return { recurring, answer, edit: result.edit, occurrence: await core.getTask(fx.ctx, occurrenceId) };
  }

  it('[core:chat-edit-undo-recurring] the occurrence that did not change since it was born is archived on undo, with the activity of the person; the source reopens and can generate the next one again', async () => {
    const { recurring, answer, edit: applied, occurrence } = await closedByBrain();
    const undone = await core.undoChatTaskEdit(fx.ctx, answer.conversationId, answer.messageId, applied.editId, key());
    const expected = { taskId: occurrence.id, ref: occurrence.ref, title: 'Pay the bill', outcome: 'archived' };
    expect(undone.response.edit).toEqual({ ...applied, state: 'undone', occurrence: expected });
    const [archived] = await testDb.db.select({ archivedAt: items.archivedAt, revision: items.revision }).from(items).where(eq(items.id, occurrence.id));
    expect(archived?.archivedAt).toBeInstanceOf(Date);
    expect(archived?.revision).toBe(2);
    const undoRows = await testDb.db
      .select({ actorId: activity.actorId, before: activity.before, revision: activity.revision, compensated: activity.compensatedActivityId })
      .from(activity)
      .where(and(eq(activity.itemId, occurrence.id), eq(activity.operation, 'undo_chat_edit')));
    expect(undoRows).toHaveLength(1);
    expect(undoRows[0]).toMatchObject({ actorId: fx.actorId, before: { archivedAt: null }, revision: 2 });
    expect(undoRows[0]?.compensated).not.toBeNull();
    expect(await taskRow(recurring.id)).toMatchObject({ statusId: fx.statusIds.notStarted, recurrenceSpawnedTaskId: null });
    expect((await core.undoChatTaskEdit(fx.ctx, answer.conversationId, answer.messageId, applied.editId, key())).response).toEqual(undone.response);
    expect((await core.getConversation(fx.ctx, answer.conversationId, {})).messages.at(-1)?.edits).toEqual([undone.response.edit]);
  });

  it('[core:chat-edit-undo-recurring] the occurrence that changed later stays, and the outcome says it stayed; the deleted one does not appear', async () => {
    const { answer, edit: applied, occurrence } = await closedByBrain();
    await core.updateTask(fx.ctx, { taskId: occurrence.id, expectedRevision: 1, changes: { title: 'Pay the electricity bill' } }, key());
    const undone = await core.undoChatTaskEdit(fx.ctx, answer.conversationId, answer.messageId, applied.editId, key());
    expect(undone.response.edit.occurrence).toEqual({ taskId: occurrence.id, ref: occurrence.ref, title: 'Pay the electricity bill', outcome: 'kept' });
    expect(await core.getTask(fx.ctx, occurrence.id)).toMatchObject({ revision: 2, archivedAt: null });
    await core.deleteTask(fx.ctx, occurrence.id, { expectedRevision: 2 }, key());
    expect((await core.getConversation(fx.ctx, answer.conversationId, {})).messages.at(-1)?.edits?.[0]?.occurrence).toEqual({ taskId: occurrence.id, ref: occurrence.ref, title: occurrence.ref, outcome: 'kept' });

    const trashed = await closedByBrain();
    await core.deleteTask(fx.ctx, trashed.occurrence.id, { expectedRevision: 1 }, key());
    const quiet = await core.undoChatTaskEdit(fx.ctx, trashed.answer.conversationId, trashed.answer.messageId, trashed.edit.editId, key());
    expect(quiet.response.edit).toEqual({ ...trashed.edit, state: 'undone' });
  });
});

describe('[core:chat-edit-turn-failed] the edit appears even without the part', () => {
  it('[core:chat-edit-turn-failed] the response failed or stopped after the edit (or the edit in flight was written after the parts): the reread conversation shows the edit from the table, the undo holds and the history of the model carries it', async () => {
    const task = await newTask();
    const conversationId = (await core.createConversation(fx.ctx, {}, key())).response.id;
    const cloud = { providerKind: 'cloud', provider: 'openai', model: 'cloud-model' } as const;
    const turn = await core.startChatTurn(fx.ctx, conversationId, { kind: 'send', messageId: randomUUID(), text: `change ${task.ref}`, context: [], ...cloud });
    if (turn.kind !== 'started') throw new Error('the turn should start');
    const result = await edit({ conversationId, messageId: turn.assistantMessageId }, 1, { ref: task.ref, expectedRevision: 1, changes: { status: 'In progress' } });
    if (result.kind !== 'applied') throw new Error('should apply');
    await core.finishChatTurn(fx.ctx, conversationId, turn.assistantMessageId, { status: 'failed', parts: [], usageId: null, traceId: null, errorCode: 'provider_error' });

    const read = await core.getConversation(fx.ctx, conversationId, {});
    expect(read.messages.at(-1)).toMatchObject({ status: 'failed', edits: [result.edit] });
    const next = await core.startChatTurn(fx.ctx, conversationId, { kind: 'send', messageId: randomUUID(), text: 'and now?', context: [], ...cloud });
    if (next.kind !== 'started') throw new Error('the turn should start');
    expect(next.history.map((turnText) => turnText.text)).toEqual([`change ${task.ref}`, `[Brain edit on ${task.ref}: Status: To do → In progress.]`]);
    await core.finishChatTurn(fx.ctx, conversationId, next.assistantMessageId, { status: 'stopped', parts: [{ type: 'text', text: 'I stopped.' }], usageId: null, traceId: null, errorCode: null });

    const undone = await core.undoChatTaskEdit(fx.ctx, conversationId, turn.assistantMessageId, result.edit.editId, key());
    expect(undone.response.edit.state).toBe('undone');
    expect((await taskRow(task.id))?.statusId).toBe(fx.statusIds.notStarted);
  });
});

describe('[core:chat-edit-single-actor] the Brain actor', () => {
  it('[core:chat-edit-single-actor] two simultaneous turns in a workspace without a Brain use the same actor: a single Brain', async () => {
    expect(await brainActors()).toEqual([]);
    const [first, second] = [await newTask('One item'), await newTask('Other')];
    const [a, b] = [await streamingAnswer(), await streamingAnswer()];
    const results = await Promise.all([edit(a, 1, { ref: first.ref, expectedRevision: 1, changes: { priority: 'high' } }), edit(b, 1, { ref: second.ref, expectedRevision: 1, changes: { priority: 'high' } })]);
    expect(results.map((result) => result.kind)).toEqual(['applied', 'applied']);
    const brains = await brainActors();
    expect(brains).toHaveLength(1);
    const authors = [...(await activityOf(first.id)), ...(await activityOf(second.id))].map((row) => row.actorId);
    expect(authors).toEqual([brains[0]?.id, brains[0]?.id]);
    const created = await core.createConnection(fx.ctx, { name: 'Brain', scopes: [], places: [{ kind: 'workspace' }] }, key(), new Date());
    expect(created.response.connection.agent.id).not.toBe(brains[0]?.id);
  });
});

describe('[core:chat-edit-local-only] the task in a "Local only" space', () => {
  it('[core:chat-edit-local-only] with a cloud model it is invisible (not_found task, writing nothing); with a local model, it edits', async () => {
    const task = await newTask();
    await testDb.db.update(spaces).set({ aiPolicy: 'local_only' }).where(eq(spaces.id, fx.spaceId));
    const answer = await streamingAnswer();
    expect(await domainErrorOf(edit(answer, 1, { ref: task.ref, expectedRevision: 1, changes: { priority: 'high' } }))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(await editRows()).toEqual([]);
    expect((await taskRow(task.id))?.priority).toBe('normal');
    expect((await edit(answer, 2, { ref: task.ref, expectedRevision: 1, changes: { priority: 'high' } }, { hideLocalOnly: false })).kind).toBe('applied');
  });
});

describe('[core:chat-attach] the Brain attaches files from the chat or tasks without bumping revision', () => {
  const attach = (answer: Answer, seq: number, input: ChatTaskAttachInput, options: { hideLocalOnly: boolean } = CLOUD) =>
    core.applyChatTaskAttach(fx.ctx, { conversationId: answer.conversationId, messageId: answer.messageId, seq }, input, options);

  let fileSeq = 900;
  async function seedChatFile(conversationId: string, authorActorId = fx.actorId, state: 'available' | 'pending' | 'deleted' = 'available', name = 'proposal.pdf') {
    const { item } = await insertFileRow(testDb.db, {
      workspaceId: fx.workspaceId,
      authorActorId,
      title: name,
      ref: `FILE-${String(++fileSeq)}`,
      state,
      ...(state === 'available' ? { availableAt: new Date() } : {}),
      sizeBytes: 512,
      sha256: 'a'.repeat(64),
    });
    await testDb.db.insert(attachments).values({
      workspaceId: fx.workspaceId,
      ownerItemId: conversationId,
      ownerItemType: 'chat',
      fileItemId: item.id,
      authorActorId,
    });
    return { ...item, ref: FileRef.parse(item.ref) };
  }

  it('[core:chat-attach] attaches a chat file to a revision-1 task, replays idempotently, reports already_attached, and undoes cleanly while keeping the shared chat file available', async () => {
    const task = await newTask('Read proposal');
    const answer = await streamingAnswer();
    const file = await seedChatFile(answer.conversationId);

    const applied = await attach(answer, 1, { ref: task.ref, fileRef: file.ref });
    if (applied.kind !== 'applied') throw new Error('should apply');
    expect(applied.edit).toEqual({
      editId: (await editRows())[0]?.id,
      taskId: task.id,
      ref: task.ref,
      title: 'Read proposal',
      changes: [{ field: 'attachment', label: 'Attachment', before: '—', after: `${file.title} (${file.ref})` }],
      state: 'applied',
    });
    expect((await core.getTask(fx.ctx, task.id)).revision).toBe(1);
    expect((await editRows())[0]?.revisionAfter).toBe(1);

    expect(await attach(answer, 1, { ref: task.ref, fileRef: file.ref })).toEqual(applied);
    expect(await attach(answer, 2, { ref: task.ref, fileRef: file.ref })).toEqual({ kind: 'already_attached', ref: task.ref, fileRef: file.ref });
    const links = await testDb.db.select().from(attachments).where(and(eq(attachments.workspaceId, fx.workspaceId), eq(attachments.ownerItemId, task.id)));
    expect(links).toHaveLength(1);
    expect(links[0]?.deletedAt).toBeNull();

    await finishWith(answer, [{ type: 'task_edit', ...applied.edit }]);
    const undone = await core.undoChatTaskEdit(fx.ctx, answer.conversationId, answer.messageId, applied.edit.editId, key());
    expect(undone.response.edit.state).toBe('undone');
    const [afterUndo] = await testDb.db.select().from(attachments).where(and(eq(attachments.workspaceId, fx.workspaceId), eq(attachments.ownerItemId, task.id)));
    expect(afterUndo?.deletedAt).toBeInstanceOf(Date);
    const [fileRow] = await testDb.db.select({ state: files.state }).from(files).where(eq(files.itemId, file.id));
    expect(fileRow?.state).toBe('available');
    expect((await core.undoChatTaskEdit(fx.ctx, answer.conversationId, answer.messageId, applied.edit.editId, key())).response.edit.state).toBe('undone');
  });

  it('[core:chat-attach] enforces archived, missing/private/unavailable files, local_only policy, and undo conflict states (changed after, archived task, deleted task)', async () => {
    const task = await newTask('Task');
    const archivedTask = await newTask('Archived one');
    await core.archiveTasks(fx.ctx, { tasks: [{ taskId: archivedTask.id, expectedRevision: 1 }] }, key());
    const { actor: otherUser } = await createUserActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Another' });
    const otherChat = await streamingAnswer(otherUser.id);
    const privateFile = await seedChatFile(otherChat.conversationId, otherUser.id, 'available', 'private.pdf');
    const answer = await streamingAnswer();
    const pendingFile = await seedChatFile(answer.conversationId, fx.actorId, 'pending', 'pending.pdf');
    const ready = await seedChatFile(answer.conversationId, fx.actorId, 'available', 'ok.pdf');

    expect(await domainErrorOf(attach(answer, 1, { ref: archivedTask.ref, fileRef: ready.ref }))).toEqual({
      kind: 'validation',
      issues: [{ path: ['ref'], code: 'task_archived' }],
    });
    expect(await domainErrorOf(attach(answer, 2, { ref: task.ref, fileRef: privateFile.ref }))).toEqual({ kind: 'not_found', resource: 'file' });
    expect(await domainErrorOf(attach(answer, 3, { ref: task.ref, fileRef: pendingFile.ref }))).toEqual({ kind: 'not_found', resource: 'file' });

    const [localList] = await testDb.db.select().from(spaces).where(eq(spaces.id, fx.spaceId));
    expect(localList).toBeDefined();
    await testDb.db.update(spaces).set({ aiPolicy: 'local_only' }).where(eq(spaces.id, fx.spaceId));
    expect(await domainErrorOf(attach(answer, 4, { ref: task.ref, fileRef: ready.ref }, CLOUD))).toEqual({ kind: 'not_found', resource: 'task' });
    const localApplied = await attach(answer, 5, { ref: task.ref, fileRef: ready.ref }, { hideLocalOnly: false });
    if (localApplied.kind !== 'applied') throw new Error('local model should apply');
    await finishWith(answer, [{ type: 'task_edit', ...localApplied.edit }]);
    await testDb.db.update(spaces).set({ aiPolicy: 'allowed' }).where(eq(spaces.id, fx.spaceId));

    await core.archiveTasks(fx.ctx, { tasks: [{ taskId: task.id, expectedRevision: 1 }] }, key());
    expect(await domainErrorOf(core.undoChatTaskEdit(fx.ctx, answer.conversationId, answer.messageId, localApplied.edit.editId, key()))).toEqual({
      kind: 'validation',
      issues: [{ path: ['editId'], code: 'task_archived' }],
    });

    const secondTask = await newTask('Detached');
    const secondAnswer = await streamingAnswer();
    const secondApplied = await core.applyChatTaskAttach(
      { ...fx.ctx, traceId: '0af7651916cd43dd8448eb211c80319c' },
      { conversationId: secondAnswer.conversationId, messageId: secondAnswer.messageId, seq: 1 },
      { ref: secondTask.ref, fileRef: ready.ref },
      { hideLocalOnly: false },
    );
    if (secondApplied.kind !== 'applied') throw new Error('should apply');
    await finishWith(secondAnswer, [{ type: 'task_edit', ...secondApplied.edit }]);
    const [att] = await testDb.db.select({ id: attachments.id }).from(attachments).where(and(eq(attachments.workspaceId, fx.workspaceId), eq(attachments.ownerItemId, secondTask.id)));
    await core.removeAttachment(fx.ctx, secondTask.id, att?.id ?? '', key());
    expect(await domainErrorOf(core.undoChatTaskEdit(fx.ctx, secondAnswer.conversationId, secondAnswer.messageId, secondApplied.edit.editId, key()))).toEqual({
      kind: 'validation',
      issues: [{ path: ['editId'], code: 'edit_changed_after' }],
    });

    await core.deleteTask(fx.ctx, secondTask.id, { expectedRevision: 1 }, key());
    expect(await domainErrorOf(core.undoChatTaskEdit(fx.ctx, secondAnswer.conversationId, secondAnswer.messageId, secondApplied.edit.editId, key()))).toEqual({
      kind: 'not_found',
      resource: 'task',
    });
  });
});
