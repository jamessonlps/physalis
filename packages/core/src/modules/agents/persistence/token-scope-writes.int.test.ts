import type { AgentRootInput, ExecutionContextInput } from '@physalis/contracts';
import { activity, agentSessions, idempotencyKeys, items, lists, tasks } from '@physalis/db';
import {
  createAgentActor,
  createCoreFixture,
  createFolder,
  createList,
  createSpace,
  createTaskViaCore,
  domainErrorOf,
  grantAgentSession,
  holdLock,
  issueConnection,
  openTestDb,
  sessionUsage,
  taskState,
  waitFor,
  waitingSessions,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, asc, eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { ApiCore as Core } from '../../../api-core.ts';
import { openCore, type OpenedCore } from '../../../create-core.ts';

let testDb: TestDb;
let opened: OpenedCore;
let core: Core;
let fx: CoreFixture;

const w = {
  insideTask: '',
  insideOther: '',
  insideDoc: '',
  otherSpace: '',
  otherFolder: '',
  otherList: '',
  otherListStatus: '',
  outsideTask: '',
  outsideDoc: '',
  localSpace: '',
  localFolder: '',
  localList: '',
  localTask: '',
  localDoc: '',
};

const key = () => randomUUID();
const NOW = new Date();
const AT = { kind: 'at', at: '2099-01-01T00:00:00Z' } as const;

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  opened = openCore(testDb.connectionString, { max: 20 });
  core = opened.core;
  fx = await createCoreFixture(testDb.db, 'Workspace for the token scope in writes');
  const ws = fx.workspaceId;
  const task = async (listId: string, title: string) => (await createTaskViaCore(testDb.db, { workspaceId: ws, actorId: fx.actorId, listId, title })).id;
  const doc = async (location: { kind: 'space' | 'folder' | 'list'; id: string }, title: string) =>
    (await core.createDoc(fx.ctx, { title, location, contentMd: `Text of ${title}.` }, key())).response.id;

  w.insideTask = await task(fx.listId, 'Inside');
  w.insideOther = await task(fx.listId, 'Other from inside');
  w.insideDoc = await doc({ kind: 'list', id: fx.listId }, 'Inside doc');
  w.otherSpace = (await createSpace(testDb.db, { workspaceId: ws, name: 'Another space', position: 'a1' })).id;
  w.otherFolder = (await createFolder(testDb.db, { workspaceId: ws, spaceId: w.otherSpace, name: 'Folder from outside' })).id;
  const other = await createList(testDb.db, { workspaceId: ws, spaceId: w.otherSpace, folderId: w.otherFolder, name: 'Outside list' });
  w.otherList = other.list.id;
  w.otherListStatus = other.notStarted.id;
  w.outsideTask = await task(w.otherList, 'Outside');
  w.outsideDoc = await doc({ kind: 'list', id: w.otherList }, 'Outside doc');
  w.localSpace = (await createSpace(testDb.db, { workspaceId: ws, name: 'Local only space', position: 'a2' })).id;
  w.localFolder = (await createFolder(testDb.db, { workspaceId: ws, spaceId: w.localSpace, name: 'Folder Local only' })).id;
  w.localList = (await createList(testDb.db, { workspaceId: ws, spaceId: w.localSpace, folderId: w.localFolder, name: 'Local only list' })).list.id;
  w.localTask = await task(w.localList, 'Local only');
  w.localDoc = await doc({ kind: 'list', id: w.localList }, 'Doc Local only');
  await core.setSpaceAiPolicy(fx.ctx, w.localSpace, { aiPolicy: 'local_only' }, key());
  const opener = await agentWithSession({ kind: 'workspace' });
  await core.appendToDoc(opener.ctx, w.insideDoc, { contentMd: 'Opens the queue.' }, key(), NOW);
});

afterAll(async () => {
  await opened.close();
  await testDb.dispose();
});

async function agentWithSession(root: AgentRootInput) {
  const agent = await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: `Agent ${randomUUID().slice(0, 6)}` });
  return grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: agent.id, now: NOW, root });
}

async function readOnlyConnection(root: AgentRootInput): Promise<ExecutionContextInput> {
  const { connection } = await issueConnection(core, fx.ctx, { name: `Read-only ${randomUUID().slice(0, 6)}`, scopes: [], places: [root] }, NOW);
  return { workspaceId: fx.workspaceId, actorId: connection.agent.id, tokenId: connection.id };
}

