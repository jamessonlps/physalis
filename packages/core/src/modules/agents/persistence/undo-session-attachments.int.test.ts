import { DocLocation } from '@physalis/contracts';
import {
  activity,
  attachments,
  files,
  items,
} from '@physalis/db';
import {
  archiveTask,
  createCoreFixture,
  deleteTask,
  endSession,
  grantAgentSession,
  insertFileRow,
  openTestDb,
  taskState,
  type AgentGrant,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, eq, isNotNull, sql } from 'drizzle-orm';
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
  fx = await createCoreFixture(testDb.db, 'Workspace for the undo of attachments');
});

let fileSeq = 900;
const key = () => randomUUID();
const nextFileRef = () => `FILE-${String(++fileSeq)}`;
const TRACE = '0af7651916cd43dd8448eb211c80319c';

async function newTask(title: string) {
  return (await core.createTask(fx.ctx, { listId: fx.listId, title }, key())).response;
}

async function seedAttachedFile(ownerId: string, name: string) {
  const { item } = await insertFileRow(testDb.db, {
    workspaceId: fx.workspaceId,
    authorActorId: fx.actorId,
    title: name,
    ref: nextFileRef(),
    state: 'available',
    availableAt: new Date(),
    sizeBytes: 128,
    sha256: 'a'.repeat(64),
  });
  const added = (await core.addAttachment(fx.ctx, ownerId, { fileId: item.id }, key())).response;
  return { fileId: item.id, fileRef: item.ref, attachmentId: added.id };
}

const fileState = async (fileId: string) => (await testDb.db.select({ state: files.state }).from(files).where(eq(files.itemId, fileId)))[0]?.state;
const activeAttachments = async (ownerId: string) =>
  testDb.db.select({ id: attachments.id, fileId: attachments.fileItemId }).from(attachments).where(and(eq(attachments.workspaceId, fx.workspaceId), eq(attachments.ownerItemId, ownerId)));

const activeLinksOfFile = async (fileId: string) =>
  (await testDb.db.select({ ownerItemId: attachments.ownerItemId, deletedAt: attachments.deletedAt }).from(attachments).where(and(eq(attachments.workspaceId, fx.workspaceId), eq(attachments.fileItemId, fileId)))).filter(
    (row) => row.deletedAt === null,
  );

async function session(run: (agent: AgentGrant['ctx']) => Promise<void>) {
  const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
  await run(grant.ctx);
  await endSession(core, fx.ctx, grant.sessionId);
  return grant.sessionId;
}

