import { IMPORT_JOB_LINKS_MAX, IMPORT_TOTAL_MAX } from '@physalis/contracts';
import { agentSessions, connections, idempotencyKeys, importJobs, importNotes, importUnresolvedLinks, items } from '@physalis/db';
import {
  archiveTask,
  createAgentActor,
  createCoreFixture,
  createFolder,
  createImportJob,
  createImportNote,
  createList,
  createSpace,
  domainErrorOf,
  endSession,
  grantAgentSession,
  openTestDb,
  revokeToken,
  sessionUsage,
  type AgentGrant,
  type AgentGrantInput,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, asc, count, eq, isNull, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';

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
  fx = await createCoreFixture(testDb.db, 'Workspace for the import');
});

const key = () => `import-${randomUUID()}`;
const VAULT = 'Vault';
const source = (path: string) => ({ system: 'obsidian', account: VAULT, externalId: path }) as const;
const space = (id: string = fx.spaceId) => ({ kind: 'space', id }) as const;

function grant(input: Partial<AgentGrantInput> = {}): Promise<AgentGrant> {
  return grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId, ...input });
}

async function begin(agent: AgentGrant, total = 5, vault = VAULT): Promise<string> {
  return (await core.beginImport(agent.ctx, { vault, total }, key())).response.importId;
}

async function importDoc(agent: AgentGrant, path: string, contentMd = '# Text') {
  return (await core.createAgentDoc(agent.ctx, { title: path, location: space(), contentMd, source: source(path), tags: ['obsidian'] }, key())).response;
}

async function importTask(agent: AgentGrant, path: string) {
  return (await core.createTask(agent.ctx, { listId: fx.listId, title: path, source: source(path) }, key())).response;
}

async function noteRows(importId: string) {
  return testDb.db.select().from(importNotes).where(eq(importNotes.importJobId, importId)).orderBy(asc(importNotes.createdAt), asc(importNotes.id));
}

async function linkRows(importId: string) {
  return testDb.db.select().from(importUnresolvedLinks).where(eq(importUnresolvedLinks.importJobId, importId)).orderBy(asc(importUnresolvedLinks.createdAt), asc(importUnresolvedLinks.id));
}

const failedNote = (importId: string, path: string, extra: Record<string, unknown> = {}) => ({
  importId,
  path,
  title: path,
  kind: 'doc' as const,
  status: 'failed' as const,
  errorCode: 'doc_too_large' as const,
  ...extra,
});

describe('[core:import-lifecycle] begin_import', () => {
  it('[core:import-lifecycle] opens the job with the session, the agent, the vault and the total; the same key returns the same job (replayed) without opening another', async () => {
    const agent = await grant();
    const idempotencyKey = key();

    const first = await core.beginImport(agent.ctx, { vault: '  Vault  ', total: 7 }, idempotencyKey);
    const again = await core.beginImport(agent.ctx, { vault: 'Vault', total: 7 }, idempotencyKey);

    expect(first.replayed).toBe(false);
    expect(again).toEqual({ response: first.response, replayed: true });
    const jobs = await testDb.db.select().from(importJobs).where(eq(importJobs.workspaceId, fx.workspaceId));
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ id: first.response.importId, sessionId: agent.sessionId, agentActorId: fx.agentActorId, vault: 'Vault', total: 7, finishedAt: null });
    expect(await domainErrorOf(core.beginImport(agent.ctx, { vault: 'Vault', total: 8 }, idempotencyKey))).toEqual({ kind: 'conflict', reason: 'idempotency' });
  });

  it('[core:import-lifecycle] a new work period opens a new job; the person is forbidden before the key; a revoked connection is forbidden', async () => {
    const agent = await grant();
    const first = await begin(agent);
    await endSession(core, fx.ctx, agent.sessionId);
    const second = await begin(agent);
    expect(second).not.toBe(first);
    const [job] = await testDb.db.select({ sessionId: importJobs.sessionId }).from(importJobs).where(eq(importJobs.id, second));
    expect(job?.sessionId).not.toBe(agent.sessionId);
    await testDb.db.update(connections).set({ revokedAt: new Date() }).where(eq(connections.id, agent.tokenId));
    expect(await domainErrorOf(core.beginImport(agent.ctx, { vault: VAULT, total: 1 }, key()))).toEqual({ kind: 'forbidden' });

    const personKey = key();
    expect(await domainErrorOf(core.beginImport(fx.ctx, { vault: VAULT, total: 1 }, personKey))).toEqual({ kind: 'forbidden' });
    const stored = await testDb.db.select().from(idempotencyKeys).where(and(eq(idempotencyKeys.workspaceId, fx.workspaceId), eq(idempotencyKeys.key, personKey)));
    expect(stored).toEqual([]);
  });

  it('[core:import-lifecycle] an expired connection is forbidden; beginning an import is not counted as an agent write', async () => {
    const agent = await grant();
    const later = new Date(Date.now() + 30 * 60_000);
    await testDb.db.update(connections).set({ expiresAt: new Date(Date.now() + 15 * 60_000) }).where(eq(connections.id, agent.tokenId));
    expect(await domainErrorOf(core.beginImport(agent.ctx, { vault: VAULT, total: 1 }, key(), later))).toEqual({ kind: 'forbidden' });
    await begin(agent);
    const usage = await sessionUsage(testDb.db, agent.sessionId);
    expect(Object.values(usage.used).every((used) => used === 0)).toBe(true);
  });
});

