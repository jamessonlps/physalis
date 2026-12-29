import { DocLocation } from '@physalis/contracts';
import { createCoreFixture, createField, createTaskViaCore, endSession, grantAgentSession, openTestDb, type AgentGrant, type CoreFixture, type TestDb } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore as Core } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';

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
  fx = await createCoreFixture(testDb.db, 'Workspace for the writes of all operations');
  grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
});

const key = () => randomUUID();
const newTask = (title: string) => createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title, dueDate: '2099-01-10' });

async function everything() {
  const field = (await createField(testDb.db, { workspaceId: fx.workspaceId, listIds: [fx.listId], name: 'Client', type: 'text' })).field.id;
  const mother = await newTask('Parent');
  const child = await newTask('Child');
  const other = await newTask('Other');
  const folder = (await core.createFolder(fx.ctx, { spaceId: fx.spaceId, name: 'Construction' }, key())).response.id;
  const doc = (await core.createDoc(fx.ctx, { title: 'Minutes', location: DocLocation.parse({ kind: 'list', id: fx.listId }), contentMd: 'Text.' }, key())).response;
  const agent = grant.ctx;

  const tagged = await core.agentSetTaskTags(agent, mother.id, { expectedRevision: 1, add: ['urgent'] }, key());
  const fielded = await core.agentSetTaskFields(agent, mother.id, { expectedRevision: tagged.response.revision, values: [{ fieldId: field, value: 'Acme' }] }, key());
  const checklisted = await core.agentUpdateChecklist(
    agent,
    mother.id,
    { expectedRevision: fielded.response.revision, ops: [{ op: 'create_checklist', name: 'Plan' }, { op: 'add_item', checklistName: 'Plan', text: 'Step' }] },
    key(),
  );
  await core.agentSetTaskParent(agent, child.id, { expectedRevision: 1, parentTaskId: mother.id }, key());
  const linked = await core.agentLinkTasks(agent, mother.id, { otherTaskId: other.id, kind: 'blocks' }, key());
  await core.agentUnlinkTasks(agent, mother.id, { linkId: linked.response.link.id }, key());
  await core.agentSetTaskRecurrence(agent, other.id, { recurrence: { rule: { kind: 'daily' }, from: 'due' } }, key());
  const reminder = await core.agentAddReminder(agent, other.id, { trigger: { kind: 'at', at: '2099-01-02T00:00:00Z' } }, key());
  await core.agentRemoveReminder(agent, other.id, { reminderId: reminder.response.reminder.id }, key());
  await core.agentRenameSpace(agent, fx.spaceId, { name: 'Brand new space' }, key());
  await core.agentRenameFolder(agent, folder, { name: 'Construction new' }, key());
  await core.agentRenameList(agent, fx.listId, { name: 'New list' }, key());
  await core.agentRenameDoc(agent, doc.id, { title: 'New minutes' }, key());
  return { mother, child, other, folder, doc, checklistsRevision: checklisted.response.revision };
}

