import { ViewOptions } from '@physalis/contracts';
import { activity, checklists, itemTags, tags, tasks, views } from '@physalis/db';
import {
  createCoreFixture,
  deleteTask,
  domainErrorOf,
  endSession,
  grantAgentSession,
  openTestDb,
  taskState,
  undoActivity,
  type AgentGrant,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, eq } from 'drizzle-orm';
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
  fx = await createCoreFixture(testDb.db, 'Undo content workspace');
});

const key = () => randomUUID();
const TRACE = '0af7651916cd43dd8448eb211c80319c';

const newTask = async (title: string) => {
  const { response } = await core.createTask(fx.ctx, { listId: fx.listId, title }, key());
  return { id: response.id, ref: response.ref };
};
const tagNamed = async (name: string) => (await core.createTag(fx.ctx, { name, color: 'blue' }, key())).response;
const tagTask = (taskId: string, tagIds: string[]) => core.setTaskTags(fx.ctx, taskId, { tagIds }, key());
const tagsOf = async (taskId: string) => (await core.listTaskTags(fx.ctx, taskId)).items.map((tag) => tag.name);
const allTagNames = async () => (await testDb.db.select({ name: tags.name }).from(tags).where(eq(tags.workspaceId, fx.workspaceId))).map((row) => row.name).sort();
const fieldOf = async (name: string, type: 'text' | 'number' | 'dropdown', options: string[] = []) =>
  (await core.createField(fx.ctx, { name, type, options: options.map((label) => ({ label, color: 'blue' as const })), listIds: [fx.listId] }, key())).response;
const fieldsOf = async (taskId: string) => (await core.listTaskFields(fx.ctx, taskId)).fields;
const checklistsOf = async (taskId: string) => (await core.listChecklists(fx.ctx, taskId)).items;
const revisionOf = async (taskId: string) => (await taskState(testDb.db, fx.workspaceId, taskId)).revision;
const parentOf = async (taskId: string) => (await testDb.db.select({ parent: tasks.parentTaskId }).from(tasks).where(eq(tasks.itemId, taskId)))[0]?.parent;

async function session(run: (agent: AgentGrant['ctx']) => Promise<void>) {
  const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
  await run(grant.ctx);
  await endSession(core, fx.ctx, grant.sessionId);
  return grant.sessionId;
}

const preview = (sessionId: string) => core.previewUndoAgentSession(fx.ctx, sessionId);
const undo = (sessionId: string, idempotencyKey = key()) => core.undoAgentSession({ ...fx.ctx, traceId: TRACE }, sessionId, idempotencyKey);