describe('[core:import-lifecycle] record_import_note: the imported note', () => {
  it('[core:import-lifecycle] records the note with the checked ref (doc and task), the tags and the unresolved links, without raw content; a repeat of the key returns the stored one', async () => {
    const agent = await grant();
    const importId = await begin(agent);
    const doc = await importDoc(agent, 'Folder/Note.md');
    const task = await importTask(agent, 'Folder/Task.md');

    const idempotencyKey = key();
    const note = { importId, path: 'Folder/Note.md', title: 'Note', kind: 'doc' as const, status: 'imported' as const, ref: doc.ref, tags: ['obsidian'], unresolvedLinks: ['Target A', 'Target B'] };
    const first = await core.recordImportNote(agent.ctx, note, idempotencyKey);
    const second = await core.recordImportNote(agent.ctx, { importId, path: 'Folder/Task.md', title: 'Task', kind: 'task', status: 'imported', ref: task.ref }, key());

    expect(first.replayed).toBe(false);
    expect(first.response).toMatchObject({ status: 'imported', unresolvedKept: 2 });
    expect(second.response).toMatchObject({ status: 'imported', unresolvedKept: 0 });
    expect(await core.recordImportNote(agent.ctx, note, idempotencyKey)).toEqual({ response: first.response, replayed: true });
    const rows = await noteRows(importId);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ id: first.response.noteId, vaultPath: 'Folder/Note.md', title: 'Note', kind: 'doc', status: 'imported', targetItemId: doc.id, tags: ['obsidian'], errorCode: null, rawContent: null, attempts: 0 });
    expect(rows[1]).toMatchObject({ kind: 'task', targetItemId: task.id });
    expect((await linkRows(importId)).map((link) => link.target)).toEqual(['Target A', 'Target B']);
  });

  it('[core:import-lifecycle] the imported note with the ref from another path or another vault is source_mismatch; a swapped type is kind_mismatch; with no origin it is source_mismatch', async () => {
    const agent = await grant();
    const importId = await begin(agent);
    const doc = await importDoc(agent, 'Note.md');
    const task = await importTask(agent, 'Task.md');
    const plain = (await core.createAgentDoc(agent.ctx, { title: 'No source', location: space() }, key())).response;
    const otherVault = (await core.createAgentDoc(agent.ctx, { title: 'Another vault', location: space(), source: { ...source('Note.md'), account: 'Another' } }, key())).response;
    const record = (extra: Record<string, unknown>) =>
      core.recordImportNote(agent.ctx, { importId, path: 'Note.md', title: 'Note', kind: 'doc', status: 'imported', ref: doc.ref, ...extra }, key());

    expect(await domainErrorOf(record({ path: 'Another.md' }))).toEqual({ kind: 'validation', issues: [{ path: ['ref'], code: 'source_mismatch' }] });
    expect(await domainErrorOf(record({ ref: plain.ref }))).toEqual({ kind: 'validation', issues: [{ path: ['ref'], code: 'source_mismatch' }] });
    expect(await domainErrorOf(record({ ref: otherVault.ref }))).toEqual({ kind: 'validation', issues: [{ path: ['ref'], code: 'source_mismatch' }] });
    expect(await domainErrorOf(record({ kind: 'task' }))).toEqual({ kind: 'validation', issues: [{ path: ['ref'], code: 'kind_mismatch' }] });
    expect(await domainErrorOf(core.recordImportNote(agent.ctx, { importId, path: 'Task.md', title: 'T', kind: 'doc', status: 'imported', ref: task.ref }, key()))).toEqual({
      kind: 'validation',
      issues: [{ path: ['ref'], code: 'kind_mismatch' }],
    });
    expect(await noteRows(importId)).toEqual([]);
  });

  it('[core:import-lifecycle] a nonexistent, deleted, archived or outside-the-token-root ref is the same not_found as the resource', async () => {
    const outsideList = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId });
    const person = await core.createDoc(fx.ctx, { title: 'Outside', location: { kind: 'list', id: outsideList.list.id }, source: source('Outside.md') }, key());
    const personTask = await core.createTask(fx.ctx, { listId: outsideList.list.id, title: 'Outside', source: source('OutsideT.md') }, key());
    const agent = await grant({ root: { kind: 'list', id: fx.listId } });
    const importId = await begin(agent);
    const mine = (await core.createTask(agent.ctx, { listId: fx.listId, title: 'Mine', source: source('Mine.md') }, key())).response;
    const archived = (await core.createTask(agent.ctx, { listId: fx.listId, title: 'Archived one', source: source('Archived one.md') }, key())).response;
    await archiveTask(testDb.db, archived.id);
    const deleted = (await core.createTask(agent.ctx, { listId: fx.listId, title: 'Deleted one', source: source('Deleted.md') }, key())).response;
    await testDb.db.update(items).set({ deletedAt: sql`now()` }).where(eq(items.id, deleted.id));
    const record = (path: string, kind: 'doc' | 'task', ref: string) => core.recordImportNote(agent.ctx, { importId, path, title: path, kind, status: 'imported', ref }, key());

    expect(await domainErrorOf(record('Outside.md', 'doc', person.response.ref))).toEqual({ kind: 'not_found', resource: 'doc' });
    expect(await domainErrorOf(record('OutsideT.md', 'task', personTask.response.ref))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(await domainErrorOf(record('Nothing.md', 'doc', 'DOC-999'))).toEqual({ kind: 'not_found', resource: 'doc' });
    expect(await domainErrorOf(record('Archived one.md', 'task', archived.ref))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(await domainErrorOf(record('Deleted.md', 'task', deleted.ref))).toEqual({ kind: 'not_found', resource: 'task' });
    expect((await record('Mine.md', 'task', mine.ref)).response.status).toBe('imported');
  });

  it('[core:import-lifecycle] the item in a local_only space is invisible to the imported note\'s record (not_found)', async () => {
    const hidden = await createSpace(testDb.db, { workspaceId: fx.workspaceId });
    const doc = await core.createDoc(fx.ctx, { title: 'Hidden one', location: space(hidden.id), source: source('Hidden one.md') }, key());
    await testDb.db.execute(sql`update spaces set ai_policy = 'local_only' where id = ${hidden.id}`);
    const agent = await grant();
    const importId = await begin(agent);
    expect(await domainErrorOf(core.recordImportNote(agent.ctx, { importId, path: 'Hidden one.md', title: 'E', kind: 'doc', status: 'imported', ref: doc.response.ref }, key()))).toEqual({ kind: 'not_found', resource: 'doc' });
  });
});

