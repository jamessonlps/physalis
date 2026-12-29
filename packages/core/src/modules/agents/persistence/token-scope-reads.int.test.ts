import type { AgentRootInput, DomainError, ExecutionContextInput } from '@physalis/contracts';
import { lists, mutationPlans } from '@physalis/db';
import {
  createAgentActor,
  createCoreFixture,
  createFolder,
  createList,
  createSpace,
  createTaskViaCore,
  domainErrorOf,
  grantAgentSession,
  issueConnection,
  openTestDb,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ApiCore as Core } from '../../../api-core.ts';
import { openCore, type OpenedCore } from '../../../create-core.ts';

let testDb: TestDb;
let opened: OpenedCore;
let core: Core;
let fx: CoreFixture;

const key = () => randomUUID();
const NOW = new Date();
const DAILY = { rule: { kind: 'daily' }, from: 'due' } as const;

const w = {
  agent: '',
  insideTask: '',
  insideOther: '',
  insideSubtask: '',
  archivedTask: '',
  insideDoc: '',
  sameSpaceList: '',
  otherList: '',
  outsideTask: '',
  outsideDoc: '',
  localList: '',
  localTask: '',
  localDoc: '',
  archivedList: '',
  archivedListTask: '',
  linkedTask: '',
  linkedInside: '',
  insidePlan: '',
  movePlan: '',
  outsidePlan: '',
  localPlan: '',
  trashedPlan: '',
  archivedTaskPlan: '',
};

const tokens: Record<'list' | 'space' | 'workspace' | 'foreign', ExecutionContextInput> = {
  list: { workspaceId: '', actorId: '' },
  space: { workspaceId: '', actorId: '' },
  workspace: { workspaceId: '', actorId: '' },
  foreign: { workspaceId: '', actorId: '' },
};

async function tokenOf(root: AgentRootInput): Promise<ExecutionContextInput> {
  const { connection } = await issueConnection(core, fx.ctx, { name: `Reading ${root.kind}`, scopes: [], places: [root] }, NOW);
  return { workspaceId: fx.workspaceId, actorId: connection.agent.id, tokenId: connection.id };
}

async function ownPlans(ctx: ExecutionContextInput): Promise<void> {
  if (ctx.tokenId === undefined) return;
  await testDb.db.update(mutationPlans).set({ agentActorId: ctx.actorId }).where(eq(mutationPlans.workspaceId, fx.workspaceId));
}

