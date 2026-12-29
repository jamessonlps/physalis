import { AGENT_EDITING_WINDOW_SECONDS, DOC_MAX_BYTES, DocLocation } from '@physalis/contracts';
import { activity, docOperations, folders, idempotencyKeys, items, spaces } from '@physalis/db';
import {
  createCoreFixture,
  createFolder,
  createList,
  createAgentActor,
  domainErrorOf,
  grantAgentSession,
  insertDocOperationRow,
  openTestDb,
  sessionUsage,
  type AgentGrantInput,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, count, eq, sql } from 'drizzle-orm';
import { PgBoss } from 'pg-boss';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { createCore, MissingJobQueueError, openCore, type OpenedCore } from '../../../create-core.ts';
import { createJobQueue } from '../../../queue/index.ts';
import { QUEUE_SCHEMA } from '../../../queue/index.ts';

let testDb: TestDb;
let opened: OpenedCore;
let core: ApiCore;
let fx: CoreFixture;

const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  opened = openCore(testDb.connectionString, { max: 20 });
  core = opened.core;
});

afterAll(async () => {
  await opened.close();
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the append');
});

const key = () => `append-${randomUUID()}`;

function grant(input: Partial<AgentGrantInput> = {}) {
  return grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId, ...input });
}

async function newDoc(location: { kind: 'space' | 'folder' | 'list'; id: string } = { kind: 'space', id: fx.spaceId }, contentMd = 'Start.', ctx: { workspaceId: string; actorId: string } = fx.ctx) {
  const { response } = await core.createDoc(ctx, { title: "The agent's doc", location: DocLocation.parse(location), contentMd }, key());
  return response;
}

async function traces() {
  const [operations] = await testDb.db.select({ total: count() }).from(docOperations).where(eq(docOperations.workspaceId, fx.workspaceId));
  const [activities] = await testDb.db
    .select({ total: count() })
    .from(activity)
    .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.operation, 'append_to_doc')));
  const [keys] = await testDb.db
    .select({ total: count() })
    .from(idempotencyKeys)
    .where(and(eq(idempotencyKeys.workspaceId, fx.workspaceId), eq(idempotencyKeys.operation, 'append_to_doc')));
  const jobs = await testDb.db.execute(sql`select count(*)::int as total from pgboss.job where name = 'doc-ops' and data->>'workspaceId' = ${fx.workspaceId}`);
  return { operations: operations?.total, activities: activities?.total, keys: keys?.total, jobs: jobs.rows[0]?.['total'] };
}

const NOTHING = { operations: 0, activities: 0, keys: 0, jobs: 0 };