describe('[core:import-lifecycle] record_import_note: the failed note', () => {
  it('[core:import-lifecycle] stores the code, the raw content, the requested place and the tags; the failed one is overwritten and attempts does not change', async () => {
    const folder = await createFolder(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId });
    const agent = await grant();
    const importId = await begin(agent);

    const first = await core.recordImportNote(
      agent.ctx,
      failedNote(importId, 'Large.md', { rawContent: '# raw content', location: space(), tags: ['a'], unresolvedLinks: ['X', 'Y'] }),
      key(),
    );
    expect(first.response).toMatchObject({ status: 'failed', unresolvedKept: 2 });
    const [row] = await noteRows(importId);
    expect(row).toMatchObject({ status: 'failed', errorCode: 'doc_too_large', rawContent: '# raw content', spaceId: fx.spaceId, folderId: null, listId: null, tags: ['a'], targetItemId: null, attempts: 0 });
    await testDb.db.update(importNotes).set({ attempts: 2 }).where(eq(importNotes.id, first.response.noteId));

    const second = await core.recordImportNote(
      agent.ctx,
      failedNote(importId, 'Large.md', { title: 'Brand new title', errorCode: 'quota_exhausted', rawContent: '# other', location: { kind: 'folder', id: folder.id }, tags: ['b'], unresolvedLinks: ['Z'] }),
      key(),
    );

    expect(second.replayed).toBe(false);
    expect(second.response.noteId).toBe(first.response.noteId);
    const rows = await noteRows(importId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ title: 'Brand new title', errorCode: 'quota_exhausted', rawContent: '# other', spaceId: null, folderId: folder.id, tags: ['b'], attempts: 2 });
    expect((await linkRows(importId)).map((link) => link.target)).toEqual(['Z']);
  });

  it('[core:import-lifecycle] the failed task keeps the list; without a place or raw content the columns stay null', async () => {
    const agent = await grant();
    const importId = await begin(agent);
    await core.recordImportNote(agent.ctx, failedNote(importId, 'T.md', { kind: 'task', location: { kind: 'list', id: fx.listId }, rawContent: 'text' }), key());
    await core.recordImportNote(agent.ctx, failedNote(importId, 'Without.md', { errorCode: 'unreadable' }), key());
    const [task, bare] = await noteRows(importId);
    expect(task).toMatchObject({ kind: 'task', listId: fx.listId, spaceId: null, rawContent: 'text' });
    expect(bare).toMatchObject({ errorCode: 'unreadable', rawContent: null, spaceId: null, folderId: null, listId: null });
  });

  it('[core:import-lifecycle] the requested place that does not exist or is outside the places is not_found of the resource; local_only is forbidden', async () => {
    const outside = await createSpace(testDb.db, { workspaceId: fx.workspaceId });
    const hidden = await createSpace(testDb.db, { workspaceId: fx.workspaceId });
    await testDb.db.execute(sql`update spaces set ai_policy = 'local_only' where id = ${hidden.id}`);
    const agent = await grant({ root: { kind: 'space', id: fx.spaceId } });
    const importId = await begin(agent);
    const missing = randomUUID();
    const record = (location: unknown) => core.recordImportNote(agent.ctx, failedNote(importId, 'N.md', { location }), key());

    expect(await domainErrorOf(record({ kind: 'space', id: missing }))).toEqual({ kind: 'not_found', resource: 'space' });
    expect(await domainErrorOf(record({ kind: 'folder', id: missing }))).toEqual({ kind: 'not_found', resource: 'folder' });
    expect(await domainErrorOf(record({ kind: 'list', id: missing }))).toEqual({ kind: 'not_found', resource: 'list' });
    expect(await domainErrorOf(record({ kind: 'space', id: outside.id }))).toEqual({ kind: 'not_found', resource: 'space' });
    expect(await domainErrorOf(record({ kind: 'space', id: hidden.id }))).toEqual({ kind: 'not_found', resource: 'space' });
    expect(await noteRows(importId)).toEqual([]);

    const wide = await grant();
    const wideImport = await begin(wide);
    expect(await domainErrorOf(core.recordImportNote(wide.ctx, failedNote(wideImport, 'N.md', { location: { kind: 'space', id: hidden.id } }), key()))).toEqual({ kind: 'forbidden' });
    expect(await noteRows(wideImport)).toEqual([]);
  });

  it('[core:import-lifecycle] the imported note does not change: recording it again, even as a failure, returns the recorded one (replayed)', async () => {
    const agent = await grant();
    const importId = await begin(agent);
    const doc = await importDoc(agent, 'Note.md');
    const imported = await core.recordImportNote(agent.ctx, { importId, path: 'Note.md', title: 'Note', kind: 'doc', status: 'imported', ref: doc.ref, unresolvedLinks: ['L'] }, key());

    const again = await core.recordImportNote(agent.ctx, failedNote(importId, 'Note.md', { rawContent: 'x' }), key());

    expect(again).toEqual({ response: { noteId: imported.response.noteId, status: 'imported', unresolvedKept: 1 }, replayed: true });
    const [row] = await noteRows(importId);
    expect(row).toMatchObject({ status: 'imported', targetItemId: doc.id, errorCode: null, rawContent: null });
  });

  it('[core:import-lifecycle] unresolved links are kept up to 1000 per job; the rest is not stored and unresolvedKept says how many were kept', async () => {
    const agent = await grant();
    const importId = await begin(agent, 60);
    const links = (from: number, total: number) => Array.from({ length: total }, (_, index) => `Target ${String(from + index)}`);
    for (let index = 0; index < IMPORT_JOB_LINKS_MAX / 20; index += 1) {
      const result = await core.recordImportNote(agent.ctx, failedNote(importId, `n${String(index)}.md`, { unresolvedLinks: links(index * 20, 20) }), key());
      expect(result.response.unresolvedKept).toBe(20);
    }
    const over = await core.recordImportNote(agent.ctx, failedNote(importId, 'extra.md', { unresolvedLinks: links(0, 5) }), key());
    expect(over.response.unresolvedKept).toBe(0);
    const rewrite = await core.recordImportNote(agent.ctx, failedNote(importId, 'n0.md', { unresolvedLinks: links(0, 3) }), key());
    expect(rewrite.response.unresolvedKept).toBe(3);
    expect(await linkRows(importId)).toHaveLength(IMPORT_JOB_LINKS_MAX - 17);
  });

  it('[core:import-lifecycle] two writes of the same note at the same time, with different keys, leave a single note', async () => {
    const agent = await grant();
    const importId = await begin(agent);
    const results = await Promise.all([
      core.recordImportNote(agent.ctx, failedNote(importId, 'Race.md', { errorCode: 'other' }), key()),
      core.recordImportNote(agent.ctx, failedNote(importId, 'Race.md', { errorCode: 'unreadable' }), key()),
      core.recordImportNote(agent.ctx, failedNote(importId, 'Race.md', { errorCode: 'invalid_note' }), key()),
    ]);
    expect(new Set(results.map((result) => result.response.noteId)).size).toBe(1);
    expect(await noteRows(importId)).toHaveLength(1);
  });
});

