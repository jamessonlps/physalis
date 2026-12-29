import { ImportRetryPayload, JOB_PAYLOAD_VERSION, type ImportErrorCode } from '@physalis/contracts';
import { docs, idempotencyKeys, importNotes, items, itemTags, tags, tasks } from '@physalis/db';
import {
  archiveTask,
  createCoreFixture,
  createImportJob,
  createImportNote,
  createSpace,
  domainErrorOf,
  grantAgentSession,
  openTestDb,
  sessionUsage,
  type AgentGrant,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, asc, count, eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { openCore, type OpenedCore } from '../../../create-core.ts';
import { retryImportNotes } from './import-retry.ts';
import { PersistenceError } from '../../../shared/persistence/index.ts';

let testDb: TestDb;
let opened: OpenedCore;
let core: ApiCore;
let fx: CoreFixture;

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
  fx = await createCoreFixture(testDb.db, 'Workspace for the retry');
  granted = undefined;
});

const key = () => `retry-${randomUUID()}`;
const VAULT = 'Vault';
const NOW = new Date();

let granted: AgentGrant | undefined;

async function grant(): Promise<AgentGrant> {
  granted ??= await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
  return granted;
}

async function job(vault = VAULT) {
  const agent = await grant();
  return { agent, job: await createImportJob(testDb.db, { workspaceId: fx.workspaceId, sessionId: agent.sessionId, agentActorId: fx.agentActorId, vault }) };
}

function failed(importId: string, input: Partial<typeof importNotes.$inferInsert> = {}) {
  return createImportNote(testDb.db, {
    workspaceId: fx.workspaceId,
    importJobId: importId,
    errorCode: 'quota_exhausted',
    rawContent: '# Text of the note',
    spaceId: fx.spaceId,
    ...input,
  });
}

function payload(importId: string, noteIds: string[], actorId: string = fx.actorId) {
  return ImportRetryPayload.parse({ version: JOB_PAYLOAD_VERSION, workspaceId: fx.workspaceId, importId, actorId, noteIds });
}

async function noteOf(noteId: string) {
  const [row] = await testDb.db.select().from(importNotes).where(eq(importNotes.id, noteId));
  return row;
}

async function queued() {
  const result = await testDb.db.execute(sql`select data from pgboss.job where name = 'import-retry' and data->>'workspaceId' = ${fx.workspaceId} order by created_on`);
  return result.rows.map((row) => ImportRetryPayload.parse(row['data']));
}

async function itemCount() {
  const [row] = await testDb.db.select({ total: count() }).from(items).where(eq(items.workspaceId, fx.workspaceId));
  return row?.total;
}