describe('[core:undo-session-attachments] session writes and undo for agent attachments', () => {
  it('[core:undo-session-attachments] lists add_attachment and remove_attachment in session writes, previews UndoAttachmentDetail, and undoes add_attachment (deleting unshared or keeping shared)', async () => {
    const a = await newTask('Task A');
    const b = await newTask('Task B');
    const shared = await seedAttachedFile(b.id, 'shared.pdf');
    const unshared = await insertFileRow(testDb.db, {
      workspaceId: fx.workspaceId,
      authorActorId: fx.agentActorId,
      title: 'exclusive.txt',
      ref: nextFileRef(),
      state: 'available',
      availableAt: new Date(),
      sizeBytes: 64,
      sha256: 'b'.repeat(64),
    });
    const keptByPerson = await seedAttachedFile(a.id, 'kept.pdf');
    await core.addAttachment(fx.ctx, b.id, { fileId: keptByPerson.fileId }, key());

    const sessionId = await session(async (agent) => {
      await core.agentAttachFile(agent, { ref: a.ref, fileRef: shared.fileRef }, key());
      await core.agentAttachFile(agent, { ref: a.ref, fileRef: unshared.item.ref }, key());
      await core.agentDetachFile(agent, { ref: a.ref, attachmentId: keptByPerson.attachmentId }, key());
    });

    const writes = await core.listSessionWrites(fx.ctx, sessionId, { limit: 50 });
    expect(writes.items.map((item) => [item.operation, item.target.kind, item.target.name])).toEqual([
      ['remove_attachment', 'task', 'Task A'],
      ['add_attachment', 'task', 'Task A'],
      ['add_attachment', 'task', 'Task A'],
    ]);
    expect(writes.totals.map((total) => [total.operation, total.count])).toEqual([
      ['add_attachment', 2],
      ['remove_attachment', 1],
    ]);

    const seen = await core.previewUndoAgentSession(fx.ctx, sessionId);
    expect(seen.items.map((item) => [item.ref, item.effect, item.reason, item.detail])).toEqual([
      [a.ref, 'restore', 'attachment_added_by_session', { kind: 'attachment', name: 'shared.pdf' }],
      [a.ref, 'restore', 'attachment_added_by_session', { kind: 'attachment', name: 'exclusive.txt' }],
      [a.ref, 'restore', 'attachment_removed_by_session', { kind: 'attachment', name: 'kept.pdf' }],
    ]);

    const undone = (await core.undoAgentSession({ ...fx.ctx, traceId: TRACE }, sessionId, key())).response;
    expect(undone.items.map((item) => [item.effect, item.reason, item.detail])).toEqual(
      seen.items.map((item) => [item.effect, item.reason, item.detail]),
    );
    expect(await fileState(shared.fileId)).toBe('available');
    expect(await fileState(unshared.item.id)).toBe('deleted');
    expect(await fileState(keptByPerson.fileId)).toBe('available');
    expect(await activeLinksOfFile(keptByPerson.fileId)).toHaveLength(2);

    const compensations = await testDb.db
      .select({ operation: activity.operation, actorId: activity.actorId, sessionId: activity.sessionId })
      .from(activity)
      .where(and(eq(activity.workspaceId, fx.workspaceId), isNotNull(activity.compensatedActivityId)));
    expect(compensations.map((row) => row.operation).sort()).toEqual(['add_attachment', 'remove_attachment', 'remove_attachment']);
    expect(compensations.every((row) => row.actorId === fx.actorId && row.sessionId === null)).toBe(true);

    const second = (await core.undoAgentSession(fx.ctx, sessionId, key())).response;
    expect(second.items).toEqual([]);
    expect(second.alreadyUndone).toBe(3);
  });

  it('[core:undo-session-attachments] keeps last-link agent-detached files available so undo restores them, and marks file_gone only if the person later discards the file', async () => {
    const task = await newTask('Restore Target');
    const soloRestored = await seedAttachedFile(task.id, 'restauravel.pdf');
    const soloDiscarded = await seedAttachedFile(task.id, 'discarded.pdf');

    const sessionId = await session(async (agent) => {
      await core.agentDetachFile(agent, { ref: task.ref, attachmentId: soloRestored.attachmentId }, key());
      await core.agentDetachFile(agent, { ref: task.ref, attachmentId: soloDiscarded.attachmentId }, key());
    });

    expect(await fileState(soloRestored.fileId)).toBe('available');
    expect(await fileState(soloDiscarded.fileId)).toBe('available');

    await core.discardFile(fx.ctx, soloDiscarded.fileId, key());
    expect(await fileState(soloDiscarded.fileId)).toBe('deleted');

    const preview = await core.previewUndoAgentSession(fx.ctx, sessionId);
    expect(preview.items.map((item) => [item.effect, item.reason, item.detail])).toEqual([
      ['restore', 'attachment_removed_by_session', { kind: 'attachment', name: 'restauravel.pdf' }],
      ['conflict', 'file_gone', { kind: 'attachment', name: 'discarded.pdf' }],
    ]);

    const undone = (await core.undoAgentSession(fx.ctx, sessionId, key())).response;
    expect(undone.items.map((item) => [item.effect, item.reason])).toEqual([
      ['restore', 'attachment_removed_by_session'],
      ['conflict', 'file_gone'],
    ]);
    expect((await activeLinksOfFile(soloRestored.fileId)).map((row) => row.ownerItemId)).toEqual([task.id]);
  });

  it('[core:undo-session-attachments] treats detaching and re-attaching the same file on the same task within one session as a net no-op', async () => {
    const task = await newTask('Same pair');
    const anchor = await newTask('Shared anchor');
    const shared = await seedAttachedFile(task.id, 'reattached-same-session.pdf');
    await core.addAttachment(fx.ctx, anchor.id, { fileId: shared.fileId }, key());
    let newAttachmentId = '';

    const sessionId = await session(async (agent) => {
      await core.agentDetachFile(agent, { ref: task.ref, attachmentId: shared.attachmentId }, key());
      newAttachmentId = (await core.agentAttachFile(agent, { ref: task.ref, fileRef: shared.fileRef }, key())).response.attachment.id;
    });

    expect((await core.previewUndoAgentSession(fx.ctx, sessionId)).items).toEqual([]);
    const undone = (await core.undoAgentSession(fx.ctx, sessionId, key())).response;
    expect(undone.items).toEqual([]);
    expect(await activeAttachments(task.id)).toEqual([
      expect.objectContaining({ id: shared.attachmentId, fileId: shared.fileId }),
      expect.objectContaining({ id: newAttachmentId, fileId: shared.fileId }),
    ]);
    expect((await activeLinksOfFile(shared.fileId)).map((row) => row.ownerItemId).sort()).toEqual([task.id, anchor.id].sort());
  });

  it('[core:undo-session-attachments] tracks doc attachments in listSessionWrites and undoes them under UndoDoc (including doc_gone and settled created docs)', async () => {
    const doc = (await core.createDoc(fx.ctx, { title: 'Existing doc', location: DocLocation.parse({ kind: 'list', id: fx.listId }), contentMd: 'a' }, key())).response;
    const goneDoc = (await core.createDoc(fx.ctx, { title: 'Deleted doc after', location: DocLocation.parse({ kind: 'list', id: fx.listId }), contentMd: 'b' }, key())).response;
    const task = await newTask('Source doc');
    const fromTask = await seedAttachedFile(task.id, 'move-to-doc.pdf');
    const onExistingDoc = await insertFileRow(testDb.db, {
      workspaceId: fx.workspaceId,
      authorActorId: fx.actorId,
      title: 'loose.txt',
      ref: nextFileRef(),
      state: 'available',
      availableAt: new Date(),
      sizeBytes: 32,
      sha256: 'c'.repeat(64),
    });
    const onExistingDocAtt = (await core.addAttachment(fx.ctx, doc.id, { fileId: onExistingDoc.item.id }, key())).response;
    const onGoneDocFile = await seedAttachedFile(goneDoc.id, 'no-doc-deleted.pdf');

    let madeDocId = '';
    let madeDocRef = '';
    const sessionId = await session(async (agent) => {
      const createdDoc = (await core.createAgentDoc(agent, { title: 'Session doc', location: DocLocation.parse({ kind: 'list', id: fx.listId }), contentMd: 'c' }, key())).response;
      madeDocId = createdDoc.id;
      madeDocRef = createdDoc.ref;
      await core.agentAttachFile(agent, { ref: createdDoc.ref, fileRef: onExistingDoc.item.ref }, key());
      await core.agentAttachFile(agent, { ref: doc.ref, fileRef: fromTask.fileRef }, key());
      await core.agentDetachFile(agent, { ref: task.ref, attachmentId: fromTask.attachmentId }, key());
      await core.agentDetachFile(agent, { ref: doc.ref, attachmentId: onExistingDocAtt.id }, key());
      await core.agentDetachFile(agent, { ref: goneDoc.ref, attachmentId: onGoneDocFile.attachmentId }, key());
    });

    await testDb.db.update(items).set({ archivedAt: sql`now()` }).where(eq(items.id, goneDoc.id));

    const writes = await core.listSessionWrites(fx.ctx, sessionId, { limit: 50 });
    expect(writes.items.some((entry) => entry.operation === 'add_attachment' && entry.target.kind === 'doc' && entry.target.id === doc.id)).toBe(true);
    expect(writes.items.some((entry) => entry.operation === 'remove_attachment' && entry.target.kind === 'doc' && entry.target.id === doc.id)).toBe(true);

    const preview = await core.previewUndoAgentSession(fx.ctx, sessionId);
    expect(preview.items).toEqual([
      {
        itemId: task.id,
        ref: task.ref,
        title: 'Source doc',
        effect: 'restore',
        reason: 'attachment_removed_by_session',
        detail: { kind: 'attachment', name: 'move-to-doc.pdf' },
      },
    ]);
    expect(preview.docs).toEqual([
      { docId: madeDocId, ref: madeDocRef, title: 'Session doc', effect: 'archive', reason: 'created_by_session' },
      {
        docId: doc.id,
        ref: doc.ref,
        title: 'Existing doc',
        effect: 'restore',
        reason: 'attachment_added_by_session',
        detail: { kind: 'attachment', name: 'move-to-doc.pdf' },
      },
      {
        docId: doc.id,
        ref: doc.ref,
        title: 'Existing doc',
        effect: 'restore',
        reason: 'attachment_removed_by_session',
        detail: { kind: 'attachment', name: 'loose.txt' },
      },
      {
        docId: goneDoc.id,
        ref: goneDoc.ref,
        title: 'Deleted doc after',
        effect: 'conflict',
        reason: 'doc_gone',
        detail: { kind: 'attachment', name: 'no-doc-deleted.pdf' },
      },
    ]);

    const undone = (await core.undoAgentSession(fx.ctx, sessionId, key())).response;
    expect(undone.docs).toEqual(preview.docs);
    expect(await activeLinksOfFile(fromTask.fileId)).toEqual([{ ownerItemId: task.id, deletedAt: null }]);
    expect((await activeLinksOfFile(onExistingDoc.item.id)).map((row) => row.ownerItemId).sort()).toEqual([doc.id, madeDocId].sort());
  });

  it('[core:undo-session-attachments] handles file_gone, task_gone, already-reattached skip, and settled created task cleanly', async () => {
    const target = await newTask('Target');
    const deletedTask = await newTask('To delete');
    const goneFile = await seedAttachedFile(target.id, 'deleted.pdf');
    const reattachedFile = await seedAttachedFile(target.id, 'reattached.pdf');
    const onDeletedTask = await seedAttachedFile(deletedTask.id, 'in-deleted.pdf');
    await core.addAttachment(fx.ctx, target.id, { fileId: onDeletedTask.fileId }, key());

    let madeId = '';
    const sessionId = await session(async (agent) => {
      const created = (await core.createTask(agent, { listId: fx.listId, title: 'From the session' }, key())).response;
      madeId = created.id;
      await core.agentAttachFile(agent, { ref: created.ref, fileRef: reattachedFile.fileRef }, key());
      await core.agentDetachFile(agent, { ref: target.ref, attachmentId: goneFile.attachmentId }, key());
      await core.agentDetachFile(agent, { ref: target.ref, attachmentId: reattachedFile.attachmentId }, key());
      await core.agentDetachFile(agent, { ref: deletedTask.ref, attachmentId: onDeletedTask.attachmentId }, key());
    });

    await core.discardFile(fx.ctx, goneFile.fileId, key());
    await deleteTask(testDb.db, deletedTask.id);
    await core.addAttachment(fx.ctx, target.id, { fileId: reattachedFile.fileId }, key());

    const seen = await core.previewUndoAgentSession(fx.ctx, sessionId);
    expect(seen.items.map((item) => [item.itemId, item.effect, item.reason])).toEqual([
      [madeId, 'archive', 'created_by_session'],
      [target.id, 'conflict', 'file_gone'],
      [deletedTask.id, 'conflict', 'task_gone'],
    ]);

    const applied = (await core.undoAgentSession(fx.ctx, sessionId, key())).response;
    expect(applied.items.map((item) => [item.effect, item.reason])).toEqual([
      ['archive', 'created_by_session'],
      ['conflict', 'file_gone'],
      ['conflict', 'task_gone'],
    ]);
    expect((await taskState(testDb.db, fx.workspaceId, madeId)).archivedAt).not.toBeNull();
    expect(await activeAttachments(madeId)).toHaveLength(1);
    await archiveTask(testDb.db, target.id);
    expect((await taskState(testDb.db, fx.workspaceId, target.id)).archivedAt).not.toBeNull();
  });

  it('[core:undo-session-attachments] moves a file across tasks within one session and undo runs recreate_attachment before remove_attachment so the file stays available', async () => {
    const source = await newTask('Source');
    const dest = await newTask('Destination');
    const moved = await seedAttachedFile(source.id, 'moved.pdf');

    const sessionId = await session(async (agent) => {
      await core.agentAttachFile(agent, { ref: dest.ref, fileRef: moved.fileRef }, key());
      await core.agentDetachFile(agent, { ref: source.ref, attachmentId: moved.attachmentId }, key());
    });

    const applied = (await core.undoAgentSession(fx.ctx, sessionId, key())).response;
    expect(applied.items.map((item) => [item.ref, item.effect, item.reason])).toEqual([
      [dest.ref, 'restore', 'attachment_added_by_session'],
      [source.ref, 'restore', 'attachment_removed_by_session'],
    ]);
    expect(await fileState(moved.fileId)).toBe('available');
    expect(await activeLinksOfFile(moved.fileId)).toEqual([{ ownerItemId: source.id, deletedAt: null }]);
  });
});