describe('[core:import-lifecycle] the job and the session', () => {
  it('[core:import-lifecycle] a job from another agent, from another workspace or nonexistent is not_found import; the person and the missing session are forbidden', async () => {
    const agent = await grant();
    const importId = await begin(agent);
    const otherAgent = await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: `Another ${randomUUID()}` });
    const other = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: otherAgent.id });
    const foreign = await createCoreFixture(testDb.db, 'Another workspace');
    const foreignAgent = await grantAgentSession(testDb.db, { ctx: foreign.ctx, agentActorId: foreign.agentActorId });
    const foreignImport = await begin(foreignAgent);
    const note = (id: string) => failedNote(id, 'N.md');

    const notFound = { kind: 'not_found', resource: 'import' };
    expect(await domainErrorOf(core.recordImportNote(other.ctx, note(importId), key()))).toEqual(notFound);
    expect(await domainErrorOf(core.recordImportNote(agent.ctx, note(foreignImport), key()))).toEqual(notFound);
    expect(await domainErrorOf(core.recordImportNote(agent.ctx, note(randomUUID()), key()))).toEqual(notFound);
    expect(await domainErrorOf(core.finishImport(other.ctx, { importId }, key()))).toEqual(notFound);
    expect(await domainErrorOf(core.finishImport(agent.ctx, { importId: foreignImport }, key()))).toEqual(notFound);
    expect(await domainErrorOf(core.recordImportNote(fx.ctx, note(importId), key()))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.finishImport(fx.ctx, { importId }, key()))).toEqual({ kind: 'forbidden' });
    expect(await noteRows(importId)).toEqual([]);
  });

  it('[core:import-lifecycle] a closed job or one whose work period has ended is validation import_finished at importId', async () => {
    const agent = await grant();
    const closed = await begin(agent);
    await core.finishImport(agent.ctx, { importId: closed }, key());
    const finished = { kind: 'validation', issues: [{ path: ['importId'], code: 'import_finished' }] };
    expect(await domainErrorOf(core.recordImportNote(agent.ctx, failedNote(closed, 'N.md'), key()))).toEqual(finished);

    const open = await begin(agent);
    await endSession(core, fx.ctx, agent.sessionId);
    const next = await grant();
    expect(await domainErrorOf(core.recordImportNote(next.ctx, failedNote(open, 'N.md'), key()))).toEqual(finished);
    expect(await noteRows(open)).toEqual([]);
  });

  it('[core:import-lifecycle] the job holds up to 5000 notes: a new note with a full job is import_full at importId and nothing is written; one that already exists is still rewritable', async () => {
    const agent = await grant();
    const importId = await begin(agent, IMPORT_TOTAL_MAX);
    await core.recordImportNote(agent.ctx, failedNote(importId, 'Existing.md'), key());
    const rows = Array.from({ length: IMPORT_TOTAL_MAX - 1 }, (_, index) => ({
      workspaceId: fx.workspaceId,
      importJobId: importId,
      vaultPath: `Batch/${String(index)}.md`,
      title: `Batch ${String(index)}`,
      kind: 'doc' as const,
      status: 'failed' as const,
      errorCode: 'doc_too_large' as const,
    }));
    for (let from = 0; from < rows.length; from += 1000) await testDb.db.insert(importNotes).values(rows.slice(from, from + 1000));
    expect(await noteRows(importId)).toHaveLength(IMPORT_TOTAL_MAX);

    const full = { kind: 'validation', issues: [{ path: ['importId'], code: 'import_full' }] };
    expect(await domainErrorOf(core.recordImportNote(agent.ctx, failedNote(importId, 'One-more.md'), key()))).toEqual(full);
    expect(await noteRows(importId)).toHaveLength(IMPORT_TOTAL_MAX);

    const rewritten = await core.recordImportNote(agent.ctx, failedNote(importId, 'Existing.md', { errorCode: 'unreadable' }), key());
    expect(rewritten.response.status).toBe('failed');
    expect((await core.getLatestImport(fx.ctx)).job?.notes).toHaveLength(IMPORT_TOTAL_MAX);
  });

  it('[core:import-lifecycle] a revoked or expired token loses the three tools (forbidden), even with an active session', async () => {
    const agent = await grant();
    const importId = await begin(agent);
    await revokeToken(core, fx.ctx, agent.tokenId);
    expect(await domainErrorOf(core.beginImport(agent.ctx, { vault: VAULT, total: 1 }, key()))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.recordImportNote(agent.ctx, failedNote(importId, 'N.md'), key()))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.finishImport(agent.ctx, { importId }, key()))).toEqual({ kind: 'forbidden' });
    expect(await noteRows(importId)).toEqual([]);
  });

  it('[core:import-lifecycle] the three tools with no token in the context are forbidden', async () => {
    const agent = await grant();
    const importId = await begin(agent);
    const bare = { workspaceId: fx.workspaceId, actorId: fx.agentActorId };
    expect(await domainErrorOf(core.beginImport(bare, { vault: VAULT, total: 1 }, key()))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.recordImportNote(bare, failedNote(importId, 'N.md'), key()))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.finishImport(bare, { importId }, key()))).toEqual({ kind: 'forbidden' });
  });
});