describe('[core:undo-session-content] the four content writes', () => {
  it('[core:undo-session-content] the preview and the application bring back tags, fields, checklists, items and the parent, delete the created tag and the created checklist, and the second application does nothing more', async () => {
    const mother = await newTask('Parent');
    const target = await newTask('Target');
    const old = await tagNamed('Old');
    await tagTask(target.id, [old.id]);
    const client = await fieldOf('Client', 'text');
    const points = await fieldOf('Points', 'number');
    const level = await fieldOf('Level', 'dropdown', ['Lowest', 'Highest']);
    const [low, high] = level.options;
    if (low === undefined || high === undefined) throw new Error('options missing');
    await core.setTaskFields(fx.ctx, target.id, { changes: [{ fieldId: client.id, value: 'old' }, { fieldId: level.id, value: low.id }] }, key());
    const existing = (await core.createChecklist(fx.ctx, target.id, { title: 'Old' }, key())).response;
    await core.addChecklistItem(fx.ctx, existing.id, { text: 'Step 1' }, key());
    const withItems = (await core.addChecklistItem(fx.ctx, existing.id, { text: 'Step 2' }, key())).response;
    const [step1, step2] = withItems.items;
    if (step1 === undefined || step2 === undefined) throw new Error('items missing');
    const personRevision = await revisionOf(target.id);

    let lastRevision = 0;
    const sessionId = await session(async (agent) => {
      const renamed = await core.updateTask(agent, { taskId: target.id, expectedRevision: personRevision, changes: { title: 'Title from the agent' } }, key());
      const tagged = await core.agentSetTaskTags(agent, target.id, { expectedRevision: renamed.response.revision, add: ['New', 'Extra'], remove: ['Old'] }, key());
      const filled = await core.agentSetTaskFields(
        agent,
        target.id,
        { expectedRevision: tagged.response.revision, values: [{ fieldId: client.id, value: 'new' }, { fieldId: points.id, value: 5 }, { fieldId: level.id, value: high.id }] },
        key(),
      );
      const listed = await core.agentUpdateChecklist(
        agent,
        target.id,
        {
          expectedRevision: filled.response.revision,
          ops: [
            { op: 'create_checklist', name: 'Plan' },
            { op: 'add_item', checklistName: 'Plan', text: 'x' },
            { op: 'add_item', checklistId: existing.id, text: 'Step 3' },
            { op: 'rename_item', itemId: step1.id, text: 'First' },
            { op: 'set_item_checked', itemId: step2.id, checked: true },
          ],
        },
        key(),
      );
      lastRevision = (await core.agentSetTaskParent(agent, target.id, { expectedRevision: listed.response.revision, parentTaskId: mother.id }, key())).response.revision;
    });
    expect(lastRevision).toBe(personRevision + 5);
    expect(await allTagNames()).toEqual(['Extra', 'New', 'Old']);

    const planned = await preview(sessionId);
    expect(planned).toMatchObject({ items: [{ itemId: target.id, ref: target.ref, title: 'Title from the agent', effect: 'restore', reason: 'changed_by_session' }], alreadyUndone: 0 });
    expect(await tagsOf(target.id)).toEqual(['New', 'Extra']);

    const { response, replayed } = await undo(sessionId);

    expect(replayed).toBe(false);
    expect(response.items).toMatchObject([{ itemId: target.id, title: 'Target', effect: 'restore', reason: 'changed_by_session' }]);
    expect(await tagsOf(target.id)).toEqual(['Old']);
    expect(await allTagNames()).toEqual(['Old']);
    expect(await fieldsOf(target.id)).toEqual({ [client.id]: 'old', [level.id]: low.id });
    const [legacyChecklist, ...others] = await checklistsOf(target.id);
    expect(others).toEqual([]);
    expect(legacyChecklist?.items.map((item) => [item.text, item.done])).toEqual([['Step 1', false], ['Step 2', false]]);
    expect(await parentOf(target.id)).toBeNull();
    expect(await revisionOf(target.id)).toBeGreaterThan(lastRevision);
    expect((await testDb.db.select({ id: checklists.id }).from(checklists).where(eq(checklists.itemId, target.id))).length).toBe(1);

    const compensations = (await undoActivity(testDb.db, fx.workspaceId)).filter((entry) => entry.itemId === target.id);
    expect(compensations).toHaveLength(1);
    expect(compensations[0]).toMatchObject({ actorId: fx.actorId, sessionId: null, traceId: TRACE, before: { title: 'Title from the agent' }, after: { title: 'Target' } });
    const history = (await core.listTaskActivity(fx.ctx, target.id, {})).items.map((item) => item.operation);
    expect(history).toEqual(expect.arrayContaining(['undo_session', 'add_tag', 'remove_tag', 'set_field_value', 'delete_checklist', 'delete_checklist_item', 'update_checklist_item', 'set_task_parent']));
    const tagDeletes = (await undoActivity(testDb.db, fx.workspaceId)).filter((entry) => entry.itemId === null);
    expect(tagDeletes.map((entry) => entry.before)).toEqual([expect.objectContaining({ name: 'New' }), expect.objectContaining({ name: 'Extra' })]);
    expect(tagDeletes.every((entry) => entry.compensatedActivityId !== null)).toBe(true);

    const again = await undo(sessionId);
    expect(again.replayed).toBe(false);
    expect(again.response.items).toEqual([]);
    expect(again.response.alreadyUndone).toBeGreaterThan(0);
    expect(await tagsOf(target.id)).toEqual(['Old']);
    const finalRevision = await revisionOf(target.id);
    const repeated = randomUUID();
    expect((await undo(sessionId, repeated)).replayed).toBe(false);
    expect((await undo(sessionId, repeated)).replayed).toBe(true);
    expect(await revisionOf(target.id)).toBe(finalRevision);
  });

  it('[core:undo-session-content] what the person changed after the session stays and is listed in a second row; the rest comes back; the tag another task uses is not deleted', async () => {
    const mother = await newTask('Parent');
    const target = await newTask('Target');
    const other = await newTask('Other');
    const client = await fieldOf('Client', 'text');
    const extra = await fieldOf('Extra', 'text');
    const gone = await fieldOf('Gone', 'text');
    const existing = (await core.createChecklist(fx.ctx, target.id, { title: 'Old' }, key())).response;
    const step = (await core.addChecklistItem(fx.ctx, existing.id, { text: 'Step 1' }, key())).response.items[0];
    if (step === undefined) throw new Error('item missing');

    let planId = '';
    let itemId = '';
    const sessionId = await session(async (agent) => {
      const tagged = await core.agentSetTaskTags(agent, target.id, { expectedRevision: 1, add: ['Session'] }, key());
      const filled = await core.agentSetTaskFields(
        agent,
        target.id,
        { expectedRevision: tagged.response.revision, values: [{ fieldId: client.id, value: 'session' }, { fieldId: extra.id, value: 'session' }, { fieldId: gone.id, value: 'session' }] },
        key(),
      );
      const listed = await core.agentUpdateChecklist(
        agent,
        target.id,
        {
          expectedRevision: filled.response.revision,
          ops: [
            { op: 'create_checklist', name: 'Plan' },
            { op: 'add_item', checklistName: 'Plan', text: 'a' },
            { op: 'rename_item', itemId: step.id, text: 'Renamed' },
          ],
        },
        key(),
      );
      itemId = listed.response.results[1]?.itemId ?? '';
      planId = listed.response.results[0]?.checklistId ?? '';
      await core.agentSetTaskParent(agent, target.id, { expectedRevision: listed.response.revision, parentTaskId: mother.id }, key());
    });
    const sessionTag = (await core.listTags(fx.ctx)).items.find((tag) => tag.name === 'Session');
    if (sessionTag === undefined) throw new Error('tag missing');
    await core.updateChecklistItem(fx.ctx, planId, itemId, { text: "the person's one" }, key());
    await core.updateChecklistItem(fx.ctx, existing.id, step.id, { text: 'Person renamed' }, key());
    await core.setTaskFields(fx.ctx, target.id, { changes: [{ fieldId: client.id, value: 'person' }] }, key());
    await core.updateField(fx.ctx, extra.id, { listIds: [] }, key());
    await core.deleteField(fx.ctx, gone.id, key());
    await tagTask(other.id, [sessionTag.id]);

    const planned = await preview(sessionId);
    expect(planned.items.map((item) => [item.ref, item.effect, item.reason])).toEqual([
      [target.ref, 'restore', 'changed_by_session'],
      [target.ref, 'preserve', 'changed_after_session'],
    ]);

    const { response } = await undo(sessionId);

    expect(response.items.map((item) => [item.effect, item.reason])).toEqual([['restore', 'changed_by_session'], ['preserve', 'changed_after_session']]);
    expect(await tagsOf(target.id)).toEqual([]);
    expect(await tagsOf(other.id)).toEqual(['Session']);
    expect(await allTagNames()).toEqual(['Session']);
    expect(await parentOf(target.id)).toBeNull();
    expect(await fieldsOf(target.id)).toEqual({ [client.id]: 'person' });
    const [legacyChecklist, plan] = await checklistsOf(target.id);
    expect(legacyChecklist?.items.map((item) => item.text)).toEqual(['Person renamed']);
    expect(plan).toMatchObject({ title: 'Plan', items: [{ text: "the person's one" }] });
  });

  it('[core:undo-session-content] the person edited the task afterwards (the revision went up): the whole task stays; with nothing to bring back, it stays too; the task in the "Trash" stays, listed as preserved; the tag still in use stays', async () => {
    const changed = await newTask('Changed');
    const settled = await newTask('Already back');
    const vanished = await newTask('Deleted one');
    const sessionId = await session(async (agent) => {
      await core.agentSetTaskTags(agent, changed.id, { expectedRevision: 1, add: ['Stays'] }, key());
      await core.agentSetTaskTags(agent, settled.id, { expectedRevision: 1, add: ['Loose'] }, key());
      await core.agentSetTaskTags(agent, vanished.id, { expectedRevision: 1, add: ['Ephemeral'] }, key());
    });
    await core.updateTask(fx.ctx, { taskId: changed.id, expectedRevision: 2, changes: { title: 'Changed by the person' } }, key());
    await core.setTaskTags(fx.ctx, settled.id, { tagIds: [] }, key());
    await deleteTask(testDb.db, vanished.id);

    expect((await preview(sessionId)).items.map((item) => [item.ref, item.effect, item.reason])).toEqual([
      [changed.ref, 'preserve', 'changed_after_session'],
      [settled.ref, 'preserve', 'changed_after_session'],
      [vanished.ref, 'preserve', 'deleted_after_session'],
    ]);

    const { response } = await undo(sessionId);

    expect(response.items.map((item) => item.effect)).toEqual(['preserve', 'preserve', 'preserve']);
    expect(await tagsOf(changed.id)).toEqual(['Stays']);
    expect(await tagsOf(settled.id)).toEqual([]);
    expect(await allTagNames()).toEqual(['Ephemeral', 'Stays']);
  });

  it('[core:undo-session-content] the parent goes back to the one from before when it still accepts the task; with the parent from before archived, the new one stays, listed; the task created by the session is archived with the tag, and the tag the person deleted does not get in the way', async () => {
    const mother = await newTask('Mother 1');
    const archivedMother = await newTask('Mother 2');
    const second = await newTask('New mother');
    const child = await newTask('Child');
    const orphan = await newTask('Orphan');
    await core.setTaskParent(fx.ctx, { taskId: child.id, expectedRevision: 1, parentTaskId: mother.id }, key());
    await core.setTaskParent(fx.ctx, { taskId: orphan.id, expectedRevision: 1, parentTaskId: archivedMother.id }, key());
    let created = { id: '', ref: '' };
    const sessionId = await session(async (agent) => {
      await core.agentSetTaskParent(agent, child.id, { expectedRevision: 2, parentTaskId: second.id }, key());
      const moved = await core.agentSetTaskParent(agent, orphan.id, { expectedRevision: 2, parentTaskId: second.id }, key());
      await core.agentSetTaskTags(agent, orphan.id, { expectedRevision: moved.response.revision, add: ['From the orphan'] }, key());
      const made = (await core.createTask(agent, { listId: fx.listId, title: 'Created by the session' }, key())).response;
      created = { id: made.id, ref: made.ref };
      await core.agentSetTaskTags(agent, made.id, { expectedRevision: made.revision, add: ['In the created one'] }, key());
      await core.agentSetTaskTags(agent, second.id, { expectedRevision: 1, add: ['Ephemeral'] }, key());
      await core.agentSetTaskTags(agent, second.id, { expectedRevision: 2, remove: ['Ephemeral'] }, key());
    });
    await core.archiveTasks(fx.ctx, { tasks: [{ taskId: archivedMother.id, expectedRevision: 1 }] }, key());
    const ephemeral = (await core.listTags(fx.ctx)).items.find((tag) => tag.name === 'Ephemeral');
    if (ephemeral === undefined) throw new Error('tag missing');
    await core.deleteTag(fx.ctx, ephemeral.id, key());

    const { response } = await undo(sessionId);

    expect(await parentOf(child.id)).toBe(mother.id);
    expect(await parentOf(orphan.id)).toBe(second.id);
    expect(response.items.filter((item) => item.itemId === orphan.id).map((item) => [item.effect, item.reason])).toEqual([['restore', 'changed_by_session'], ['preserve', 'changed_after_session']]);
    expect(response.items.find((item) => item.itemId === created.id)).toMatchObject({ effect: 'archive', reason: 'created_by_session' });
    expect(await tagsOf(orphan.id)).toEqual([]);
    const onCreated = await testDb.db.select({ tagId: itemTags.tagId }).from(itemTags).where(eq(itemTags.itemId, created.id));
    expect(onCreated).toHaveLength(1);
    expect(await allTagNames()).toEqual(['In the created one']);
  });

  it('[core:undo-session-content] the created tag that the saved views cite leaves the views when it is deleted', async () => {
    const target = await newTask('Target');
    const sessionId = await session(async (agent) => {
      await core.agentSetTaskTags(agent, target.id, { expectedRevision: 1, add: ['Cited'] }, key());
    });
    const cited = (await core.listTags(fx.ctx)).items.find((tag) => tag.name === 'Cited');
    if (cited === undefined) throw new Error('tag missing');
    await core.createView(fx.ctx, fx.listId, { name: 'View', kind: 'list', options: ViewOptions.parse({ version: 1, sort: 'manual', groupBy: 'status', columns: ['priority'], priorities: [], types: [], showClosed: true, tagIds: [cited.id], cardFieldIds: [], query: '', filter: null }) }, key());

    await undo(sessionId);

    expect(await allTagNames()).toEqual([]);
    const saved = await testDb.db.select({ options: views.options }).from(views).where(eq(views.workspaceId, fx.workspaceId));
    expect(JSON.stringify(saved)).not.toContain(cited.id);
    expect((await testDb.db.select({ id: itemTags.tagId }).from(itemTags).where(and(eq(itemTags.workspaceId, fx.workspaceId), eq(itemTags.tagId, cited.id)))).length).toBe(0);
  });

  it('[core:undo-session-content] the tag the session created and the person renamed or recolored later leaves the task, but is not deleted and counts as a part changed later; the intact one is deleted', async () => {
    const target = await newTask('Target');
    const sessionId = await session(async (agent) => {
      await core.agentSetTaskTags(agent, target.id, { expectedRevision: 1, add: ['Renamable', 'Recolorable', 'Intact'] }, key());
    });
    const created = (await core.listTags(fx.ctx)).items;
    const idOf = (name: string) => created.find((tag) => tag.name === name)?.id ?? '';
    await core.updateTag(fx.ctx, idOf('Renamable'), { name: 'Renamed one by the person' }, key());
    await core.updateTag(fx.ctx, idOf('Recolorable'), { color: 'red' }, key());

    const planned = await preview(sessionId);
    expect(planned.items.map((item) => [item.ref, item.effect, item.reason])).toEqual([
      [target.ref, 'restore', 'changed_by_session'],
      [target.ref, 'preserve', 'changed_after_session'],
    ]);
    const { response } = await undo(sessionId);

    expect(response.items.map((item) => item.effect)).toEqual(['restore', 'preserve']);
    expect(await tagsOf(target.id)).toEqual([]);
    expect(await allTagNames()).toEqual(['Recolorable', 'Renamed one by the person']);
  });

  it('[core:undo-session-content] a session with no content write undoes as before: the update_task comes back and the created task is archived', async () => {
    const target = await newTask('Original');
    let createdId = '';
    const sessionId = await session(async (agent) => {
      await core.updateTask(agent, { taskId: target.id, expectedRevision: 1, changes: { title: 'Of the agent' } }, key());
      createdId = (await core.createTask(agent, { listId: fx.listId, title: 'Created' }, key())).response.id;
    });

    const { response } = await undo(sessionId);

    expect(response.items.map((item) => [item.effect, item.reason])).toEqual([['restore', 'changed_by_session'], ['archive', 'created_by_session']]);
    expect((await core.getTask(fx.ctx, target.id)).title).toBe('Original');
    expect((await taskState(testDb.db, fx.workspaceId, createdId)).archivedAt).not.toBeNull();
  });

  it('[core:undo-session-content] an agent does not undo: forbidden, with nothing written; the person undoes the period still open', async () => {
    const target = await newTask('Target');
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    await core.agentSetTaskTags(grant.ctx, target.id, { expectedRevision: 1, add: ['x'] }, key());
    expect(await domainErrorOf(core.undoAgentSession(grant.ctx, grant.sessionId, key()))).toEqual({ kind: 'forbidden' });
    expect((await testDb.db.select({ id: activity.id }).from(activity).where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.operation, 'undo_session')))).length).toBe(0);
    await undo(grant.sessionId);
    expect(await tagsOf(target.id)).toEqual([]);
  });
});