const revisionOf = async (taskId: string) => (await taskState(testDb.db, fx.workspaceId, taskId)).revision;

interface Targets {
  readonly task: string;
  readonly other: string;
  readonly doc: string;
  readonly space: string;
  readonly folder: string;
  readonly list: string;
}

function writes(ctx: ExecutionContextInput, t: Targets): Record<string, () => Promise<unknown>> {
  return {
    update_task: () => core.updateTask(ctx, { taskId: t.task, expectedRevision: 1, changes: { priority: 'high' } }, key(), NOW),
    add_comment: () => core.addAgentComment(ctx, t.task, { bodyMd: 'Comment' }, key(), NOW),
    append_to_doc: () => core.appendToDoc(ctx, t.doc, { contentMd: 'More text' }, key(), NOW),
    edit_doc: () => core.editDoc(ctx, t.doc, { contentMd: 'Replaced' }, key(), NOW),
    set_task_tags: () => core.agentSetTaskTags(ctx, t.task, { expectedRevision: 1, add: ['Scope'] }, key(), NOW),
    set_task_fields: () => core.agentSetTaskFields(ctx, t.task, { expectedRevision: 1, values: [{ fieldId: randomUUID(), value: 'x' }] }, key(), NOW),
    update_checklist: () => core.agentUpdateChecklist(ctx, t.task, { expectedRevision: 1, ops: [{ op: 'create_checklist', name: 'Scope' }] }, key(), NOW),
    set_task_parent: () => core.agentSetTaskParent(ctx, t.task, { expectedRevision: 1, parentTaskId: null }, key(), NOW),
    link_tasks: () => core.agentLinkTasks(ctx, t.task, { otherTaskId: t.other, kind: 'related' }, key(), NOW),
    unlink_tasks: () => core.agentUnlinkTasks(ctx, t.task, { linkId: randomUUID() }, key(), NOW),
    set_task_recurrence: () => core.agentSetTaskRecurrence(ctx, t.task, { recurrence: null }, key(), NOW),
    add_reminder: () => core.agentAddReminder(ctx, t.task, { trigger: AT }, key(), NOW),
    remove_reminder: () => core.agentRemoveReminder(ctx, t.task, { reminderId: randomUUID() }, key(), NOW),
    propose_plan: () => core.proposePlan(ctx, { kind: 'archive', title: 'Scope Plan', taskIds: [t.task] }, key(), NOW),
    rename_space: () => core.agentRenameSpace(ctx, t.space, { name: 'Renamed' }, key(), NOW),
    rename_folder: () => core.agentRenameFolder(ctx, t.folder, { name: 'Renamed one' }, key(), NOW),
    rename_list: () => core.agentRenameList(ctx, t.list, { name: 'Renamed one' }, key(), NOW),
    rename_doc: () => core.agentRenameDoc(ctx, t.doc, { title: 'Renamed' }, key(), NOW),
  };
}

function readingWrites(ctx: ExecutionContextInput, task: string, other: string): Record<string, () => Promise<unknown>> {
  return {
    'set_task_parent (parent)': () => core.agentSetTaskParent(ctx, task, { expectedRevision: 1, parentTaskId: other }, key(), NOW),
    'link_tasks (other)': () => core.agentLinkTasks(ctx, task, { otherTaskId: other, kind: 'blocks' }, key(), NOW),
  };
}

const RESOURCE: Readonly<Record<string, string>> = { append_to_doc: 'doc', edit_doc: 'doc', rename_space: 'space', rename_folder: 'folder', rename_list: 'list', rename_doc: 'doc' };
const resourceOf = (name: string) => RESOURCE[name] ?? 'task';

const outside = (): Targets => ({ task: w.outsideTask, other: w.insideTask, doc: w.outsideDoc, space: w.otherSpace, folder: w.otherFolder, list: w.otherList });
const missing = (): Targets => ({ task: randomUUID(), other: w.insideTask, doc: randomUUID(), space: randomUUID(), folder: randomUUID(), list: randomUUID() });

const TableRow = z.object({ name: z.string() });
const HashRow = z.object({ hash: z.string() });

