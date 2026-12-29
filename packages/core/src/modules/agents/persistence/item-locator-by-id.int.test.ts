import { DocLocation } from '@physalis/contracts';
import { attachments, items, mcpUploadTickets } from '@physalis/db';
import {
  archiveTask,
  createAgentActor,
  createChatConversation,
  createCoreFixture,
  createList,
  createTaskViaCore,
  domainErrorOf,
  grantAgentSession,
  insertFileRow,
  openTestDb,
  sessionUsage,
  waitFor,
  waitingSessions,
  type AgentGrant,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';
import { agentAttachFileOutcome, agentBeginUpload, agentUploadAttachmentOutcome } from './attachment-writes.ts';
import type { ObjectStorage } from '../../files/index.ts';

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
  fx = await createCoreFixture(testDb.db, 'Workspace for the locator by id');
});

const key = () => randomUUID();
let fileSeq = 5000;

function memoryStorage(): ObjectStorage {
  const sizes = new Map<string, number>();
  return {
    put: async (storageKey, body) => {
      let size = 0;
      for await (const chunk of body) size += chunk.length;
      sizes.set(storageKey, size);
    },
    head: (storageKey) => Promise.resolve(sizes.get(storageKey) ?? null),
    get: () => Promise.reject(new Error('the test does not read objects')),
    remove: (storageKey) => {
      sizes.delete(storageKey);
      return Promise.resolve();
    },
  };
}

async function agentFile(name = 'file.pdf', authorActorId: string = fx.agentActorId) {
  const { item } = await insertFileRow(testDb.db, {
    workspaceId: fx.workspaceId,
    authorActorId,
    title: name,
    ref: `FILE-${String(++fileSeq)}`,
    state: 'available',
    availableAt: new Date(),
    sizeBytes: 64,
    sha256: 'a'.repeat(64),
  });
  return item;
}

const task = (title: string, listId = fx.listId) => createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId, title });
const inList = (id: string = fx.listId) => DocLocation.parse({ kind: 'list', id });
const doc = async (title: string, location: DocLocation = inList()) => (await core.createDoc(fx.ctx, { title, location, contentMd: 'x' }, key())).response;
const grant = (): Promise<AgentGrant> => grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
async function listGrant(): Promise<AgentGrant> {
  const agent = await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Agent of the list' });
  return grantAgentSession(testDb.db, {
    ctx: fx.ctx,
    agentActorId: agent.id,
    root: { kind: 'list', id: fx.listId },
  });
}

const attachedTo = async (ownerId: string, fileId: string) =>
  (await testDb.db.select({ id: attachments.id }).from(attachments).where(and(eq(attachments.ownerItemId, ownerId), eq(attachments.fileItemId, fileId), sql`${attachments.deletedAt} is null`))).length;

