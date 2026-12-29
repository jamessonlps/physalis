import { actors, folders, lists, statuses, userIdentities, users, workspaceMembers } from '@physalis/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createAttachment,
  createChecklist,
  createFavorite,
  createField,
  createImportJob,
  createImportNote,
  createLink,
  createMutationPlan,
  createTag,
  createUserIdentity,
  createView,
  insertCommentRow,
  insertDocRow,
  insertFileRow,
  insertNotificationRow,
  insertReminderRow,
  setFieldValue,
  tagItem,
} from './content-factories.ts';
import { createContentScope } from './content-scope.ts';
import {
  createAgentActor,
  createFolder,
  createList,
  createSpace,
  createUser,
  createUserActor,
  createWorkspace,
} from './factories.ts';
import { insertItemRow, insertTaskRow } from './rows.ts';
import { openTestDb, type TestDb } from './test-db.ts';

let testDb: TestDb;

beforeAll(async () => {
  testDb = await openTestDb();
});

afterAll(async () => {
  await testDb.dispose();
});

describe('hierarchy factories', () => {
  it('createWorkspace and createUser use unique defaults and accept overrides', async () => {
    const first = await createWorkspace(testDb.db);
    const second = await createWorkspace(testDb.db, { name: 'With name' });
    expect(first.name).toBe('Workspace of test');
    expect(second.name).toBe('With name');
    expect(first.id).not.toBe(second.id);

    const one = await createUser(testDb.db);
    const two = await createUser(testDb.db, { email: 'fixed@example.test', timezone: 'Asia/Tokyo' });
    expect(one.email).not.toBe(two.email);
    expect(two).toMatchObject({ email: 'fixed@example.test', timezone: 'Asia/Tokyo' });
  });

  it('createUserActor creates the user, the owner membership and the user actor', async () => {
    const workspace = await createWorkspace(testDb.db);
    const { user, actor } = await createUserActor(testDb.db, { workspaceId: workspace.id, name: 'Maria' });

    expect(actor).toMatchObject({ workspaceId: workspace.id, kind: 'user', userId: user.id, name: 'Maria' });
    const members = await testDb.db.select().from(workspaceMembers).where(eq(workspaceMembers.userId, user.id));
    expect(members).toMatchObject([{ workspaceId: workspace.id, role: 'owner' }]);
    expect(await testDb.db.select({ id: users.id }).from(users).where(eq(users.id, user.id))).toHaveLength(1);
  });

  it('createAgentActor creates an agent actor with no user', async () => {
    const workspace = await createWorkspace(testDb.db);
    const agent = await createAgentActor(testDb.db, { workspaceId: workspace.id });
    expect(agent).toMatchObject({ kind: 'agent', userId: null, name: 'Test agent' });
    expect(await testDb.db.select({ id: actors.id }).from(actors).where(eq(actors.id, agent.id))).toHaveLength(1);
  });

  it('createSpace, createFolder and createList build the hierarchy with the three default statuses', async () => {
    const workspace = await createWorkspace(testDb.db);
    const space = await createSpace(testDb.db, { workspaceId: workspace.id, name: 'Home', position: 'a3' });
    const folder = await createFolder(testDb.db, { workspaceId: workspace.id, spaceId: space.id, name: 'Renovations' });
    const { list, notStarted, active, closed } = await createList(testDb.db, {
      workspaceId: workspace.id,
      spaceId: space.id,
      folderId: folder.id,
      name: 'Kitchen',
    });

    expect(space).toMatchObject({ name: 'Home', position: 'a3' });
    expect(list).toMatchObject({ name: 'Kitchen', folderId: folder.id, spaceId: space.id });
    expect([notStarted, active, closed].map((status) => [status.group, status.isDefault, status.listId])).toEqual([
      ['not_started', true, list.id],
      ['active', true, list.id],
      ['closed', true, list.id],
    ]);
    expect(await testDb.db.select({ id: folders.id }).from(folders).where(eq(folders.id, folder.id))).toHaveLength(1);
    expect(await testDb.db.select({ id: lists.id }).from(lists).where(eq(lists.id, list.id))).toHaveLength(1);
    expect(await testDb.db.select({ id: statuses.id }).from(statuses).where(eq(statuses.listId, list.id))).toHaveLength(3);
  });
});