async function readPlan(ctx: ExecutionContextInput, target: string) {
  await ownPlans(ctx);
  return core.getPlan(ctx, target, NOW);
}

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  opened = openCore(testDb.connectionString, { max: 20 });
  core = opened.core;
  fx = await createCoreFixture(testDb.db, 'Workspace for the token scope in readings');
  const ws = fx.workspaceId;
  const task = async (listId: string, title: string, extra: { parentTaskId?: string; dueDate?: string } = {}) =>
    (await createTaskViaCore(testDb.db, { workspaceId: ws, actorId: fx.actorId, listId, title, ...extra })).id;
  const doc = async (listId: string, title: string) => (await core.createDoc(fx.ctx, { title, location: { kind: 'list', id: listId }, contentMd: `Text of ${title}.` }, key())).response.id;
  const link = (from: string, to: string) => core.createTaskLink(fx.ctx, from, { relation: 'related', otherTaskId: to }, key());

  w.insideTask = await task(fx.listId, 'Inside', { dueDate: '2099-01-10' });
  w.insideOther = await task(fx.listId, 'Other from inside');
  w.insideSubtask = await task(fx.listId, 'Subtask from inside', { parentTaskId: w.insideTask });
  w.archivedTask = await task(fx.listId, 'Archived one from inside');
  w.insideDoc = await doc(fx.listId, 'Inside doc');
  const tag = (await core.createTag(fx.ctx, { name: 'Scope', color: 'blue' }, key())).response;
  await core.setTaskTags(fx.ctx, w.insideTask, { tagIds: [tag.id] }, key());
  await core.addComment(fx.ctx, w.insideTask, { bodyMd: 'Comment from inside' }, key());
  await core.createChecklist(fx.ctx, w.insideTask, { title: 'Before' }, key());
  await core.setTaskRecurrence(fx.ctx, w.insideTask, { recurrence: DAILY }, key(), NOW);
  await core.createReminder(fx.ctx, w.insideTask, { kind: 'at', at: '2099-01-01T00:00:00Z' }, key(), NOW);
  await link(w.insideTask, w.insideOther);
  w.sameSpaceList = (await createList(testDb.db, { workspaceId: ws, spaceId: fx.spaceId, name: 'Another list of the space' })).list.id;

  const otherSpace = (await createSpace(testDb.db, { workspaceId: ws, name: 'Another space', position: 'a1' })).id;
  const otherFolder = (await createFolder(testDb.db, { workspaceId: ws, spaceId: otherSpace, name: 'Folder from outside' })).id;
  w.otherList = (await createList(testDb.db, { workspaceId: ws, spaceId: otherSpace, folderId: otherFolder, name: 'Outside list' })).list.id;
  w.outsideTask = await task(w.otherList, 'Outside');
  w.outsideDoc = await doc(w.otherList, 'Outside doc');

  const localSpace = (await createSpace(testDb.db, { workspaceId: ws, name: 'Local only space', position: 'a2' })).id;
  w.localList = (await createList(testDb.db, { workspaceId: ws, spaceId: localSpace, name: 'Local only list' })).list.id;
  w.localTask = await task(w.localList, 'Local only');
  w.localDoc = await doc(w.localList, 'Doc Local only');

  w.archivedList = (await createList(testDb.db, { workspaceId: ws, spaceId: otherSpace, name: 'Archived list' })).list.id;
  w.archivedListTask = await task(w.archivedList, 'In the list archived');

  w.linkedTask = await task(fx.listId, 'With links');
  w.linkedInside = await task(fx.listId, 'Linked from inside');
  for (const other of [w.linkedInside, w.outsideTask, w.localTask, w.archivedListTask]) await link(w.linkedTask, other);

  w.agent = (await createAgentActor(testDb.db, { workspaceId: ws, name: 'Reader Agent' })).id;
  const proposer = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: w.agent, now: NOW, root: { kind: 'workspace' } });
  const propose = async (input: Parameters<Core['proposePlan']>[1]) => (await core.proposePlan(proposer.ctx, input, key(), NOW)).response.id;
  w.insidePlan = await propose({ kind: 'bulk_update', title: 'Inside', taskIds: [w.insideTask, w.insideOther], changes: { priority: 'high' } });
  w.movePlan = await propose({ kind: 'move', title: 'Move in the space', taskIds: [w.insideOther], toListId: w.sameSpaceList });
  w.outsidePlan = await propose({ kind: 'archive', title: 'One from outside', taskIds: [w.insideOther, w.outsideTask] });
  w.localPlan = await propose({ kind: 'archive', title: 'Local only', taskIds: [w.localTask] });
  const trashed = await task(fx.listId, 'Goes to the trash');
  w.trashedPlan = await propose({ kind: 'archive', title: 'With one deleted', taskIds: [w.insideOther, trashed] });
  w.archivedTaskPlan = await propose({ kind: 'bulk_update', title: 'With one archived', taskIds: [w.archivedTask], changes: { priority: 'high' } });

  await core.deleteTask(fx.ctx, trashed, { expectedRevision: 1 }, key());
  await core.archiveTasks(fx.ctx, { tasks: [{ taskId: w.archivedTask, expectedRevision: 1 }] }, key());
  await core.setSpaceAiPolicy(fx.ctx, localSpace, { aiPolicy: 'local_only' }, key());
  await testDb.db.update(lists).set({ archivedAt: sql`now()` }).where(and(eq(lists.workspaceId, ws), eq(lists.id, w.archivedList)));

  tokens.list = await tokenOf({ kind: 'list', id: fx.listId });
  tokens.space = await tokenOf({ kind: 'space', id: fx.spaceId });
  tokens.workspace = await tokenOf({ kind: 'workspace' });
  const { connection: stranger } = await issueConnection(core, fx.ctx, { name: 'Connection of another agent', scopes: [], places: [{ kind: 'workspace' }] }, NOW);
  tokens.foreign = { workspaceId: ws, actorId: tokens.list.actorId, tokenId: stranger.id };
});

