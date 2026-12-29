import { activity, docs, idempotencyKeys, items, tasks } from '@physalis/db';
import {
  archiveTask,
  createCoreFixture,
  createList,
  createSpace,
  domainErrorOf,
  endSession,
  grantAgentSession,
  openTestDb,
  sessionUsage,
  type AgentGrantInput,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, count, eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../api-core.ts';
import { createCore } from '../../create-core.ts';

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Stable source workspace');
});

const key = () => `source-${randomUUID()}`;
const SOURCE = { system: 'obsidian', account: 'Vault', externalId: 'Projects/Plan.md' } as const;
const DECOMPOSED = 'Café';
const COMPOSED = 'Café';

function grant(input: Partial<AgentGrantInput> = {}) {
  return grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId, ...input });
}

const space = (id: string = fx.spaceId) => ({ kind: 'space', id }) as const;

async function totals() {
  const [itemCount] = await testDb.db.select({ total: count() }).from(items).where(eq(items.workspaceId, fx.workspaceId));
  const [created] = await testDb.db
    .select({ total: count() })
    .from(activity)
    .where(and(eq(activity.workspaceId, fx.workspaceId), sql`${activity.operation} in ('create_task', 'create_doc')`));
  return { items: itemCount?.total, created: created?.total };
}