async function fingerprint(): Promise<Record<string, string>> {
  const tables = z
    .array(TableRow)
    .parse(
      (await testDb.pool.query("select format('%I.%I', table_schema, table_name) as name from information_schema.tables where table_type = 'BASE TABLE' and table_schema = 'public' order by 1"))
        .rows,
    );
  const [jobs] = z
    .array(HashRow)
    .parse((await testDb.pool.query("select md5(coalesce(string_agg(id::text, '|' order by id), '')) as hash from pgboss.job where data->>'workspaceId' = $1", [fx.workspaceId])).rows);
  const result: Record<string, string> = { 'pgboss.job': jobs?.hash ?? '' };
  for (const table of tables) {
    const [row] = z.array(HashRow).parse((await testDb.pool.query(`select md5(coalesce(string_agg(to_jsonb(t)::text, '|' order by to_jsonb(t)::text), '')) as hash from ${table.name} t`)).rows);
    result[table.name] = row?.hash ?? '';
  }
  return result;
}

async function keysOf(actorId: string) {
  return testDb.db
    .select({ key: idempotencyKeys.key, operation: idempotencyKeys.operation, response: idempotencyKeys.response })
    .from(idempotencyKeys)
    .where(and(eq(idempotencyKeys.workspaceId, fx.workspaceId), eq(idempotencyKeys.actorId, actorId)))
    .orderBy(asc(idempotencyKeys.key));
}

async function activitiesOf(actorId: string) {
  return testDb.db
    .select({ id: activity.id })
    .from(activity)
    .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.actorId, actorId)));
}