afterAll(async () => {
  await opened.close();
  await testDb.dispose();
});

type Kind = 'task' | 'doc' | 'list' | 'plan';

const READS: Readonly<Record<string, { readonly kind: Kind; readonly read: (ctx: ExecutionContextInput, target: string) => Promise<unknown> }>> = {
  getTask: { kind: 'task', read: (ctx, target) => core.getTask(ctx, target) },
  getDoc: { kind: 'doc', read: (ctx, target) => core.getDoc(ctx, target) },
  listTasks: { kind: 'list', read: (ctx, target) => core.listTasks(ctx, { listId: target }) },
  getListPath: { kind: 'list', read: (ctx, target) => core.getListPath(ctx, target) },
  getListStatuses: { kind: 'list', read: (ctx, target) => core.getListStatuses(ctx, target) },
  listComments: { kind: 'task', read: (ctx, target) => core.listComments(ctx, target, {}) },
  listTaskActivity: { kind: 'task', read: (ctx, target) => core.listTaskActivity(ctx, target, {}) },
  listTaskTags: { kind: 'task', read: (ctx, target) => core.listTaskTags(ctx, target) },
  listSubtasks: { kind: 'task', read: (ctx, target) => core.listSubtasks(ctx, target) },
  getTaskContentSummary: { kind: 'task', read: (ctx, target) => core.getTaskContentSummary(ctx, target) },
  listTaskLinks: { kind: 'task', read: (ctx, target) => core.listTaskLinks(ctx, target) },
  getTaskRecurrence: { kind: 'task', read: (ctx, target) => core.getTaskRecurrence(ctx, target) },
  listTaskReminderSummaries: { kind: 'task', read: (ctx, target) => core.listTaskReminderSummaries(ctx, target) },
  getPlan: { kind: 'plan', read: readPlan },
};
const NAMES = Object.keys(READS);
const entryOf = (name: string) => {
  const entry = READS[name];
  if (entry === undefined) throw new Error(`unknown read: ${name}`);
  return entry;
};

const inside = (kind: Kind) => ({ task: w.insideTask, doc: w.insideDoc, list: fx.listId, plan: w.insidePlan })[kind];
const outside = (kind: Kind) => ({ task: w.outsideTask, doc: w.outsideDoc, list: w.otherList, plan: w.outsidePlan })[kind];
const localOnly = (kind: Kind) => ({ task: w.localTask, doc: w.localDoc, list: w.localList, plan: w.localPlan })[kind];
const missing = () => randomUUID();

async function outcomeOf(promise: Promise<unknown>): Promise<{ value: unknown } | { error: DomainError }> {
  try {
    return { value: await promise };
  } catch {
    return { error: await domainErrorOf(promise) };
  }
}