describe('[core:import-retry] the request to retry', () => {
  it('[core:import-retry] "all" enqueues the failed notes in one job, with the person who asked as actor; the imported ones do not count', async () => {
    const { job: current } = await job();
    const one = await failed(current.id);
    const two = await failed(current.id);
    const doc = await core.createDoc(fx.ctx, { title: 'Imported', location: { kind: 'space', id: fx.spaceId } }, key());
    await createImportNote(testDb.db, { workspaceId: fx.workspaceId, importJobId: current.id, status: 'imported', targetItemId: doc.response.id, errorCode: null });

    const result = await core.requestImportRetry(fx.ctx, { importId: current.id }, key());

    expect(result).toEqual({ response: { importId: current.id, queued: 2 }, replayed: false });
    const jobs = await queued();
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ workspaceId: fx.workspaceId, importId: current.id, actorId: fx.actorId, noteIds: [one.id, two.id] });
  });

  it('[core:import-retry] one note by the note id only (the job comes from it); the imported one and the job with no failures give queued 0 and enqueue nothing', async () => {
    const { job: current } = await job();
    const note = await failed(current.id);
    const doc = await core.createDoc(fx.ctx, { title: 'Imported', location: { kind: 'space', id: fx.spaceId } }, key());
    const imported = await createImportNote(testDb.db, { workspaceId: fx.workspaceId, importJobId: current.id, status: 'imported', targetItemId: doc.response.id, errorCode: null });

    expect((await core.requestImportRetry(fx.ctx, { noteId: imported.id }, key())).response).toEqual({ importId: current.id, queued: 0 });
    expect(await queued()).toEqual([]);
    expect((await core.requestImportRetry(fx.ctx, { noteId: note.id }, key())).response).toEqual({ importId: current.id, queued: 1 });
    expect(await queued()).toHaveLength(1);

    const empty = await job();
    await createImportNote(testDb.db, { workspaceId: fx.workspaceId, importJobId: empty.job.id, status: 'imported', targetItemId: doc.response.id, errorCode: null });
    expect((await core.requestImportRetry(fx.ctx, { importId: empty.job.id }, key())).response.queued).toBe(0);
    expect(await queued()).toHaveLength(1);
  });

  it('[core:import-retry] enqueues ceil(n / 100) jobs: 101 notes become two', async () => {
    const { job: current } = await job();
    await testDb.db.insert(importNotes).values(
      Array.from({ length: 101 }, (_, index) => ({
        workspaceId: fx.workspaceId,
        importJobId: current.id,
        vaultPath: `n/${String(index)}.md`,
        title: `Note ${String(index)}`,
        kind: 'doc' as const,
        status: 'failed' as const,
        errorCode: 'other',
      })),
    );

    const result = await core.requestImportRetry(fx.ctx, { importId: current.id }, key());

    expect(result.response.queued).toBe(101);
    expect((await queued()).map((entry) => entry.noteIds.length)).toEqual([100, 1]);
  });

  it('[core:import-retry] the same key returns the stored response without enqueuing again; another request with the key is conflict idempotency', async () => {
    const { job: current } = await job();
    await failed(current.id);
    const idempotencyKey = key();

    const first = await core.requestImportRetry(fx.ctx, { importId: current.id }, idempotencyKey);
    const again = await core.requestImportRetry(fx.ctx, { importId: current.id }, idempotencyKey);

    expect(again).toEqual({ response: first.response, replayed: true });
    expect(await queued()).toHaveLength(1);
    expect(await domainErrorOf(core.requestImportRetry(fx.ctx, { noteId: randomUUID() }, idempotencyKey))).toEqual({ kind: 'conflict', reason: 'idempotency' });
  });

  it('[core:import-retry] a nonexistent job or note, or one from another workspace, is not_found import; the agent is forbidden before the key; a request with neither job nor note is validation', async () => {
    const foreign = await createCoreFixture(testDb.db, 'Another workspace');
    const foreignAgent = await grantAgentSession(testDb.db, { ctx: foreign.ctx, agentActorId: foreign.agentActorId });
    const foreignJob = await createImportJob(testDb.db, { workspaceId: foreign.workspaceId, sessionId: foreignAgent.sessionId, agentActorId: foreign.agentActorId });
    const foreignNote = await createImportNote(testDb.db, { workspaceId: foreign.workspaceId, importJobId: foreignJob.id });
    const notFound = { kind: 'not_found', resource: 'import' };

    expect(await domainErrorOf(core.requestImportRetry(fx.ctx, { importId: randomUUID() }, key()))).toEqual(notFound);
    expect(await domainErrorOf(core.requestImportRetry(fx.ctx, { importId: foreignJob.id }, key()))).toEqual(notFound);
    expect(await domainErrorOf(core.requestImportRetry(fx.ctx, { noteId: randomUUID() }, key()))).toEqual(notFound);
    expect(await domainErrorOf(core.requestImportRetry(fx.ctx, { noteId: foreignNote.id }, key()))).toEqual(notFound);
    expect(await domainErrorOf(core.requestImportRetry(fx.ctx, {}, key()))).toEqual({ kind: 'validation', issues: [{ path: [], code: 'custom' }] });

    const agent = await grant();
    const agentKey = key();
    expect(await domainErrorOf(core.requestImportRetry(agent.ctx, { importId: foreignJob.id }, agentKey))).toEqual({ kind: 'forbidden' });
    expect(await testDb.db.select().from(idempotencyKeys).where(eq(idempotencyKeys.key, agentKey))).toEqual([]);
    expect(await queued()).toEqual([]);
  });
});