describe('[core:import-lifecycle] finish_import', () => {
  it('[core:import-lifecycle] closes the job once, counts the notes and the links, resolves those that have a target and returns the same counts when closed again', async () => {
    const agent = await grant();
    const importId = await begin(agent, 3);
    const target = await core.createDoc(fx.ctx, { title: 'v1 plan', location: space() }, key());
    const doc = await importDoc(agent, 'Note.md');
    await core.recordImportNote(agent.ctx, { importId, path: 'Note.md', title: 'Note', kind: 'doc', status: 'imported', ref: doc.ref, unresolvedLinks: ['V1 plan|the plan', 'Does not exist', 'v1 plan#Section'] }, key());
    await core.recordImportNote(agent.ctx, failedNote(importId, 'Failure.md', { unresolvedLinks: ['Repeated'] }), key());
    await core.createDoc(fx.ctx, { title: 'Repeated', location: space() }, key());
    await core.createDoc(fx.ctx, { title: 'repeated', location: space() }, key());

    const idempotencyKey = key();
    const first = await core.finishImport(agent.ctx, { importId }, idempotencyKey);

    expect(first.replayed).toBe(false);
    expect(first.response).toMatchObject({ importId, imported: 1, failed: 1, unresolvedLinks: 2 });
    const [job] = await testDb.db.select().from(importJobs).where(eq(importJobs.id, importId));
    expect(job?.finishedAt).toBeInstanceOf(Date);
    expect(first.response.finishedAt).toBe(job?.finishedAt?.toISOString());
    const links = await linkRows(importId);
    const resolved = links.filter((link) => link.resolvedItemId !== null);
    expect(resolved.map((link) => [link.target, link.resolvedItemId])).toEqual([
      ['V1 plan|the plan', target.response.id],
      ['v1 plan#Section', target.response.id],
    ]);
    expect(resolved.every((link) => link.resolvedAt instanceof Date && link.suggestionItemId === null)).toBe(true);
    expect(links.filter((link) => link.resolvedItemId === null).map((link) => link.target).sort()).toEqual(['Does not exist', 'Repeated']);

    expect(await core.finishImport(agent.ctx, { importId }, idempotencyKey)).toEqual({ response: first.response, replayed: true });
    const second = await core.finishImport(agent.ctx, { importId }, key());
    expect(second.replayed).toBe(false);
    expect(second.response).toEqual(first.response);
    const [after] = await testDb.db.select().from(importJobs).where(eq(importJobs.id, importId));
    expect(after?.finishedAt).toEqual(job?.finishedAt);
  });

  it('[core:import-lifecycle] the link with only an alias or a section (an empty target after removing them) never resolves, and the closing goes on', async () => {
    const agent = await grant();
    const importId = await begin(agent);
    await core.recordImportNote(agent.ctx, failedNote(importId, 'N.md', { unresolvedLinks: ['|only the alias', '#only the section'] }), key());
    const result = await core.finishImport(agent.ctx, { importId }, key());
    expect(result.response).toMatchObject({ failed: 1, unresolvedLinks: 2 });
  });

  it('[core:import-lifecycle] a job with no notes closes with everything at zero', async () => {
    const agent = await grant();
    const importId = await begin(agent, 0);
    const result = await core.finishImport(agent.ctx, { importId }, key());
    expect(result.response).toMatchObject({ imported: 0, failed: 0, unresolvedLinks: 0 });
  });

  it('[core:import-lifecycle] the resolved links of an archived or deleted note: the deleted doc is not a target', async () => {
    const agent = await grant();
    const importId = await begin(agent);
    const gone = await core.createDoc(fx.ctx, { title: 'Deleted', location: space() }, key());
    await testDb.db.update(items).set({ deletedAt: sql`now()` }).where(eq(items.id, gone.response.id));
    await core.recordImportNote(agent.ctx, failedNote(importId, 'N.md', { unresolvedLinks: ['Deleted'] }), key());
    const result = await core.finishImport(agent.ctx, { importId }, key());
    expect(result.response.unresolvedLinks).toBe(1);
    expect((await linkRows(importId))[0]?.resolvedItemId).toBeNull();
  });
});