describe('[core:doc-append-enqueues] append_to_doc writes the operation, the activity and the job together', () => {
  it('[core:doc-append-enqueues] the agent appends by id and by ref: the operation, the activity without the text, the doc-ops job and the quota debit', async () => {
    const doc = await newDoc();
    const agent = await grant();
    const idempotencyKey = key();

    const result = await core.appendToDoc({ ...agent.ctx, traceId: TRACE }, doc.id, { contentMd: 'Paragraph from the agent.' }, idempotencyKey);

    expect(result.replayed).toBe(false);
    expect(result.response).toMatchObject({ id: doc.id, ref: doc.ref, status: 'queued' });
    const [operation] = await testDb.db.select().from(docOperations).where(eq(docOperations.id, result.response.operationId));
    expect(operation).toMatchObject({
      workspaceId: fx.workspaceId,
      docItemId: doc.id,
      actorId: fx.agentActorId,
      sessionId: agent.sessionId,
      kind: 'append',
      key: idempotencyKey,
      contentMd: 'Paragraph from the agent.',
      traceId: TRACE,
      appliedAt: null,
      errorCode: null,
    });
    const [entry] = await testDb.db
      .select()
      .from(activity)
      .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.operation, 'append_to_doc')));
    expect(entry).toMatchObject({
      actorId: fx.agentActorId,
      itemId: doc.id,
      before: null,
      after: { operationId: result.response.operationId },
      revision: null,
      traceId: TRACE,
      sessionId: agent.sessionId,
    });
    const jobs = await testDb.db.execute(sql`select data from pgboss.job where name = 'doc-ops' and data->>'operationId' = ${result.response.operationId}`);
    expect(jobs.rows.map((row) => row['data'])).toEqual([
      expect.objectContaining({ version: 1, workspaceId: fx.workspaceId, docItemId: doc.id, operationId: result.response.operationId }),
    ]);
    expect((await sessionUsage(testDb.db, agent.sessionId)).used.append_to_doc).toBe(1);

    const byRef = await core.appendToDoc(agent.ctx, doc.ref.toLowerCase(), { contentMd: 'By ref.' }, key());
    expect(byRef.response.id).toBe(doc.id);
    expect(await traces()).toEqual({ operations: 2, activities: 2, keys: 2, jobs: 2 });
  });

  it('[core:doc-append-enqueues] the same key twice at the same time gives one operation, one job and one debit; another text with the key is conflict', async () => {
    const doc = await newDoc();
    const agent = await grant();
    const idempotencyKey = key();

    const results = await Promise.all([
      core.appendToDoc(agent.ctx, doc.id, { contentMd: 'Only once.' }, idempotencyKey),
      core.appendToDoc(agent.ctx, doc.id, { contentMd: 'Only once.' }, idempotencyKey),
    ]);

    expect(results.map((result) => result.replayed).sort()).toEqual([false, true]);
    expect(results[0].response).toEqual(results[1].response);
    expect(await traces()).toEqual({ operations: 1, activities: 1, keys: 1, jobs: 1 });
    expect((await sessionUsage(testDb.db, agent.sessionId)).used.append_to_doc).toBe(1);
    expect(await domainErrorOf(core.appendToDoc(agent.ctx, doc.id, { contentMd: 'Another text.' }, idempotencyKey))).toEqual({
      kind: 'conflict',
      reason: 'idempotency',
    });
  });

  it('[core:doc-append-key-per-actor] two agents with the same key on the same doc generate two operations, two jobs and two debits; each one repeating the key gets its own response', async () => {
    const doc = await newDoc();
    const first = await grant();
    const secondActor = await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Second agent' });
    const second = await grant({ agentActorId: secondActor.id });
    const idempotencyKey = key();

    const results = await Promise.all([
      core.appendToDoc(first.ctx, doc.id, { contentMd: 'Same text.' }, idempotencyKey),
      core.appendToDoc(second.ctx, doc.id, { contentMd: 'Same text.' }, idempotencyKey),
    ]);

    expect(results.map((result) => result.replayed)).toEqual([false, false]);
    expect(results[0].response.operationId).not.toBe(results[1].response.operationId);
    expect(await traces()).toEqual({ operations: 2, activities: 2, keys: 2, jobs: 2 });
    const operations = await testDb.db.select().from(docOperations).where(eq(docOperations.docItemId, doc.id));
    expect(operations.map((operation) => [operation.actorId, operation.sessionId, operation.key]).sort()).toEqual(
      [
        [fx.agentActorId, first.sessionId, idempotencyKey],
        [secondActor.id, second.sessionId, idempotencyKey],
      ].sort(),
    );
    expect((await sessionUsage(testDb.db, first.sessionId)).used.append_to_doc).toBe(1);
    expect((await sessionUsage(testDb.db, second.sessionId)).used.append_to_doc).toBe(1);

    const [firstAgain, secondAgain] = await Promise.all([
      core.appendToDoc(first.ctx, doc.id, { contentMd: 'Same text.' }, idempotencyKey),
      core.appendToDoc(second.ctx, doc.id, { contentMd: 'Same text.' }, idempotencyKey),
    ]);
    expect(firstAgain).toEqual({ replayed: true, response: results[0].response });
    expect(secondAgain).toEqual({ replayed: true, response: results[1].response });
    expect(await traces()).toEqual({ operations: 2, activities: 2, keys: 2, jobs: 2 });
    expect((await sessionUsage(testDb.db, first.sessionId)).used.append_to_doc).toBe(1);
    expect((await sessionUsage(testDb.db, second.sessionId)).used.append_to_doc).toBe(1);
  });

  it('[core:doc-append-enqueues] the person is forbidden; without a session too; nothing stays written', async () => {
    const doc = await newDoc();
    expect(await domainErrorOf(core.appendToDoc(fx.ctx, doc.id, { contentMd: 'From the person.' }, key()))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.appendToDoc({ workspaceId: fx.workspaceId, actorId: fx.agentActorId }, doc.id, { contentMd: 'No session.' }, key()))).toEqual({
      kind: 'forbidden',
    });
    expect(await traces()).toEqual(NOTHING);
  });

  it('[core:doc-append-enqueues] respects the places: a doc outside them is the not_found of a doc that does not exist, and the doc in the folder and in the list of the place passes', async () => {
    const folder = await createFolder(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId });
    const { list } = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, folderId: folder.id });
    const inSpace = await newDoc();
    const inFolder = await newDoc({ kind: 'folder', id: folder.id });
    const inList = await newDoc({ kind: 'list', id: list.id });
    const agent = await grant({ root: { kind: 'folder', id: folder.id } });

    expect(await domainErrorOf(core.appendToDoc(agent.ctx, inSpace.id, { contentMd: 'Outside.' }, key()))).toEqual({ kind: 'not_found', resource: 'doc' });
    expect(await traces()).toEqual(NOTHING);

    await core.appendToDoc(agent.ctx, inFolder.id, { contentMd: 'In the folder.' }, key());
    await core.appendToDoc(agent.ctx, inList.id, { contentMd: 'In the list.' }, key());
    expect(await traces()).toEqual({ operations: 2, activities: 2, keys: 2, jobs: 2 });
  });

  it('[core:doc-append-enqueues] without docs:write in the connection it is forbidden naming the scope, writing nothing', async () => {
    const doc = await newDoc();
    const agent = await grant({ scopes: ['tasks:write'] });

    expect(await domainErrorOf(core.appendToDoc(agent.ctx, doc.id, { contentMd: 'No scope.' }, key()))).toEqual({ kind: 'forbidden', scope: 'docs:write' });
    expect(await traces()).toEqual({ operations: 0, activities: 0, keys: 0, jobs: 0 });
  });

  it('[core:doc-append-enqueues] the growth counts the projection and the pending ones: going past 1 MiB is too_big at contentMd, writing nothing', async () => {
    const doc = await newDoc({ kind: 'space', id: fx.spaceId }, 'a'.repeat(DOC_MAX_BYTES - 100));
    const agent = await grant();
    await core.appendToDoc(agent.ctx, doc.id, { contentMd: 'b'.repeat(60) }, key());

    expect(await domainErrorOf(core.appendToDoc(agent.ctx, doc.id, { contentMd: 'c'.repeat(41) }, key()))).toEqual({
      kind: 'validation',
      issues: [{ path: ['contentMd'], code: 'too_big' }],
    });
    expect(await traces()).toEqual({ operations: 1, activities: 1, keys: 1, jobs: 1 });
    await testDb.db.update(docOperations).set({ errorCode: 'too_big' }).where(eq(docOperations.docItemId, doc.id));
    await core.appendToDoc(agent.ctx, doc.id, { contentMd: 'c'.repeat(41) }, key());
  });

  it('[core:doc-append-enqueues] archived, deleted, other-workspace, nonexistent or in an archived location doc is not_found', async () => {
    const archived = await newDoc();
    const deleted = await newDoc();
    await testDb.db.update(items).set({ archivedAt: sql`now()` }).where(eq(items.id, archived.id));
    await testDb.db.update(items).set({ deletedAt: sql`now()` }).where(eq(items.id, deleted.id));
    const other = await createCoreFixture(testDb.db, 'Another workspace');
    const foreign = await newDoc({ kind: 'space', id: other.spaceId }, 'x', other.ctx);
    const folder = await createFolder(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId });
    const inArchivedFolder = await newDoc({ kind: 'folder', id: folder.id });
    await testDb.db.update(folders).set({ archivedAt: sql`now()` }).where(eq(folders.id, folder.id));
    const space = await testDb.db.insert(spaces).values({ workspaceId: fx.workspaceId, name: 'Space to be archived', position: 'b0' }).returning();
    const spaceId = space[0]?.id ?? '';
    const inArchivedSpace = await newDoc({ kind: 'space', id: spaceId });
    await testDb.db.update(spaces).set({ archivedAt: sql`now()` }).where(eq(spaces.id, spaceId));
    const agent = await grant();
    const append = (doc: string) => domainErrorOf(core.appendToDoc(agent.ctx, doc, { contentMd: 'x' }, key()));

    for (const doc of [archived.id, deleted.id, foreign.id, foreign.ref, randomUUID()]) expect(await append(doc)).toEqual({ kind: 'not_found', resource: 'doc' });
    expect(await append(inArchivedFolder.id)).toEqual({ kind: 'not_found', resource: 'doc' });
    expect(await append(inArchivedSpace.id)).toEqual({ kind: 'not_found', resource: 'doc' });
    expect(await append('TASK-1')).toEqual({ kind: 'validation', issues: [{ path: ['doc'], code: 'invalid_locator' }] });
    expect(await traces()).toEqual(NOTHING);
  });

  it('[core:doc-append-enqueues] the queue comes ready or opened on demand; without a queue the append fails before writing, and a start that fails is tried again', async () => {
    const doc = await newDoc();
    const agent = await grant();

    const withoutQueue = createCore(testDb.db);
    await expect(withoutQueue.appendToDoc(agent.ctx, doc.id, { contentMd: 'x' }, key())).rejects.toBeInstanceOf(MissingJobQueueError);
    expect(await traces()).toEqual(NOTHING);

    const boss = new PgBoss({ connectionString: testDb.connectionString, schema: QUEUE_SCHEMA, max: 2, supervise: false, schedule: false, migrate: false, createSchema: false });
    await boss.start();
    try {
      const ready = createCore(testDb.db, { jobQueue: createJobQueue(boss) });
      await ready.appendToDoc(agent.ctx, doc.id, { contentMd: 'With the queue ready.' }, key());
      expect(await traces()).toEqual({ operations: 1, activities: 1, keys: 1, jobs: 1 });
    } finally {
      await boss.stop({ graceful: false, close: true });
    }

    const unreachable = openCore('postgres://nobody:password@127.0.0.1:1/nothing');
    await expect(unreachable.core.appendToDoc(agent.ctx, doc.id, { contentMd: 'x' }, key())).rejects.toThrow();
    await expect(unreachable.core.appendToDoc(agent.ctx, doc.id, { contentMd: 'x' }, key())).rejects.toThrow();
    await unreachable.close();
  });
});