describe('raw item and task rows', () => {
  it('insertItemRow generates a different ref for each item and accepts overriding the type', async () => {
    const workspace = await createWorkspace(testDb.db);
    const agent = await createAgentActor(testDb.db, { workspaceId: workspace.id });
    const first = await insertItemRow(testDb.db, { workspaceId: workspace.id, authorActorId: agent.id });
    const second = await insertItemRow(testDb.db, { workspaceId: workspace.id, authorActorId: agent.id, type: 'doc' });
    expect(first.ref).not.toBe(second.ref);
    expect([first.type, second.type]).toEqual(['task', 'doc']);
  });

  it('insertTaskRow writes the task-type item and the task, linked', async () => {
    const workspace = await createWorkspace(testDb.db);
    const agent = await createAgentActor(testDb.db, { workspaceId: workspace.id });
    const space = await createSpace(testDb.db, { workspaceId: workspace.id });
    const { list, notStarted } = await createList(testDb.db, { workspaceId: workspace.id, spaceId: space.id });

    const { item, task } = await insertTaskRow(testDb.db, {
      workspaceId: workspace.id,
      authorActorId: agent.id,
      listId: list.id,
      statusId: notStarted.id,
      title: 'Buy paint',
      ref: 'WORK-7',
    });

    expect(item).toMatchObject({ type: 'task', title: 'Buy paint', ref: 'WORK-7' });
    expect(task).toMatchObject({ itemId: item.id, listId: list.id, statusId: notStarted.id, position: 'a0' });
  });
});