describe('[core:session-writes-all-operations] the writes of a session', () => {
  it('[core:session-writes-all-operations] lists the content, link, recurrence, reminder and rename writes, newest to oldest, each with the target and the renames with the title change', async () => {
    const w = await everything();

    const { items, nextCursor } = await core.listSessionWrites(fx.ctx, grant.sessionId, { limit: 100 });

    expect(nextCursor).toBeNull();
    const summary = items.map((item) => [item.operation, item.target.kind, item.target.name]);
    expect(summary).toEqual([
      ['rename_doc', 'doc', 'New minutes'],
      ['rename_list', 'list', 'New list'],
      ['rename_folder', 'folder', 'Construction new'],
      ['rename_space', 'space', 'Brand new space'],
      ['remove_reminder', 'task', 'Other'],
      ['add_reminder', 'task', 'Other'],
      ['set_recurrence', 'task', 'Other'],
      ['remove_link', 'task', 'Other'],
      ['remove_link', 'task', 'Parent'],
      ['add_link', 'task', 'Other'],
      ['add_link', 'task', 'Parent'],
      ['set_task_parent', 'task', 'Child'],
      ['add_checklist_item', 'task', 'Parent'],
      ['create_checklist', 'task', 'Parent'],
      ['set_field_value', 'task', 'Parent'],
      ['add_tag', 'task', 'Parent'],
      ['create_tag', 'tag', 'urgent'],
    ]);
    const byOperation = (operation: string) => items.find((item) => item.operation === operation);
    expect(byOperation('rename_doc')).toMatchObject({ target: { kind: 'doc', id: w.doc.id, ref: w.doc.ref }, changes: [{ field: 'title', from: 'Minutes', to: 'New minutes' }] });
    expect(byOperation('rename_space')).toMatchObject({ target: { kind: 'space', id: fx.spaceId, spaceId: null } });
    expect(byOperation('rename_space')?.changes).toHaveLength(1);
    expect(byOperation('rename_space')?.changes[0]).toMatchObject({ field: 'title', to: 'Brand new space' });
    expect(byOperation('rename_folder')).toMatchObject({ target: { kind: 'folder', id: w.folder, spaceId: fx.spaceId }, changes: [{ field: 'title', from: 'Construction', to: 'Construction new' }] });
    expect(byOperation('rename_list')).toMatchObject({ target: { kind: 'list', id: fx.listId, spaceId: fx.spaceId }, changes: [{ field: 'title', to: 'New list' }] });
    expect(byOperation('add_tag')).toMatchObject({ target: { kind: 'task', id: w.mother.id, ref: w.mother.ref, listId: fx.listId }, changes: [] });
    expect(byOperation('create_tag')).toMatchObject({ target: { kind: 'tag', ref: null, name: 'urgent', spaceId: null, folderId: null, listId: null }, changes: [] });
    expect(items.filter((item) => item.operation !== 'rename_doc' && !item.operation.startsWith('rename_')).every((item) => item.changes.length === 0)).toBe(true);
  });

  it('[core:session-writes-all-operations] the totals count every operation of the session, in name order, across pages and with any limit; the quota operations are not names here', async () => {
    await everything();

    const whole = await core.listSessionWrites(fx.ctx, grant.sessionId, { limit: 100 });
    const firstPage = await core.listSessionWrites(fx.ctx, grant.sessionId, { limit: 3 });

    const expected = [
      ['add_checklist_item', 1],
      ['add_link', 2],
      ['add_reminder', 1],
      ['add_tag', 1],
      ['create_checklist', 1],
      ['create_tag', 1],
      ['remove_link', 2],
      ['remove_reminder', 1],
      ['rename_doc', 1],
      ['rename_folder', 1],
      ['rename_list', 1],
      ['rename_space', 1],
      ['set_field_value', 1],
      ['set_recurrence', 1],
      ['set_task_parent', 1],
    ];
    expect(whole.totals.map((total) => [total.operation, total.count])).toEqual(expected);
    expect(firstPage.totals).toEqual(whole.totals);
    expect(firstPage.items).toHaveLength(3);
    expect(firstPage.nextCursor).not.toBeNull();
    const second = await core.listSessionWrites(fx.ctx, grant.sessionId, { limit: 3, cursor: firstPage.nextCursor });
    expect(second.items.map((item) => item.id)).not.toContain(firstPage.items[0]?.id);
    expect(second.totals).toEqual(whole.totals);
  });

  it('[core:session-writes-all-operations] the person\'s own renames, links and reminders (no session) and the undo\'s compensations are not writes of the session', async () => {
    const w = await everything();
    await core.renameSpace(fx.ctx, fx.spaceId, { name: 'By the person' }, key());
    await core.createTaskLink(fx.ctx, w.mother.id, { relation: 'related', otherTaskId: w.other.id }, key());
    await endSession(core, fx.ctx, grant.sessionId);
    await core.undoAgentSession(fx.ctx, grant.sessionId, key());

    const { totals, items } = await core.listSessionWrites(fx.ctx, grant.sessionId, { limit: 100 });

    expect(items).toHaveLength(17);
    expect(totals.reduce((sum, total) => sum + total.count, 0)).toBe(17);
  });

  it('[core:session-writes-all-operations] a session without writes has no totals; a session that only renamed shows the renames', async () => {
    const empty = await core.listSessionWrites(fx.ctx, grant.sessionId, {});
    expect(empty).toEqual({ items: [], nextCursor: null, totals: [] });

    await core.agentRenameList(grant.ctx, fx.listId, { name: 'I only renamed' }, key());

    const { items, totals } = await core.listSessionWrites(fx.ctx, grant.sessionId, {});
    expect(items.map((item) => item.operation)).toEqual(['rename_list']);
    expect(totals).toEqual([{ operation: 'rename_list', count: 1 }]);
  });
});