describe('[core:token-scope-writes] a target outside the places is a target that does not exist', () => {
  it('[core:token-scope-writes] with a connection whose place is a list, each write gives for the target outside the same error as for one that does not exist, writing nothing', async () => {
    const grant = await agentWithSession({ kind: 'list', id: fx.listId });
    const before = await fingerprint();
    const usage = await sessionUsage(testDb.db, grant.sessionId);
    const out = writes(grant.ctx, outside());
    const none = writes(grant.ctx, missing());
    const reading = { out: readingWrites(grant.ctx, w.insideTask, w.outsideTask), none: readingWrites(grant.ctx, w.insideTask, randomUUID()) };

    for (const [name, write] of Object.entries(out)) {
      const refused = await domainErrorOf(write());
      expect(refused, name).toEqual({ kind: 'not_found', resource: resourceOf(name) });
      expect(refused, name).toEqual(await domainErrorOf(none[name]?.() ?? Promise.resolve()));
    }
    for (const [name, write] of Object.entries(reading.out)) {
      const refused = await domainErrorOf(write());
      expect(refused, name).toEqual({ kind: 'not_found', resource: 'task' });
      expect(refused, name).toEqual(await domainErrorOf(reading.none[name]?.() ?? Promise.resolve()));
    }

    expect(await fingerprint()).toEqual(before);
    expect(await sessionUsage(testDb.db, grant.sessionId)).toEqual(usage);
    expect((await core.updateTask(grant.ctx, { taskId: w.insideTask, expectedRevision: await revisionOf(w.insideTask), changes: { priority: 'normal' } }, key(), NOW)).replayed).toBe(false);
  });

  it('[core:token-scope-writes] a connection without the scope gets the not_found for the target outside the places before the forbidden of the scope, the same as for one that does not exist', async () => {
    const ctx = await readOnlyConnection({ kind: 'list', id: fx.listId });
    const fresh = (await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'New from inside' })).id;
    const before = await fingerprint();
    const out = writes(ctx, outside());
    const none = writes(ctx, missing());
    for (const [name, write] of Object.entries(out)) {
      const refused = await domainErrorOf(write());
      expect(refused, name).toEqual({ kind: 'not_found', resource: resourceOf(name) });
      expect(refused, name).toEqual(await domainErrorOf(none[name]?.() ?? Promise.resolve()));
    }
    for (const [name, write] of Object.entries(readingWrites(ctx, w.insideTask, w.outsideTask))) expect(await domainErrorOf(write()), name).toEqual({ kind: 'not_found', resource: 'task' });
    const inside = writes(ctx, { task: fresh, other: w.insideOther, doc: w.insideDoc, space: fx.spaceId, folder: w.otherFolder, list: fx.listId });
    const scopeOf: Readonly<Record<string, string>> = {
      update_task: 'tasks:write',
      add_comment: 'tasks:write',
      append_to_doc: 'docs:write',
      edit_doc: 'docs:write',
      set_task_tags: 'tasks:write',
      link_tasks: 'tasks:write',
      add_reminder: 'tasks:write',
      propose_plan: 'tasks:write',
      rename_list: 'structure:write',
      rename_doc: 'docs:write',
    };
    for (const [name, scope] of Object.entries(scopeOf)) {
      expect(await domainErrorOf(inside[name]?.() ?? Promise.resolve()), name).toEqual({ kind: 'forbidden', scope });
    }
    expect(await fingerprint()).toEqual(before);
  });

  it('[core:token-scope-writes] a target id in upper case (the TaskId schema keeps it) is the same task: the scope step admits it inside the root and refuses it outside', async () => {
    const grant = await agentWithSession({ kind: 'list', id: fx.listId });
    const fresh = async (title: string) => (await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title })).id;
    const task = await fresh('Id in uppercase');
    const other = await fresh('Other in uppercase');
    const upper = task.toUpperCase();
    expect(upper).not.toBe(task);

    const updated = await core.updateTask(grant.ctx, { taskId: upper, expectedRevision: 1, changes: { priority: 'high' } }, key(), NOW);
    expect(updated.response.id).toBe(task);
    expect(updated.response.revision).toBe(2);
    expect((await taskState(testDb.db, fx.workspaceId, task)).priority).toBe('high');
    expect((await core.addAgentComment(grant.ctx, upper, { bodyMd: 'Comment with id in uppercase' }, key(), NOW)).replayed).toBe(false);
    expect((await core.agentAddReminder(grant.ctx, upper, { trigger: AT }, key(), NOW)).replayed).toBe(false);
    expect((await core.agentLinkTasks(grant.ctx, upper, { otherTaskId: other, kind: 'related' }, key(), NOW)).replayed).toBe(false);

    const before = await fingerprint();
    const out = writes(grant.ctx, { ...outside(), task: w.outsideTask.toUpperCase() });
    for (const name of ['update_task', 'add_comment', 'add_reminder', 'propose_plan']) {
      expect(await domainErrorOf(out[name]?.() ?? Promise.resolve()), name).toEqual({ kind: 'not_found', resource: 'task' });
    }
    expect(await fingerprint()).toEqual(before);
  });

  it('[core:token-scope-writes] the person has no token: the scope step does not run and update_task on the same task goes through as before', async () => {
    const revision = await revisionOf(w.outsideTask);
    const { response, replayed } = await core.updateTask(fx.ctx, { taskId: w.outsideTask, expectedRevision: revision, changes: { priority: 'urgent' } }, key(), NOW);
    expect(replayed).toBe(false);
    expect(response.revision).toBe(revision + 1);
  });

  it('[core:token-scope-writes] a token in the context that is not this agent\'s in this workspace is forbidden, before the target is looked at', async () => {
    const grant = await agentWithSession({ kind: 'workspace' });
    const stranger = await agentWithSession({ kind: 'workspace' });
    const borrowed = { ...grant.ctx, tokenId: stranger.tokenId };
    const before = await fingerprint();
    expect(await domainErrorOf(core.updateTask(borrowed, { taskId: randomUUID(), expectedRevision: 1, changes: { priority: 'high' } }, key(), NOW))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.updateTask({ ...fx.ctx, tokenId: grant.tokenId }, { taskId: w.insideTask, expectedRevision: 1, changes: { priority: 'high' } }, key(), NOW))).toEqual({
      kind: 'forbidden',
    });
    expect(await fingerprint()).toEqual(before);
  });
});