describe('[core:stable-source] the stable source of a task and a doc', () => {
  it('[core:stable-source] the task is born with the source recorded in the three columns, and the repeat with the new key returns the same task without creating anything', async () => {
    const first = await core.createTask(fx.ctx, { listId: fx.listId, title: 'Plan', descriptionMd: 'Original text', source: SOURCE }, key());
    expect(first.replayed).toBe(false);
    const [row] = await testDb.db.select().from(items).where(eq(items.id, first.response.id));
    expect(row).toMatchObject({ source: 'obsidian', sourceAccount: 'Vault', sourceExternalId: 'Projects/Plan.md' });
    const before = await totals();

    const newKey = key();
    const again = await core.createTask(fx.ctx, { listId: fx.listId, title: 'Another title', descriptionMd: 'Another text', source: SOURCE }, newKey);

    expect(again).toEqual({ response: first.response, replayed: true });
    expect(await totals()).toEqual(before);
    const [task] = await testDb.db.select({ title: items.title, description: tasks.descriptionMd, revision: items.revision }).from(items).innerJoin(tasks, eq(tasks.itemId, items.id)).where(eq(items.id, first.response.id));
    expect(task).toEqual({ title: 'Plan', description: 'Original text', revision: 1 });
    const [stored] = await testDb.db.select().from(idempotencyKeys).where(and(eq(idempotencyKeys.workspaceId, fx.workspaceId), eq(idempotencyKeys.key, newKey)));
    expect(stored?.response).toEqual(first.response);
    expect(await core.createTask(fx.ctx, { listId: fx.listId, title: 'Another title', descriptionMd: 'Another text', source: SOURCE }, newKey)).toEqual({ response: first.response, replayed: true });
    expect(await domainErrorOf(core.createTask(fx.ctx, { listId: fx.listId, title: 'Changed', source: SOURCE }, newKey))).toEqual({ kind: 'conflict', reason: 'idempotency' });
  });

  it('[core:stable-source] the person doc is born with the source, and the repeat returns the same doc, even in another place and with other text', async () => {
    const first = await core.createDoc(fx.ctx, { title: 'Note', location: space(), contentMd: 'Text', source: SOURCE }, key());
    const [row] = await testDb.db.select().from(items).where(eq(items.id, first.response.id));
    expect(row).toMatchObject({ source: 'obsidian', sourceAccount: 'Vault', sourceExternalId: 'Projects/Plan.md', type: 'doc' });
    const before = await totals();

    const otherList = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId });
    const again = await core.createDoc(fx.ctx, { title: 'Note 2', location: { kind: 'list', id: otherList.list.id }, contentMd: 'Text 2', source: SOURCE }, key());

    expect(again).toEqual({ response: first.response, replayed: true });
    expect(await totals()).toEqual(before);
    const [doc] = await testDb.db.select({ md: docs.projectionMd, spaceId: docs.spaceId }).from(docs).where(eq(docs.itemId, first.response.id));
    expect(doc).toEqual({ md: 'Text', spaceId: fx.spaceId });
  });

  it('[core:stable-source] the agent creates the doc and the task with the source; the repeat, also in another work period, records no activity', async () => {
    const agent = await grant();
    const doc = await core.createAgentDoc(agent.ctx, { title: 'Note', location: space(), source: SOURCE }, key());
    const task = await core.createTask(agent.ctx, { listId: fx.listId, title: 'Task', source: { ...SOURCE, externalId: 'Task.md' } }, key());
    expect(await sessionUsage(testDb.db, agent.sessionId)).toMatchObject({ used: { create_doc: 1, create_task: 1 } });
    const before = await totals();

    const docAgain = await core.createAgentDoc(agent.ctx, { title: 'Note', location: space(), source: SOURCE }, key());
    const taskAgain = await core.createTask(agent.ctx, { listId: fx.listId, title: 'Task', source: { ...SOURCE, externalId: 'Task.md' } }, key());

    expect(docAgain).toEqual({ response: doc.response, replayed: true });
    expect(taskAgain).toEqual({ response: task.response, replayed: true });
    expect(await totals()).toEqual(before);

    await endSession(core, fx.ctx, agent.sessionId);
    const resumed = await core.createAgentDoc(agent.ctx, { title: 'Note', location: space(), source: SOURCE }, key());
    expect(resumed).toEqual({ response: doc.response, replayed: true });
    expect(await totals()).toEqual(before);
  });

  it('[core:stable-source] two concurrent creations with the same source and different keys give a single item', async () => {
    const input = { listId: fx.listId, title: 'Race', source: SOURCE };
    const taskResults = await Promise.all([core.createTask(fx.ctx, input, key()), core.createTask(fx.ctx, input, key()), core.createTask(fx.ctx, input, key())]);
    expect(taskResults.map((result) => result.replayed).sort()).toEqual([false, true, true]);
    expect(new Set(taskResults.map((result) => result.response.id)).size).toBe(1);

    const docInput = { title: 'Race', location: space(), source: { ...SOURCE, externalId: 'Doc.md' } };
    const docResults = await Promise.all([core.createDoc(fx.ctx, docInput, key()), core.createDoc(fx.ctx, docInput, key())]);
    expect(docResults.map((result) => result.replayed).sort()).toEqual([false, true]);
    expect(await totals()).toEqual({ items: 2, created: 2 });
  });

  it('[core:stable-source] an item of another type is validation source_in_use at source', async () => {
    await core.createDoc(fx.ctx, { title: 'Note', location: space(), source: SOURCE }, key());
    const before = await totals();

    expect(await domainErrorOf(core.createTask(fx.ctx, { listId: fx.listId, title: 'Task', source: SOURCE }, key()))).toEqual({
      kind: 'validation',
      issues: [{ path: ['source'], code: 'source_in_use' }],
    });
    const task = await core.createTask(fx.ctx, { listId: fx.listId, title: 'Task', source: { ...SOURCE, externalId: 'Other.md' } }, key());
    expect(task.replayed).toBe(false);
    expect(await domainErrorOf(core.createDoc(fx.ctx, { title: 'Note', location: space(), source: { ...SOURCE, externalId: 'Other.md' } }, key()))).toEqual({
      kind: 'validation',
      issues: [{ path: ['source'], code: 'source_in_use' }],
    });
    expect((await totals()).items).toBe((before.items ?? 0) + 1);
  });

  it('[core:stable-source] an archived item holds the source: validation source_archived, and once restored it comes back as a duplicate', async () => {
    const task = await core.createTask(fx.ctx, { listId: fx.listId, title: 'Task', source: SOURCE }, key());
    const doc = await core.createDoc(fx.ctx, { title: 'Note', location: space(), source: { ...SOURCE, externalId: 'Note.md' } }, key());
    await archiveTask(testDb.db, task.response.id);
    await archiveTask(testDb.db, doc.response.id);
    const before = await totals();

    const archived = { kind: 'validation', issues: [{ path: ['source'], code: 'source_archived' }] };
    expect(await domainErrorOf(core.createTask(fx.ctx, { listId: fx.listId, title: 'Task', source: SOURCE }, key()))).toEqual(archived);
    expect(await domainErrorOf(core.createDoc(fx.ctx, { title: 'Note', location: space(), source: { ...SOURCE, externalId: 'Note.md' } }, key()))).toEqual(archived);
    expect(await totals()).toEqual(before);

    await testDb.db.update(items).set({ archivedAt: null }).where(eq(items.id, task.response.id));
    expect((await core.createTask(fx.ctx, { listId: fx.listId, title: 'Task', source: SOURCE }, key())).replayed).toBe(true);
  });

  it('[core:stable-source] the doc and the task in the Trash hold the source with the code source_in_trash, and once restored through the Trash the task comes back as a duplicate', async () => {
    const doc = await core.createDoc(fx.ctx, { title: 'Note', location: space(), source: { ...SOURCE, externalId: 'Deleted.md' } }, key());
    await testDb.db.update(items).set({ deletedAt: sql`now()` }).where(eq(items.id, doc.response.id));
    expect(await domainErrorOf(core.createDoc(fx.ctx, { title: 'Note', location: space(), source: { ...SOURCE, externalId: 'Deleted.md' } }, key()))).toEqual({
      kind: 'validation',
      issues: [{ path: ['source'], code: 'source_in_trash' }],
    });

    const task = await core.createTask(fx.ctx, { listId: fx.listId, title: 'Task', source: SOURCE }, key());
    await core.deleteTask(fx.ctx, task.response.id, { expectedRevision: 1 }, key());
    const before = await totals();
    expect(await domainErrorOf(core.createTask(fx.ctx, { listId: fx.listId, title: 'Task', source: SOURCE }, key()))).toEqual({
      kind: 'validation',
      issues: [{ path: ['source'], code: 'source_in_trash' }],
    });
    expect(await totals()).toEqual(before);

    await core.restoreFromTrash(fx.ctx, task.response.id, key());
    expect((await core.createTask(fx.ctx, { listId: fx.listId, title: 'Task', source: SOURCE }, key())).replayed).toBe(true);
  });

  it('[core:stable-source] the requested destination or the location of the existing item outside the places is not_found, returning nothing of the item', async () => {
    const outside = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId });
    const outsideDoc = await core.createDoc(fx.ctx, { title: 'Outside', location: { kind: 'list', id: outside.list.id }, source: SOURCE }, key());
    const outsideTask = await core.createTask(fx.ctx, { listId: outside.list.id, title: 'Outside', source: { ...SOURCE, externalId: 'Task.md' } }, key());
    const agent = await grant({ root: { kind: 'list', id: fx.listId } });
    const before = await totals();

    expect(await domainErrorOf(core.createAgentDoc(agent.ctx, { title: 'Inside', location: { kind: 'list', id: fx.listId }, source: SOURCE }, key()))).toEqual({ kind: 'not_found', resource: 'list' });
    expect(await domainErrorOf(core.createTask(agent.ctx, { listId: fx.listId, title: 'Inside', source: { ...SOURCE, externalId: 'Task.md' } }, key()))).toEqual({ kind: 'not_found', resource: 'list' });
    expect(await domainErrorOf(core.createAgentDoc(agent.ctx, { title: 'Outside', location: { kind: 'list', id: outside.list.id }, source: { ...SOURCE, externalId: 'New.md' } }, key()))).toEqual({ kind: 'not_found', resource: 'list' });
    expect(await totals()).toEqual(before);
    expect(await sessionUsage(testDb.db, agent.sessionId)).toMatchObject({ used: { create_doc: 0, create_task: 0 } });
    expect(outsideDoc.replayed).toBe(false);
    expect(outsideTask.replayed).toBe(false);
  });

  it('[core:stable-source] the local_only space holds back the agent duplicate (forbidden); the person is not affected', async () => {
    const hidden = await createSpace(testDb.db, { workspaceId: fx.workspaceId });
    await testDb.db.execute(sql`update spaces set ai_policy = 'local_only' where id = ${hidden.id}`);
    const doc = await core.createDoc(fx.ctx, { title: 'Hidden one', location: { kind: 'space', id: hidden.id }, source: SOURCE }, key());
    const agent = await grant();

    expect(await domainErrorOf(core.createAgentDoc(agent.ctx, { title: 'Hidden one', location: space(), source: SOURCE }, key()))).toEqual({ kind: 'forbidden' });
    expect(await core.createDoc(fx.ctx, { title: 'Hidden one', location: space(), source: SOURCE }, key())).toEqual({ response: doc.response, replayed: true });
  });

  it('[core:stable-source] the agent of another workspace and the person of the other one do not share a source; without source there is no deduplication', async () => {
    const other = await createCoreFixture(testDb.db, 'Another workspace');
    const mine = await core.createTask(fx.ctx, { listId: fx.listId, title: 'Mine', source: SOURCE }, key());
    const theirs = await core.createTask(other.ctx, { listId: other.listId, title: 'Theirs', source: SOURCE }, key());
    expect(theirs.replayed).toBe(false);
    expect(theirs.response.id).not.toBe(mine.response.id);

    const a = await core.createTask(fx.ctx, { listId: fx.listId, title: 'Same' }, key());
    const b = await core.createTask(fx.ctx, { listId: fx.listId, title: 'Same' }, key());
    expect(a.response.id).not.toBe(b.response.id);
    const c = await core.createTask(fx.ctx, { listId: fx.listId, title: 'Account', source: { ...SOURCE, account: 'Another vault' } }, key());
    expect(c.replayed).toBe(false);
  });

  it('[core:stable-source] the account and the path in NFC match the same source; NUL and excess are validation with the path', async () => {
    const first = await core.createDoc(fx.ctx, { title: 'Note', location: space(), source: { system: 'obsidian', account: COMPOSED, externalId: `${COMPOSED}.md` } }, key());
    const again = await core.createDoc(fx.ctx, { title: 'Note', location: space(), source: { system: 'obsidian', account: DECOMPOSED, externalId: `${DECOMPOSED}.md` } }, key());
    expect(again).toEqual({ response: first.response, replayed: true });

    expect(await domainErrorOf(core.createDoc(fx.ctx, { title: 'Note', location: space(), source: { ...SOURCE, externalId: 'a\u0000' } }, key()))).toEqual({
      kind: 'validation',
      issues: [{ path: ['source', 'externalId'], code: 'invalid_character' }],
    });
  });

  it('[core:stable-source] the person on the agent path and the agent without the docs:write scope remain forbidden, with or without a source', async () => {
    expect(await domainErrorOf(core.createAgentDoc(fx.ctx, { title: 'Note', location: space(), source: SOURCE }, key()))).toEqual({ kind: 'forbidden' });
    const limited = await grant({ scopes: ['tasks:write'] });
    expect(await domainErrorOf(core.createAgentDoc(limited.ctx, { title: 'Note', location: space(), source: SOURCE }, key()))).toEqual({ kind: 'forbidden', scope: 'docs:write' });
    expect(await domainErrorOf(core.createDoc(limited.ctx, { title: 'Note', location: space() }, key()))).toEqual({ kind: 'forbidden' });
  });
});