describe('[core:item-locator-by-id] attach_file, detach_file, upload_attachment and begin_upload by id', () => {
  it('[core:item-locator-by-id] attach_file and detach_file with the id of a task and of a doc (and the file by id) do what the ref does, with the same answer', async () => {
    const [target, page] = [await task('Target by id'), await doc('Doc by id')];
    const [byRef, byId] = [await agentFile('by-ref.pdf'), await agentFile('by-id.pdf')];
    const agent = await grant();

    const fromRef = await core.agentAttachFile(agent.ctx, { ref: target.ref, fileRef: byRef.ref }, key());
    const fromId = await core.agentAttachFile(agent.ctx, { ref: target.id, fileRef: byId.id }, key());
    expect(fromRef.response).toMatchObject({ ownerId: target.id, ownerRef: target.ref, attachment: { file: { id: byRef.id, ref: byRef.ref } } });
    expect(fromId.response).toMatchObject({ ownerId: target.id, ownerRef: target.ref, attachment: { file: { id: byId.id, ref: byId.ref } } });

    const onDoc = await core.agentAttachFile(agent.ctx, { ref: page.id.toUpperCase(), fileRef: byRef.id.toUpperCase() }, key());
    expect(onDoc.response).toMatchObject({ ownerId: page.id, ownerRef: page.ref, attachment: { file: { id: byRef.id } } });
    expect(await attachedTo(page.id, byRef.id)).toBe(1);

    const detachedFromDoc = await core.agentDetachFile(agent.ctx, { ref: page.id, attachmentId: onDoc.response.attachment.id }, key());
    expect(detachedFromDoc.response).toEqual({ ownerId: page.id, ownerRef: page.ref, attachmentId: onDoc.response.attachment.id });
    const detachedFromTask = await core.agentDetachFile(agent.ctx, { ref: target.id, attachmentId: fromId.response.attachment.id }, key());
    expect(detachedFromTask.response).toMatchObject({ ownerId: target.id, ownerRef: target.ref });
    expect(await attachedTo(page.id, byRef.id)).toBe(0);
    expect(await attachedTo(target.id, byId.id)).toBe(0);
    expect((await sessionUsage(testDb.db, agent.sessionId)).used.update_task).toBe(5);
  });

  it('[core:item-locator-by-id] the duplicate, the unreachable file and the id that is not a file keep their own answers when the file comes by id', async () => {
    const target = await task('Target of the file by id');
    const file = await agentFile();
    const other = await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Another agent' });
    const { item: foreign } = await insertFileRow(testDb.db, { workspaceId: fx.workspaceId, authorActorId: other.id, title: 'from-other.txt', ref: `FILE-${String(++fileSeq)}`, state: 'available', availableAt: new Date(), sizeBytes: 4, sha256: 'b'.repeat(64) });
    const agent = await grant();

    await core.agentAttachFile(agent.ctx, { ref: target.id, fileRef: file.id }, key());
    expect(await domainErrorOf(core.agentAttachFile(agent.ctx, { ref: target.id, fileRef: file.id }, key()))).toEqual({
      kind: 'validation',
      issues: [{ path: ['fileRef'], code: 'file_already_attached' }],
    });
    for (const fileRef of [foreign.id, target.id, randomUUID()]) {
      expect(await domainErrorOf(core.agentAttachFile(agent.ctx, { ref: target.ref, fileRef }, key())), fileRef).toEqual({ kind: 'not_found', resource: 'file' });
    }
  });

  it('[core:item-locator-by-id] upload_attachment and begin_upload with the id of a task and of a doc attach and mint the ticket for the item found', async () => {
    const [target, page] = [await task('Upload by id'), await doc('Upload to the doc by id')];
    const agent = await grant();
    const storage = memoryStorage();

    const toTask = await agentUploadAttachmentOutcome(testDb.db, storage, agent.ctx, { ref: target.id, name: 'a.txt', contentText: 'oi' }, key());
    const toDoc = await agentUploadAttachmentOutcome(testDb.db, storage, agent.ctx, { ref: page.id, name: 'b.txt', contentText: 'oi' }, key());
    expect(toTask.response).toMatchObject({ ownerId: target.id, ownerRef: target.ref });
    expect(toDoc.response).toMatchObject({ ownerId: page.id, ownerRef: page.ref });

    for (const owner of [target, page]) {
      const ticket = await agentBeginUpload(testDb.db, storage, agent.ctx, { ref: owner.id, name: 'c.pdf' });
      expect(ticket).toMatchObject({ ownerId: owner.id, ownerRef: owner.ref, name: 'c.pdf' });
    }
    const stored = await testDb.db.select({ ownerItemId: mcpUploadTickets.ownerItemId }).from(mcpUploadTickets).where(eq(mcpUploadTickets.workspaceId, fx.workspaceId));
    expect(stored.map((row) => row.ownerItemId).sort()).toEqual([page.id, target.id].sort());
    expect((await sessionUsage(testDb.db, agent.sessionId)).used.update_task).toBe(2);
  });

  it('[core:item-locator-by-id] the id of a doc out of the token root, of a file, of a chat and of nothing is the not_found of a task, and a ref keeps its own resource', async () => {
    const otherList = (await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Outside the root' })).list;
    const [outsideTask, outsideDoc] = [await task('Task outside', otherList.id), await doc('Doc outside', inList(otherList.id))];
    const spaceDoc = await doc('Doc in the space', DocLocation.parse({ kind: 'space', id: fx.spaceId }));
    const { item: chat } = await createChatConversation(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId, title: 'Chat' });
    const inside = await task('Inside the root');
    const agent = await listGrant();
    const file = await agentFile('from-the-agent-of-the-list.pdf', agent.ctx.actorId);
    const storage = memoryStorage();

    for (const id of [outsideTask.id, outsideDoc.id, spaceDoc.id, file.id, chat.id, randomUUID()]) {
      const attach = domainErrorOf(core.agentAttachFile(agent.ctx, { ref: id, fileRef: file.ref }, key()));
      const detach = domainErrorOf(core.agentDetachFile(agent.ctx, { ref: id, attachmentId: randomUUID() }, key()));
      const inline = domainErrorOf(agentUploadAttachmentOutcome(testDb.db, storage, agent.ctx, { ref: id, name: 'x.txt', contentText: 'oi' }, key()));
      const begin = domainErrorOf(agentBeginUpload(testDb.db, storage, agent.ctx, { ref: id, name: 'x.pdf' }));
      for (const answer of await Promise.all([attach, detach, inline, begin])) expect(answer, id).toEqual({ kind: 'not_found', resource: 'task' });
    }
    expect(await domainErrorOf(core.agentAttachFile(agent.ctx, { ref: outsideDoc.ref, fileRef: file.ref }, key()))).toEqual({ kind: 'not_found', resource: 'doc' });
    expect(await domainErrorOf(core.agentAttachFile(agent.ctx, { ref: outsideTask.ref, fileRef: file.ref }, key()))).toEqual({ kind: 'not_found', resource: 'task' });
    expect((await core.agentAttachFile(agent.ctx, { ref: inside.id, fileRef: file.ref }, key())).response.ownerId).toBe(inside.id);
    expect((await sessionUsage(testDb.db, agent.sessionId)).used.update_task).toBe(1);
  });

  it('[core:item-locator-by-id] an archived task or doc by id is owner_archived in the attachment writes, as by ref, with no quota spent', async () => {
    const [archivedTask, archivedDoc] = [await task('Archived one by id'), await doc('Doc archived by id')];
    await archiveTask(testDb.db, archivedTask.id);
    await testDb.db.update(items).set({ archivedAt: sql`now()` }).where(eq(items.id, archivedDoc.id));
    const file = await agentFile();
    const agent = await grant();
    const storage = memoryStorage();

    for (const owner of [archivedTask, archivedDoc]) {
      const expected = { kind: 'validation', issues: [{ path: ['ref'], code: 'owner_archived' }] };
      expect(await domainErrorOf(core.agentAttachFile(agent.ctx, { ref: owner.id, fileRef: file.ref }, key()))).toEqual(expected);
      expect(await domainErrorOf(core.agentAttachFile(agent.ctx, { ref: owner.ref, fileRef: file.ref }, key()))).toEqual(expected);
      expect(await domainErrorOf(agentUploadAttachmentOutcome(testDb.db, storage, agent.ctx, { ref: owner.id, name: 'x.txt', contentText: 'oi' }, key()))).toEqual(expected);
      expect(await domainErrorOf(agentBeginUpload(testDb.db, storage, agent.ctx, { ref: owner.id, name: 'x.pdf' }))).toEqual(expected);
    }
    expect((await sessionUsage(testDb.db, agent.sessionId)).used.update_task).toBe(0);
  });

  it('[core:item-locator-by-id] the key is the request as it was sent: the same id repeats the answer, the ref in its place is conflict idempotency', async () => {
    const target = await task('Key by id');
    const file = await agentFile();
    const storage = memoryStorage();
    const agent = await grant();

    const idem = key();
    const first = await core.agentAttachFile(agent.ctx, { ref: target.id, fileRef: file.ref }, idem);
    expect(await core.agentAttachFile(agent.ctx, { ref: target.id, fileRef: file.ref }, idem)).toEqual({ response: first.response, replayed: true });
    expect(await domainErrorOf(core.agentAttachFile(agent.ctx, { ref: target.ref, fileRef: file.ref }, idem))).toEqual({ kind: 'conflict', reason: 'idempotency' });

    const upload = { ref: target.id, name: 'u.txt', contentText: 'oi' };
    const uploadKey = key();
    const uploaded = await agentUploadAttachmentOutcome(testDb.db, storage, agent.ctx, upload, uploadKey);
    expect(await agentUploadAttachmentOutcome(testDb.db, storage, agent.ctx, upload, uploadKey)).toEqual({ response: uploaded.response, replayed: true });
    expect(await domainErrorOf(agentUploadAttachmentOutcome(testDb.db, storage, agent.ctx, { ...upload, ref: target.ref }, uploadKey))).toEqual({ kind: 'conflict', reason: 'idempotency' });
    expect((await sessionUsage(testDb.db, agent.sessionId)).used.update_task).toBe(2);
  });

  it('[core:item-locator-by-id] an id whose item is deleted while the write waits for its lock is the not_found of a task, whether it was a task or a doc', async () => {
    const file = await agentFile();
    const agent = await grant();
    for (const owner of [await task('Race by id'), await doc('Race of the doc by id')]) {
      const client = await testDb.pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SELECT id FROM items WHERE id = $1 FOR UPDATE', [owner.id]);
        const waiting = domainErrorOf(agentAttachFileOutcome(testDb.db, agent.ctx, { ref: owner.id, fileRef: file.ref }, key()));
        await waitFor(async () => (await waitingSessions(testDb.pool, 'transactionid')) + (await waitingSessions(testDb.pool, 'tuple')) >= 1, { timeoutMs: 20_000, description: 'wait on item lock' });
        await client.query('UPDATE items SET deleted_at = now() WHERE id = $1', [owner.id]);
        await client.query('COMMIT');
        expect(await waiting).toEqual({ kind: 'not_found', resource: 'task' });
      } finally {
        client.release();
      }
    }
  });
});