describe('[core:token-scope-local-only-writes] a target in a "Local only" space, with a token over the whole workspace', () => {
  it('[core:token-scope-local-only-writes] forbidden on the written target, the not_found of one that does not exist on the target only read, without writing', async () => {
    const grant = await agentWithSession({ kind: 'workspace' });
    const before = await fingerprint();
    const usage = await sessionUsage(testDb.db, grant.sessionId);
    const local = writes(grant.ctx, { task: w.localTask, other: w.insideTask, doc: w.localDoc, space: w.localSpace, folder: w.localFolder, list: w.localList });
    const forbiddenOn = [
      'update_task',
      'set_task_tags',
      'set_task_fields',
      'update_checklist',
      'set_task_parent',
      'link_tasks',
      'unlink_tasks',
      'set_task_recurrence',
      'add_reminder',
      'remove_reminder',
      'propose_plan',
      'rename_space',
      'rename_folder',
      'rename_list',
      'rename_doc',
    ];
    for (const name of forbiddenOn) expect(await domainErrorOf(local[name]?.() ?? Promise.resolve()), name).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(local['add_comment']?.() ?? Promise.resolve())).toEqual({ kind: 'not_found', resource: 'task' });
    expect(await domainErrorOf(local['append_to_doc']?.() ?? Promise.resolve())).toEqual({ kind: 'not_found', resource: 'doc' });
    expect(await domainErrorOf(local['edit_doc']?.() ?? Promise.resolve())).toEqual({ kind: 'not_found', resource: 'doc' });
    for (const [name, write] of Object.entries(readingWrites(grant.ctx, w.insideTask, w.localTask))) expect(await domainErrorOf(write()), name).toEqual({ kind: 'not_found', resource: 'task' });
    expect(Object.keys(local).sort()).toEqual([...forbiddenOn, 'add_comment', 'append_to_doc', 'edit_doc'].sort());
    expect(await fingerprint()).toEqual(before);
    expect(await sessionUsage(testDb.db, grant.sessionId)).toEqual(usage);
  });
});