describe('[core:doc-agent-editing] the "Agent editing" notice in the reads', () => {
  async function operation(docId: string, actorId: string, fields: { createdSecondsAgo: number; appliedSecondsAgo?: number; errorCode?: string }) {
    const at = (seconds: number) => new Date(Date.now() - seconds * 1000);
    const row = await insertDocOperationRow(testDb.db, {
      workspaceId: fx.workspaceId,
      docItemId: docId,
      actorId,
      createdAt: at(fields.createdSecondsAgo),
      ...(fields.appliedSecondsAgo === undefined ? {} : { appliedAt: at(fields.appliedSecondsAgo) }),
      ...(fields.errorCode === undefined ? {} : { errorCode: fields.errorCode }),
    });
    return row.createdAt.toISOString();
  }

  it('[core:doc-agent-editing] counts the pending one and the one applied a short time ago, by the since of the oldest one that counts; the old one, the one with an error and the person one does not count', async () => {
    const doc = await newDoc();
    const quiet = await newDoc();
    const second = await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Another agent' });
    const window = AGENT_EDITING_WINDOW_SECONDS;

    await operation(doc.id, fx.agentActorId, { createdSecondsAgo: window * 10, appliedSecondsAgo: window * 5 });
    const recent = await operation(doc.id, fx.agentActorId, { createdSecondsAgo: 90, appliedSecondsAgo: 30 });
    await operation(doc.id, fx.agentActorId, { createdSecondsAgo: 10 });
    const pending = await operation(doc.id, second.id, { createdSecondsAgo: 100 });
    await operation(doc.id, second.id, { createdSecondsAgo: 200, errorCode: 'too_big' });
    await operation(doc.id, fx.actorId, { createdSecondsAgo: 300 });
    await operation(quiet.id, fx.agentActorId, { createdSecondsAgo: window * 3, appliedSecondsAgo: window * 2 });

    const expected = [
      { actorId: second.id, since: pending },
      { actorId: fx.agentActorId, since: recent },
    ];
    const opened = await core.getDoc(fx.ctx, doc.id);
    expect(opened.agentEditors).toEqual(expected);
    const listed = await core.listDocs(fx.ctx, {});
    expect(listed.items.find((item) => item.id === doc.id)?.agentEditors).toEqual(expected);
    expect(listed.items.find((item) => item.id === quiet.id)?.agentEditors).toEqual([]);
    expect((await core.getDoc(fx.ctx, quiet.id)).agentEditors).toEqual([]);
  });

  it('[core:doc-agent-editing] the agent append turns the notice on right away, and the empty list of one location does not break', async () => {
    const doc = await newDoc();
    const agent = await grant();
    expect((await core.getDoc(fx.ctx, doc.id)).agentEditors).toEqual([]);

    await core.appendToDoc(agent.ctx, doc.id, { contentMd: 'Writing.' }, key());

    expect((await core.getDoc(fx.ctx, doc.id)).agentEditors.map((editor) => editor.actorId)).toEqual([fx.agentActorId]);
    const folder = await createFolder(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId });
    expect(await core.listDocs(fx.ctx, { folderId: folder.id })).toEqual({ items: [], nextCursor: null });
  });
});