describe('[core:item-locator-by-id] record_import_note by id', () => {
  const VAULT = 'Vault';
  const source = (path: string) => ({ system: 'obsidian', account: VAULT, externalId: path }) as const;

  async function begin(agent: AgentGrant): Promise<string> {
    return (await core.beginImport(agent.ctx, { vault: VAULT, total: 5 }, key())).response.importId;
  }

  it('[core:item-locator-by-id] a note recorded with the id of the imported doc or task does what the ref does, and the id in upper case is stored as the item', async () => {
    const agent = await grant();
    const importId = await begin(agent);
    const imported = (await core.createAgentDoc(agent.ctx, { title: 'Note', location: DocLocation.parse({ kind: 'space', id: fx.spaceId }), contentMd: '# a', source: source('Note.md') }, key())).response;
    const importedTask = (await core.createTask(agent.ctx, { listId: fx.listId, title: 'Task', source: source('Task.md') }, key())).response;

    const byId = await core.recordImportNote(agent.ctx, { importId, path: 'Note.md', title: 'Note', kind: 'doc', status: 'imported', ref: imported.id }, key());
    const taskById = await core.recordImportNote(agent.ctx, { importId, path: 'Task.md', title: 'Task', kind: 'task', status: 'imported', ref: importedTask.id.toUpperCase() }, key());
    const byRef = await core.recordImportNote(agent.ctx, { importId, path: 'Note.md', title: 'Note', kind: 'doc', status: 'imported', ref: imported.ref }, key());

    expect(byId.response).toMatchObject({ status: 'imported', unresolvedKept: 0 });
    expect(taskById.response.status).toBe('imported');
    expect(byRef.response.noteId).toBe(byId.response.noteId);
    const rows = await testDb.pool.query('SELECT kind, target_item_id FROM import_notes WHERE import_job_id = $1 ORDER BY kind', [importId]);
    expect(rows.rows).toEqual([
      { kind: 'doc', target_item_id: imported.id },
      { kind: 'task', target_item_id: importedTask.id },
    ]);
  });

  it('[core:item-locator-by-id] the id of an item of the other type is kind_mismatch, of another origin is source_mismatch, and what is not in reach is the not_found of the kind of the note', async () => {
    const outsideList = (await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId })).list;
    const outside = (await core.createDoc(fx.ctx, { title: 'Outside', location: inList(outsideList.id), source: source('Outside.md') }, key())).response;
    const agent = await listGrant();
    const importId = await begin(agent);
    const imported = (await core.createAgentDoc(agent.ctx, { title: 'Note', location: inList(), contentMd: '# a', source: source('Note.md') }, key())).response;
    const importedTask = (await core.createTask(agent.ctx, { listId: fx.listId, title: 'Task', source: source('Task.md') }, key())).response;
    const plain = (await core.createTask(agent.ctx, { listId: fx.listId, title: 'No source' }, key())).response;
    const archived = (await core.createTask(agent.ctx, { listId: fx.listId, title: 'Archived one', source: source('Archived one.md') }, key())).response;
    await archiveTask(testDb.db, archived.id);
    const file = await agentFile();
    const record = (path: string, kind: 'doc' | 'task', ref: string) => core.recordImportNote(agent.ctx, { importId, path, title: path, kind, status: 'imported', ref }, key());

    expect(await domainErrorOf(record('Task.md', 'doc', importedTask.id))).toEqual({ kind: 'validation', issues: [{ path: ['ref'], code: 'kind_mismatch' }] });
    expect(await domainErrorOf(record('Note.md', 'task', imported.id))).toEqual({ kind: 'validation', issues: [{ path: ['ref'], code: 'kind_mismatch' }] });
    expect(await domainErrorOf(record('Other.md', 'task', plain.id))).toEqual({ kind: 'validation', issues: [{ path: ['ref'], code: 'source_mismatch' }] });
    expect(await domainErrorOf(record('Other.md', 'doc', imported.id))).toEqual({ kind: 'validation', issues: [{ path: ['ref'], code: 'source_mismatch' }] });

    for (const [kind, id] of [
      ['doc', randomUUID()],
      ['task', randomUUID()],
      ['doc', file.id],
      ['task', file.id],
      ['doc', outside.id],
      ['task', archived.id],
    ] as const) {
      expect(await domainErrorOf(record('Nothing.md', kind, id)), `${kind} ${id}`).toEqual({ kind: 'not_found', resource: kind });
    }
    expect(await domainErrorOf(record('Outside.md', 'doc', outside.ref))).toEqual({ kind: 'not_found', resource: 'doc' });
    expect(await testDb.pool.query('SELECT 1 FROM import_notes WHERE import_job_id = $1', [importId])).toMatchObject({ rowCount: 0 });
  });
});