describe('[core:token-scope-before-claim] the scope is checked before the idempotency key', () => {
  it('[core:token-scope-before-claim] a write that went through, repeated with the same key after the person moved the task out of the root, is not_found and the key keeps only the first response', async () => {
    const grant = await agentWithSession({ kind: 'list', id: fx.listId });
    const target = (await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Is leaving' })).id;
    const used = key();
    const request = { taskId: target, expectedRevision: 1, changes: { priority: 'high' } } as const;
    const first = await core.updateTask(grant.ctx, request, used, NOW);
    expect(first.replayed).toBe(false);
    expect((await core.updateTask(grant.ctx, request, used, NOW)).replayed).toBe(true);
    const stored = await keysOf(grant.ctx.actorId);

    await core.moveTasks(fx.ctx, { tasks: [{ taskId: target, expectedRevision: first.response.revision }], toListId: w.otherList }, key());
    const before = await fingerprint();

    expect(await domainErrorOf(core.updateTask(grant.ctx, request, used, NOW))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(await keysOf(grant.ctx.actorId)).toEqual(stored);
    expect(await fingerprint()).toEqual(before);
  });
});

describe('[core:token-scope-race] the person moves the task out of the root while the agent write waits for it', () => {
  it('[core:token-scope-race] the write passes the scope step, waits for the task lock and, after the person commits, the destination check refuses it with the not_found of the list outside the places, writing nothing', async () => {
    const grant = await agentWithSession({ kind: 'list', id: fx.listId });
    const target = (await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Race' })).id;
    const usage = await sessionUsage(testDb.db, grant.sessionId);
    const keys = await keysOf(grant.ctx.actorId);
    const activities = await activitiesOf(grant.ctx.actorId);

    const moving = await holdLock(testDb.db, async (tx) => {
      await tx.update(items).set({ updatedAt: sql`now()` }).where(and(eq(items.workspaceId, fx.workspaceId), eq(items.id, target)));
      await tx.update(tasks).set({ listId: w.otherList, statusId: w.otherListStatus }).where(and(eq(tasks.workspaceId, fx.workspaceId), eq(tasks.itemId, target)));
    });
    const writing = domainErrorOf(core.updateTask(grant.ctx, { taskId: target, expectedRevision: 1, changes: { priority: 'high' } }, key(), NOW));
    await waitFor(async () => (await waitingSessions(testDb.pool, 'transactionid')) + (await waitingSessions(testDb.pool, 'tuple')) === 1, {
      timeoutMs: 10_000,
      description: 'the agent write waits for the task lock',
    });
    await moving.release();

    expect(await writing).toEqual({ kind: 'not_found', resource: 'list' });
    expect(await sessionUsage(testDb.db, grant.sessionId)).toEqual(usage);
    expect(await keysOf(grant.ctx.actorId)).toEqual(keys);
    expect(await activitiesOf(grant.ctx.actorId)).toEqual(activities);
    expect(await taskState(testDb.db, fx.workspaceId, target)).toMatchObject({ revision: 1, priority: null, listId: w.otherList });
  });
});

async function racedWith(sessionId: string, write: () => Promise<unknown>, change: () => Promise<unknown>): Promise<unknown> {
  const session = await holdLock(testDb.db, (tx) => tx.select({ id: agentSessions.id }).from(agentSessions).where(eq(agentSessions.id, sessionId)).for('update'));
  const writing = domainErrorOf(write());
  await waitFor(async () => (await waitingSessions(testDb.pool, 'transactionid')) + (await waitingSessions(testDb.pool, 'tuple')) === 1, {
    timeoutMs: 10_000,
    description: 'the agent write waits for the session lock',
  });
  await change();
  await session.release();
  return writing;
}

const newInside = async (title: string) => (await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title })).id;
const deleteItem = (id: string) => testDb.db.update(items).set({ deletedAt: sql`now()` }).where(and(eq(items.workspaceId, fx.workspaceId), eq(items.id, id)));

describe('[core:token-scope-race] the target changes after the scope step, while the write waits for the session lock', () => {
  it('[core:token-scope-race] the write re-reads its target under the locks: deleted, archived or moved out of the root, it is not_found, writing nothing', async () => {
    const grant = await agentWithSession({ kind: 'space', id: fx.spaceId });
    const usage = await sessionUsage(testDb.db, grant.sessionId);
    const keys = await keysOf(grant.ctx.actorId);
    const activities = await activitiesOf(grant.ctx.actorId);
    const ctx = grant.ctx;

    const commented = await newInside('Comment deleted');
    expect(await racedWith(grant.sessionId, () => core.addAgentComment(ctx, commented, { bodyMd: 'Late' }, key(), NOW), () => deleteItem(commented))).toEqual({
      kind: 'not_found',
      resource: 'task',
    });

    const planned = await newInside('Plan deleted');
    expect(
      await racedWith(grant.sessionId, () => core.proposePlan(ctx, { kind: 'archive', title: 'Plan late', taskIds: [planned] }, key(), NOW), () => deleteItem(planned)),
    ).toEqual({ kind: 'not_found', resource: 'task' });

    const unlinked = await newInside('Link deleted');
    expect(await racedWith(grant.sessionId, () => core.agentUnlinkTasks(ctx, unlinked, { linkId: randomUUID() }, key(), NOW), () => deleteItem(unlinked))).toEqual({
      kind: 'not_found',
      resource: 'task',
    });

    const linking = await newInside('Link');
    const moved = await newInside('Leaves the root');
    const moveOut = () =>
      testDb.db.update(tasks).set({ listId: w.otherList, statusId: w.otherListStatus }).where(and(eq(tasks.workspaceId, fx.workspaceId), eq(tasks.itemId, moved)));
    expect(await racedWith(grant.sessionId, () => core.agentLinkTasks(ctx, linking, { otherTaskId: moved, kind: 'related' }, key(), NOW), moveOut)).toEqual({
      kind: 'not_found',
      resource: 'task',
    });

    const doc = (await core.createDoc(fx.ctx, { title: 'Doc archived late', location: { kind: 'list', id: fx.listId }, contentMd: 'Text.' }, key())).response.id;
    const archiveDoc = () => testDb.db.update(items).set({ archivedAt: sql`now()` }).where(and(eq(items.workspaceId, fx.workspaceId), eq(items.id, doc)));
    expect(await racedWith(grant.sessionId, () => core.appendToDoc(ctx, doc, { contentMd: 'Late.' }, key(), NOW), archiveDoc)).toEqual({ kind: 'not_found', resource: 'doc' });

    const renamed = (await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Archived list late', position: 'a5' })).list.id;
    const archiveList = () => testDb.db.update(lists).set({ archivedAt: sql`now()` }).where(and(eq(lists.workspaceId, fx.workspaceId), eq(lists.id, renamed)));
    expect(await racedWith(grant.sessionId, () => core.agentRenameList(ctx, renamed, { name: 'Late' }, key(), NOW), archiveList)).toEqual({ kind: 'not_found', resource: 'list' });

    expect(await sessionUsage(testDb.db, grant.sessionId)).toEqual(usage);
    expect(await keysOf(grant.ctx.actorId)).toEqual(keys);
    expect(await activitiesOf(grant.ctx.actorId)).toEqual(activities);
    expect(await taskState(testDb.db, fx.workspaceId, linking)).toMatchObject({ revision: 1 });
  });
});