describe('[testing:v01-factories] factories for the content, docs, files, import and access', () => {
  it('[testing:v01-factories] each factory writes a valid row, with the required parents and the schema defaults', async () => {
    const { db } = testDb;
    const s = await createContentScope(db);
    const base = { workspaceId: s.workspaceId };

    const tag = await createTag(db, base);
    const second = await createTag(db, { ...base, color: 'red' });
    expect(tag).toMatchObject({ workspaceId: s.workspaceId, color: 'gray' });
    expect(tag.name).not.toBe(second.name);
    expect(await tagItem(db, { ...base, itemId: s.otherTaskId, tagId: tag.id })).toMatchObject({ position: 0, tagId: tag.id });

    const dropdown = await createField(db, { ...base, type: 'dropdown', options: [{ label: 'High', color: 'red' }, {}], listIds: [s.listId] });
    expect(dropdown.field.type).toBe('dropdown');
    expect(dropdown.options.map((option) => [option.label, option.color, option.position])).toEqual([
      ['High', 'red', 'a0'],
      ['Option 2', 'gray', 'a1'],
    ]);
    expect(dropdown.lists).toMatchObject([{ fieldId: dropdown.field.id, listId: s.listId }]);
    const text = await createField(db, base);
    const number = await createField(db, { ...base, type: 'number' });
    const date = await createField(db, { ...base, type: 'date' });
    const target = { ...base, itemId: s.otherTaskId };
    expect(await setFieldValue(db, { ...target, fieldId: text.field.id, fieldType: 'text' })).toMatchObject({ valueText: 'Value of test' });
    expect(await setFieldValue(db, { ...target, fieldId: number.field.id, fieldType: 'number' })).toMatchObject({ valueNumber: '42' });
    expect(await setFieldValue(db, { ...target, fieldId: date.field.id, fieldType: 'date' })).toMatchObject({ valueDate: '2026-11-12' });
    const option = dropdown.options[0];
    if (option === undefined) throw new Error('Expected an option.');
    expect(await setFieldValue(db, { ...target, fieldId: dropdown.field.id, fieldType: 'dropdown', optionId: option.id })).toMatchObject({
      optionId: option.id,
    });
    await expect(setFieldValue(db, { ...target, itemId: s.taskId, fieldId: dropdown.field.id, fieldType: 'dropdown' })).rejects.toThrow(/optionId/);

    const checklist = await createChecklist(db, { ...base, itemId: s.taskId, items: [{ text: 'First' }, { done: true }] });
    expect(checklist.checklist.itemType).toBe('task');
    expect(checklist.items.map((item) => [item.text, item.done, item.position])).toEqual([
      ['First', false, 'a0'],
      ['Step 2', true, 'a1'],
    ]);

    expect(await insertCommentRow(db, { ...base, itemId: s.taskId, authorActorId: s.actorId })).toMatchObject({
      bodyMd: 'Comment of test',
      deletedAt: null,
    });
    const reminder = await insertReminderRow(db, { ...base, itemId: s.taskId, authorActorId: s.actorId });
    expect(reminder).toMatchObject({ triggerKind: 'before_due', daysBefore: 1, state: 'scheduled', itemType: 'task' });
    expect(
      await insertNotificationRow(db, { ...base, recipientActorId: s.actorId, itemId: s.taskId, reminderId: reminder.id }),
    ).toMatchObject({ recovered: false, readAt: null, reminderId: reminder.id });

    expect(await createFavorite(db, { ...base, actorId: s.actorId, listId: s.listId })).toMatchObject({ listId: s.listId, itemId: null });
    expect(await createView(db, { ...base, listId: s.listId })).toMatchObject({ kind: 'list', builtIn: false, options: {}, revision: 1 });
    const pair = { ...base, fromItemId: s.taskId, toItemId: s.otherTaskId };
    expect(await createLink(db, { ...pair, authorActorId: s.actorId })).toMatchObject({ kind: 'related', category: 'manual' });
    expect(await createLink(db, { ...pair, category: 'extracted' })).toMatchObject({ sourceRevision: 1 });
    expect(await createLink(db, { ...pair, category: 'inferred' })).toMatchObject({ confidence: 0.8, model: 'test-model' });

    const agent = await createAgentActor(db, { ...base, name: 'Agent of the plans' });
    const opened = await createMutationPlan(db, { ...base, agentActorId: agent.id, personActorId: s.actorId });
    expect(opened.plan).toMatchObject({ state: 'pending', sessionId: opened.sessionId, decidedAt: null });
    expect(opened.plan.expiresAt.getTime() - opened.plan.createdAt.getTime()).toBe(10 * 60_000);
    expect(await createMutationPlan(db, { ...base, agentActorId: agent.id, sessionId: opened.sessionId })).toMatchObject({
      sessionId: opened.sessionId,
    });
    await expect(createMutationPlan(db, { ...base, agentActorId: agent.id })).rejects.toThrow(/personActorId/);

    const doc = await insertDocRow(db, { ...base, authorActorId: s.actorId, listId: s.listId });
    expect(doc.item.type).toBe('doc');
    expect(doc.doc).toMatchObject({ itemId: doc.item.id, listId: s.listId, projectionMd: '', position: 'a0' });
    expect((await insertDocRow(db, { ...base, authorActorId: s.actorId, listId: s.listId, position: 'b07' })).doc.position).toBe('b07');
    const file = await insertFileRow(db, { ...base, authorActorId: s.actorId });
    expect(file.item.type).toBe('file');
    expect(file.file).toMatchObject({ itemId: file.item.id, state: 'pending', mimeType: 'application/pdf' });
    expect((await insertFileRow(db, { ...base, authorActorId: s.actorId })).file.storageKey).not.toBe(file.file.storageKey);
    expect(
      await createAttachment(db, { ...base, ownerItemId: s.taskId, fileItemId: file.item.id, authorActorId: s.actorId }),
    ).toMatchObject({ ownerItemType: 'task', deletedAt: null });

    const job = await createImportJob(db, { ...base, sessionId: s.sessionId, agentActorId: s.agentId });
    expect(job).toMatchObject({ vault: 'vault-of-test', total: 1, finishedAt: null });
    const note = await createImportNote(db, { ...base, importJobId: job.id });
    expect(note).toMatchObject({ status: 'failed', errorCode: 'parse_error', kind: 'doc', tags: [] });
    expect((await createImportNote(db, { ...base, importJobId: job.id })).vaultPath).not.toBe(note.vaultPath);

    const identity = await createUserIdentity(db);
    expect(identity).toMatchObject({ provider: 'google', email: null });
    expect(await db.select({ id: users.id }).from(users).where(eq(users.id, identity.userId))).toHaveLength(1);
    const owner = await createUser(db);
    expect((await createUserIdentity(db, { userId: owner.id, subject: 'fixed', email: 'fixed@example.test' }))).toMatchObject({
      userId: owner.id,
      subject: 'fixed',
    });
    expect(await db.select().from(userIdentities).where(eq(userIdentities.userId, owner.id))).toHaveLength(1);
  });
});