describe('[core:token-scope-reads] the item reads apply the token scope of the context', () => {
  it('[core:token-scope-reads] with a list root, an existing target outside it gives the same error as one that does not exist, in every read', async () => {
    for (const name of NAMES) {
      const { kind, read } = entryOf(name);
      const absent = await domainErrorOf(read(tokens.list, missing()));
      expect(absent, name).toEqual({ kind: 'not_found', resource: kind });
      expect(await domainErrorOf(read(tokens.list, outside(kind))), name).toEqual(absent);
    }
  });

  it('[core:token-scope-reads] with a workspace root, a target in a "Local only" space gives the same error as one that does not exist, in every read', async () => {
    for (const name of NAMES) {
      const { kind, read } = entryOf(name);
      const absent = await domainErrorOf(read(tokens.workspace, missing()));
      expect(await domainErrorOf(read(tokens.workspace, localOnly(kind))), name).toEqual(absent);
      await expect(read(tokens.workspace, outside(kind)), name).resolves.toBeDefined();
    }
  });

  it('[core:token-scope-reads] inside the scope, every read gives exactly what the person gets, and the person reads the target outside the root as before', async () => {
    for (const name of NAMES) {
      const { kind, read } = entryOf(name);
      const viaConnection = await read(tokens.list, inside(kind));
      expect(viaConnection, name).toEqual(await read(fx.ctx, inside(kind)));
      await expect(read(fx.ctx, outside(kind)), name).resolves.toBeDefined();
      await expect(read(fx.ctx, localOnly(kind)), name).resolves.toBeDefined();
    }
    expect((await core.listTaskLinks(tokens.list, w.insideTask)).items.map((link) => link.task.id)).toEqual([w.insideOther]);
    expect((await core.listComments(tokens.list, w.insideTask, {})).items).toHaveLength(1);
    expect((await core.listSubtasks(tokens.list, w.insideTask)).items.map((child) => child.id)).toEqual([w.insideSubtask]);
    expect((await core.listTaskTags(tokens.list, w.insideTask)).items).toHaveLength(1);
    expect((await core.getTaskRecurrence(tokens.list, w.insideTask)).recurrence).not.toBeNull();
    expect(await core.listTaskReminderSummaries(tokens.list, w.insideTask)).toHaveLength(1);
    expect((await core.getTaskContentSummary(tokens.list, w.insideTask)).checklists).toHaveLength(1);
  });

  it('[core:token-scope-reads] an id in upper case reads the same as in lower case, inside and outside the root', async () => {
    for (const name of NAMES) {
      const { kind, read } = entryOf(name);
      expect(await outcomeOf(read(tokens.list, inside(kind).toUpperCase())), name).toEqual(await outcomeOf(read(tokens.list, inside(kind))));
      expect(await outcomeOf(read(tokens.list, outside(kind).toUpperCase())), name).toEqual(await outcomeOf(read(tokens.list, outside(kind))));
      expect(await outcomeOf(read(tokens.workspace, localOnly(kind).toUpperCase())), name).toEqual(await outcomeOf(read(tokens.workspace, localOnly(kind))));
    }
  });

  it('[core:token-scope-reads] a token that is not this agent\'s is forbidden in every read, even on a target inside the scope', async () => {
    for (const name of NAMES) {
      const { kind, read } = entryOf(name);
      expect(await domainErrorOf(read(tokens.foreign, inside(kind))), name).toEqual({ kind: 'forbidden' });
      expect(await domainErrorOf(read({ ...tokens.list, tokenId: randomUUID() }, inside(kind))), name).toEqual({ kind: 'forbidden' });
    }
  });

  it('[core:token-scope-reads] an archived task inside the scope comes back in getTask with archivedAt, and the reads that refuse it still do', async () => {
    const archived = await core.getTask(tokens.list, w.archivedTask);
    expect(archived.archivedAt).not.toBeNull();
    expect(archived).toEqual(await core.getTask(fx.ctx, w.archivedTask));
    const refusing = NAMES.filter((name) => entryOf(name).kind === 'task' && name !== 'getTask');
    expect(refusing).toHaveLength(8);
    for (const name of refusing) {
      const { read } = entryOf(name);
      expect(await domainErrorOf(read(tokens.list, w.archivedTask)), name).toEqual({ kind: 'not_found', resource: 'task' });
      expect(await domainErrorOf(read(fx.ctx, w.archivedTask)), name).toEqual({ kind: 'not_found', resource: 'task' });
    }
  });

  it('[core:token-scope-reads] nothing archived above, for every root: a list, a task or a doc in an archived list is not_found with a workspace token', async () => {
    const archivedDoc = await core.createDoc(fx.ctx, { title: 'Doc of list that will be archived', location: { kind: 'list', id: w.sameSpaceList }, contentMd: 'Text.' }, key());
    await testDb.db.update(lists).set({ archivedAt: sql`now()` }).where(and(eq(lists.workspaceId, fx.workspaceId), eq(lists.id, w.sameSpaceList)));
    try {
      expect(await domainErrorOf(core.listTasks(tokens.workspace, { listId: w.archivedList }))).toEqual({ kind: 'not_found', resource: 'list' });
      expect(await domainErrorOf(core.getTask(tokens.workspace, w.archivedListTask))).toEqual({ kind: 'not_found', resource: 'task' });
      expect(await domainErrorOf(core.getDoc(tokens.workspace, archivedDoc.response.id))).toEqual({ kind: 'not_found', resource: 'doc' });
      await expect(core.listTasks(fx.ctx, { listId: w.archivedList })).resolves.toMatchObject({ total: 1 });
      await expect(core.getTask(fx.ctx, w.archivedListTask)).resolves.toMatchObject({ id: w.archivedListTask });
    } finally {
      await testDb.db.update(lists).set({ archivedAt: null }).where(and(eq(lists.workspaceId, fx.workspaceId), eq(lists.id, w.sameSpaceList)));
    }
  });
});