describe('[core:import-read] getLatestImport', () => {
  it('[core:import-read] returns the most recent job with the notes, today\'s location, the tags and only the links with no target; never the raw content', async () => {
    const agent = await grant();
    const old = await begin(agent, 1, 'Old');
    await core.finishImport(agent.ctx, { importId: old }, key());
    const importId = await begin(agent, 4);
    const target = await core.createDoc(fx.ctx, { title: 'Destination', location: space() }, key());
    const doc = await importDoc(agent, 'Note.md');
    const task = await importTask(agent, 'Task.md');
    await core.recordImportNote(agent.ctx, { importId, path: 'Note.md', title: 'Note', kind: 'doc', status: 'imported', ref: doc.ref, tags: ['obsidian', 'x'], unresolvedLinks: ['Destination', 'No destination'] }, key());
    await core.recordImportNote(agent.ctx, { importId, path: 'Task.md', title: 'Task', kind: 'task', status: 'imported', ref: task.ref, unresolvedLinks: ['Another without'] }, key());
    const failed = await core.recordImportNote(
      agent.ctx,
      failedNote(importId, 'Large.md', { rawContent: 'SECRET-OF-THE-CONTENT', location: { kind: 'list', id: fx.listId }, tags: ['t'] }),
      key(),
    );
    await testDb.db.update(importNotes).set({ attempts: 3 }).where(eq(importNotes.id, failed.response.noteId));
    await core.finishImport(agent.ctx, { importId }, key());

    const { job } = await core.getLatestImport(fx.ctx);

    expect(JSON.stringify(job)).not.toContain('SECRET-OF-THE-CONTENT');
    expect(job).toMatchObject({ id: importId, vault: VAULT, sessionId: agent.sessionId, sessionName: 'Test connection', agent: { id: fx.agentActorId }, total: 4 });
    expect(job?.finishedAt).not.toBeNull();
    expect(job?.notes.map((note) => ({ ...note, id: undefined }))).toEqual([
      { id: undefined, title: 'Note', vaultPath: 'Note.md', kind: 'doc', status: 'imported', targetRef: doc.ref, location: { kind: 'space', id: fx.spaceId }, tags: ['obsidian', 'x'], unresolvedLinkCount: 1, errorCode: null, attempts: 0 },
      { id: undefined, title: 'Task', vaultPath: 'Task.md', kind: 'task', status: 'imported', targetRef: task.ref, location: { kind: 'list', id: fx.listId }, tags: [], unresolvedLinkCount: 1, errorCode: null, attempts: 0 },
      { id: undefined, title: 'Large.md', vaultPath: 'Large.md', kind: 'doc', status: 'failed', targetRef: null, location: { kind: 'list', id: fx.listId }, tags: ['t'], unresolvedLinkCount: 0, errorCode: 'doc_too_large', attempts: 3 },
    ]);
    expect(job?.notes[2]?.id).toBe(failed.response.noteId);
    expect(job?.unresolvedLinks.map((link) => link.target).sort()).toEqual(['Another without', 'No destination']);
    expect(target.response.id).toBeTruthy();
  });

  it('[core:import-read] today\'s location follows the item: the doc moved through the API shows the new location', async () => {
    const agent = await grant();
    const importId = await begin(agent);
    const doc = await importDoc(agent, 'Note.md');
    await core.recordImportNote(agent.ctx, { importId, path: 'Note.md', title: 'Note', kind: 'doc', status: 'imported', ref: doc.ref }, key());
    const folder = await createFolder(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId });
    await testDb.db.execute(sql`update docs set space_id = null, folder_id = ${folder.id} where item_id = ${doc.id}`);

    const { job } = await core.getLatestImport(fx.ctx);

    expect(job?.notes[0]?.location).toEqual({ kind: 'folder', id: folder.id });
  });

  it('[core:import-read] the job that the agent never closed appears as finished when its work period ends or expires; open and within the idle time, not', async () => {
    const agent = await grant();
    await begin(agent);
    expect((await core.getLatestImport(fx.ctx)).job?.finishedAt).toBeNull();

    const [session] = await testDb.db.select().from(agentSessions).where(eq(agentSessions.id, agent.sessionId));
    const after = new Date((session?.expiresAt.getTime() ?? 0) + 60_000);
    expect((await core.getLatestImport(fx.ctx, after)).job?.finishedAt).toBe(session?.expiresAt.toISOString());

    await endSession(core, fx.ctx, agent.sessionId);
    const [row] = await testDb.db.select().from(agentSessions).where(eq(agentSessions.id, agent.sessionId));
    expect((await core.getLatestImport(fx.ctx)).job?.finishedAt).toBe(row?.endedAt?.toISOString());
  });

  it('[core:import-read] with no job in the workspace it returns a null job; the job from another workspace does not appear; the agent is forbidden', async () => {
    expect(await core.getLatestImport(fx.ctx)).toEqual({ job: null });
    const foreign = await createCoreFixture(testDb.db, 'Another workspace');
    const foreignAgent = await grantAgentSession(testDb.db, { ctx: foreign.ctx, agentActorId: foreign.agentActorId });
    await begin(foreignAgent);
    expect(await core.getLatestImport(fx.ctx)).toEqual({ job: null });
    expect((await core.getLatestImport(foreign.ctx)).job).not.toBeNull();
    const agent = await grant();
    expect(await domainErrorOf(core.getLatestImport(agent.ctx))).toEqual({ kind: 'forbidden' });
  });

  it('[core:import-read] the most recent is the one with the newest start, even if the other was created earlier in the database; the note with an old code appears as other', async () => {
    const agent = await grant();
    const first = await createImportJob(testDb.db, { workspaceId: fx.workspaceId, sessionId: agent.sessionId, agentActorId: fx.agentActorId, vault: 'A' });
    const second = await createImportJob(testDb.db, { workspaceId: fx.workspaceId, sessionId: agent.sessionId, agentActorId: fx.agentActorId, vault: 'B' });
    await testDb.db.update(importJobs).set({ startedAt: sql`now() + interval '1 hour'` }).where(eq(importJobs.id, first.id));
    await testDb.db.update(importJobs).set({ startedAt: sql`now() - interval '1 hour'` }).where(eq(importJobs.id, second.id));
    const legacy = await createImportNote(testDb.db, { workspaceId: fx.workspaceId, importJobId: second.id });

    const { job } = await core.getLatestImport(fx.ctx);

    expect(job?.id).toBe(first.id);
    expect(job?.notes).toEqual([]);
    await testDb.db.update(importJobs).set({ startedAt: sql`now() + interval '2 hours'` }).where(eq(importJobs.id, second.id));
    expect((await core.getLatestImport(fx.ctx)).job?.notes).toEqual([expect.objectContaining({ id: legacy.id, errorCode: 'other', status: 'failed' })]);
    const [count_] = await testDb.db.select({ total: count() }).from(importNotes).where(and(eq(importNotes.workspaceId, fx.workspaceId), isNull(importNotes.targetItemId)));
    expect(count_?.total).toBe(1);
  });
});