describe('[core:import-retry] the import-retry handler', () => {
  it('[core:import-retry] the note becomes a doc with the origin, the tags and the location; the raw content and the code disappear, attempts goes up, and the key belongs to the note and the attempt', async () => {
    const { job: current } = await job();
    const note = await failed(current.id, { vaultPath: 'Folder/Note.md', title: 'Note', tags: ['obsidian', 'Plan'], rawContent: '# Content' });

    const run = await retryImportNotes(testDb.db, payload(current.id, [note.id]), NOW);

    expect(run).toEqual({ imported: 1, failed: 0, linksResolved: 0 });
    const row = await noteOf(note.id);
    expect(row).toMatchObject({ status: 'imported', errorCode: null, rawContent: null, attempts: 1, spaceId: null, folderId: null, listId: null });
    const [item] = await testDb.db.select().from(items).where(eq(items.id, row?.targetItemId ?? ''));
    expect(item).toMatchObject({ type: 'doc', title: 'Note', source: 'obsidian', sourceAccount: VAULT, sourceExternalId: 'Folder/Note.md', authorActorId: fx.actorId });
    const [doc] = await testDb.db.select().from(docs).where(eq(docs.itemId, item?.id ?? ''));
    expect(doc).toMatchObject({ projectionMd: '# Content', spaceId: fx.spaceId });
    const applied = await testDb.db
      .select({ name: tags.name })
      .from(itemTags)
      .innerJoin(tags, and(eq(tags.workspaceId, itemTags.workspaceId), eq(tags.id, itemTags.tagId)))
      .where(eq(itemTags.itemId, item?.id ?? ''))
      .orderBy(asc(itemTags.position));
    expect(applied.map((tag) => tag.name)).toEqual(['obsidian', 'Plan']);
    const keys = await testDb.db.select({ key: idempotencyKeys.key, actorId: idempotencyKeys.actorId }).from(idempotencyKeys).where(and(eq(idempotencyKeys.workspaceId, fx.workspaceId), sql`${idempotencyKeys.key} like 'import-retry:%'`));
    expect(keys).toEqual([{ key: `import-retry:${note.id}:1`, actorId: fx.actorId }]);
  });

  it('[core:import-retry] the task that failed comes back as a task in the list, with the raw content in the description', async () => {
    const { job: current } = await job();
    const note = await failed(current.id, { kind: 'task', spaceId: null, listId: fx.listId, vaultPath: 'Task.md', rawContent: 'Do this' });

    await retryImportNotes(testDb.db, payload(current.id, [note.id]), NOW);

    const row = await noteOf(note.id);
    expect(row).toMatchObject({ status: 'imported', attempts: 1, listId: null });
    const [task] = await testDb.db.select({ description: tasks.descriptionMd, listId: tasks.listId, source: items.source }).from(tasks).innerJoin(items, eq(items.id, tasks.itemId)).where(eq(tasks.itemId, row?.targetItemId ?? ''));
    expect(task).toEqual({ description: 'Do this', listId: fx.listId, source: 'obsidian' });
  });

  it('[core:import-retry] each domain failure stores the curated code and adds one attempt; the raw content stays for the next one', async () => {
    const { job: current } = await job();
    const growsInNfc = 'क़'.repeat(349_525);
    const archivedSpace = await createSpace(testDb.db, { workspaceId: fx.workspaceId });
    await testDb.db.execute(sql`update spaces set archived_at = now() where id = ${archivedSpace.id}`);
    const stuck = await core.createDoc(fx.ctx, { title: 'Stuck', location: { kind: 'space', id: fx.spaceId }, source: { system: 'obsidian', account: VAULT, externalId: 'Stuck.md' } }, key());
    await archiveTask(testDb.db, stuck.response.id);
    const cases: [string, Partial<typeof importNotes.$inferInsert>, ImportErrorCode][] = [
      ['large', { rawContent: growsInNfc }, 'doc_too_large'],
      ['long', { kind: 'task', spaceId: null, listId: fx.listId, rawContent: 'x'.repeat(50_001) }, 'description_too_large'],
      ['place', { spaceId: archivedSpace.id }, 'location_not_found'],
      ['stuck', { vaultPath: 'Stuck.md' }, 'invalid_note'],
    ];
    const notes = await Promise.all(cases.map(([name, input]) => failed(current.id, { vaultPath: `${name}.md`, title: name, ...input })));

    const run = await retryImportNotes(testDb.db, payload(current.id, notes.map((note) => note.id)), NOW);

    expect(run).toEqual({ imported: 0, failed: 4, linksResolved: 0 });
    for (const [index, note] of notes.entries()) {
      const row = await noteOf(note.id);
      expect(row).toMatchObject({ status: 'failed', errorCode: cases[index]?.[2], attempts: 1, targetItemId: null });
      expect(row?.rawContent).not.toBeNull();
    }
    const again = await retryImportNotes(testDb.db, payload(current.id, [notes[0]?.id ?? '']), NOW);
    expect(again.failed).toBe(1);
    expect((await noteOf(notes[0]?.id ?? ''))?.attempts).toBe(2);
  });

  it('[core:import-retry] an actor that is not a person fails with retry_failed; a note with no raw content or no location fails again with the code it already had', async () => {
    const { job: current } = await job();
    const asAgent = await failed(current.id, { vaultPath: 'a.md' });
    const noContent = await failed(current.id, { vaultPath: 'b.md', rawContent: null, errorCode: 'doc_too_large' });
    const noPlace = await failed(current.id, { vaultPath: 'c.md', spaceId: null, errorCode: 'location_not_found' });
    const noList = await failed(current.id, { vaultPath: 'd.md', kind: 'task', spaceId: null, errorCode: 'unreadable' });

    await retryImportNotes(testDb.db, payload(current.id, [asAgent.id], fx.agentActorId), NOW);
    await retryImportNotes(testDb.db, payload(current.id, [noContent.id, noPlace.id, noList.id]), NOW);

    expect(await noteOf(asAgent.id)).toMatchObject({ errorCode: 'retry_failed', attempts: 1, status: 'failed' });
    expect(await noteOf(noContent.id)).toMatchObject({ errorCode: 'doc_too_large', attempts: 1 });
    expect(await noteOf(noPlace.id)).toMatchObject({ errorCode: 'location_not_found', attempts: 1 });
    expect(await noteOf(noList.id)).toMatchObject({ errorCode: 'unreadable', attempts: 1 });
    expect(await itemCount()).toBe(0);
  });

  it('[core:import-retry] the creation that had already happened becomes the note\'s target, with no new item and no quota debit', async () => {
    const { agent, job: current } = await job();
    const created = await core.createAgentDoc(agent.ctx, { title: 'Note', location: { kind: 'space', id: fx.spaceId }, source: { system: 'obsidian', account: VAULT, externalId: 'Note.md' } }, key());
    const note = await failed(current.id, { vaultPath: 'Note.md', title: 'Note' });
    const before = await sessionUsage(testDb.db, agent.sessionId);

    await retryImportNotes(testDb.db, payload(current.id, [note.id]), NOW);

    expect(await noteOf(note.id)).toMatchObject({ status: 'imported', targetItemId: created.response.id, attempts: 1, rawContent: null });
    expect(await itemCount()).toBe(1);
    expect(await sessionUsage(testDb.db, agent.sessionId)).toEqual(before);
  });

  it('[core:import-retry] two jobs on the same note at the same time end with one item only and the imported note once', async () => {
    const { job: current } = await job();
    const note = await failed(current.id, { vaultPath: 'Race.md' });

    const runs = await Promise.all([retryImportNotes(testDb.db, payload(current.id, [note.id]), NOW), retryImportNotes(testDb.db, payload(current.id, [note.id]), NOW)]);

    expect(runs.reduce((sum, run) => sum + run.imported, 0)).toBe(1);
    expect(await itemCount()).toBe(1);
    expect(await noteOf(note.id)).toMatchObject({ status: 'imported', attempts: 1 });
  });

  it('[core:import-retry] the already imported note, the one from another job and the one that does not exist are skipped; a nonexistent job does nothing', async () => {
    const { job: current } = await job();
    const { job: other } = await job();
    const doc = await core.createDoc(fx.ctx, { title: 'Already', location: { kind: 'space', id: fx.spaceId } }, key());
    const done = await createImportNote(testDb.db, { workspaceId: fx.workspaceId, importJobId: current.id, status: 'imported', targetItemId: doc.response.id, errorCode: null });
    const elsewhere = await failed(other.id);

    const run = await retryImportNotes(testDb.db, payload(current.id, [done.id, elsewhere.id, randomUUID()]), NOW);

    expect(run).toEqual({ imported: 0, failed: 0, linksResolved: 0 });
    expect(await noteOf(done.id)).toMatchObject({ attempts: 0, targetItemId: doc.response.id });
    expect(await noteOf(elsewhere.id)).toMatchObject({ attempts: 0, status: 'failed' });
    expect(await retryImportNotes(testDb.db, payload(randomUUID(), [elsewhere.id]), NOW)).toEqual({ imported: 0, failed: 0, linksResolved: 0 });
  });

  it('[core:import-retry] at the end, the job\'s links with no target that got a doc are resolved', async () => {
    const { job: current } = await job();
    const note = await failed(current.id, { vaultPath: 'Note.md', title: 'v1 plan' });
    const other = await failed(current.id, { vaultPath: 'Other.md', title: 'Other', errorCode: 'doc_too_large', rawContent: null });
    await testDb.db.execute(sql`insert into import_unresolved_links (workspace_id, import_job_id, from_note_id, target) values (${fx.workspaceId}, ${current.id}, ${other.id}, 'V1 plan')`);

    const run = await retryImportNotes(testDb.db, payload(current.id, [note.id]), NOW);

    expect(run.linksResolved).toBe(1);
    const resolved = await testDb.db.execute(sql`select resolved_item_id from import_unresolved_links where import_job_id = ${current.id}`);
    expect(resolved.rows[0]?.['resolved_item_id']).toBe((await noteOf(note.id))?.targetItemId);
  });

  it('[core:import-retry] an error that is not a domain error throws and the note stays as it was, for pg-boss to repeat', async () => {
    const { job: current } = await job();
    const note = await failed(current.id, { vaultPath: 'Break.md' });
    await testDb.db.execute(sql`create or replace function public.import_retry_boom() returns trigger language plpgsql as $$ begin raise exception 'test failure'; end $$`);
    await testDb.db.execute(sql`create trigger import_retry_boom before insert on docs for each row execute function public.import_retry_boom()`);
    try {
      await expect(retryImportNotes(testDb.db, payload(current.id, [note.id]), NOW)).rejects.toBeInstanceOf(PersistenceError);
    } finally {
      await testDb.db.execute(sql`drop trigger import_retry_boom on docs`);
      await testDb.db.execute(sql`drop function public.import_retry_boom()`);
    }
    expect(await noteOf(note.id)).toMatchObject({ status: 'failed', attempts: 0, errorCode: 'quota_exhausted' });
    expect(await itemCount()).toBe(0);
    expect((await retryImportNotes(testDb.db, payload(current.id, [note.id]), NOW)).imported).toBe(1);
  });

  it('[core:import-retry] the handler\'s context is the person in the payload and never an agent\'s: the item is theirs', async () => {
    const { job: current } = await job();
    const note = await failed(current.id, { vaultPath: 'Theirs.md' });
    await retryImportNotes(testDb.db, payload(current.id, [note.id]), NOW);
    const row = await noteOf(note.id);
    const [item] = await testDb.db.select({ author: items.authorActorId }).from(items).where(eq(items.id, row?.targetItemId ?? ''));
    expect(item?.author).toBe(fx.actorId);
  });
});