describe('[core:token-scope-read-links] the links of a task read with a token', () => {
  it('[core:token-scope-read-links] with a list root only the link to the same root is listed; the person sees them all; the hidden ends are not_found task', async () => {
    const ends = async (ctx: ExecutionContextInput) => (await core.listTaskLinks(ctx, w.linkedTask)).items.map((link) => link.task.id);

    expect(await ends(tokens.list)).toEqual([w.linkedInside]);
    expect(await ends(fx.ctx)).toEqual([w.linkedInside, w.outsideTask, w.localTask, w.archivedListTask]);
    expect(await ends(tokens.workspace)).toEqual([w.linkedInside, w.outsideTask]);
    for (const hidden of [w.outsideTask, w.localTask, w.archivedListTask]) {
      expect(await domainErrorOf(core.getTask(tokens.list, hidden))).toEqual({ kind: 'not_found', resource: 'task' });
    }
    await expect(core.getTask(tokens.list, w.linkedInside)).resolves.toMatchObject({ id: w.linkedInside });
    expect(await core.listTaskLinks(tokens.list, w.insideSubtask)).toEqual({ taskId: w.insideSubtask, items: [] });
    expect(await core.listTaskLinks(fx.ctx, w.insideSubtask)).toEqual({ taskId: w.insideSubtask, items: [] });
  });
});

describe('[core:token-scope-read-plan] a plan read with a token', () => {
  it('[core:token-scope-read-plan] the plan shows up when its tasks and the move destination are inside, and is not_found plan when any target is outside, "Local only" or in the trash', async () => {
    const plan = readPlan;
    const hidden = { kind: 'not_found', resource: 'plan' };

    expect(await plan(tokens.list, w.insidePlan)).toEqual(await plan(fx.ctx, w.insidePlan));
    expect(await plan(tokens.list, w.archivedTaskPlan)).toEqual(await plan(fx.ctx, w.archivedTaskPlan));
    expect(await plan(tokens.space, w.movePlan)).toEqual(await plan(fx.ctx, w.movePlan));
    expect(await domainErrorOf(plan(tokens.list, w.movePlan))).toEqual(hidden);
    expect(await domainErrorOf(plan(tokens.list, w.outsidePlan))).toEqual(hidden);
    await expect(plan(tokens.workspace, w.outsidePlan)).resolves.toMatchObject({ id: w.outsidePlan });
    expect(await domainErrorOf(plan(tokens.workspace, w.localPlan))).toEqual(hidden);
    for (const ctx of [tokens.list, tokens.workspace]) expect(await domainErrorOf(plan(ctx, w.trashedPlan))).toEqual(hidden);

    for (const id of [w.insidePlan, w.movePlan, w.outsidePlan, w.localPlan, w.trashedPlan, w.archivedTaskPlan]) {
      await expect(plan(fx.ctx, id)).resolves.toMatchObject({ id });
    }
  });
});
