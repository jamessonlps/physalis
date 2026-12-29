import { DOC_MAX_BYTES, DocLocation, type ChatDocEditInput } from '@physalis/contracts';
import { activity, actors, docOperations, items, spaces } from '@physalis/db';
import {
  createChatConversation,
  createCoreFixture,
  createUserActor,
  domainErrorOf,
  insertChatMessage,
  openTestDb,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { openCore, type OpenedCore } from '../../../create-core.ts';

let testDb: TestDb;
let opened: OpenedCore;
let core: ApiCore;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb({ max: 10 });
  opened = openCore(testDb.connectionString, { max: 10 });
  core = opened.core;
});

afterAll(async () => {
  await opened.close();
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the chat edit_doc');
});

const key = () => randomUUID();
const CLOUD = { hideLocalOnly: true } as const;
const LOCAL = { hideLocalOnly: false } as const;

interface Answer {
  readonly conversationId: string;
  readonly messageId: string;
}

async function streamingAnswer(authorActorId = fx.actorId): Promise<Answer> {
  const { item } = await createChatConversation(testDb.db, { workspaceId: fx.workspaceId, authorActorId, title: 'Edit doc' });
  await insertChatMessage(testDb.db, { workspaceId: fx.workspaceId, conversationItemId: item.id, authorActorId, parts: [{ type: 'text', text: 'edit' }] });
  const answer = await insertChatMessage(testDb.db, { workspaceId: fx.workspaceId, conversationItemId: item.id, role: 'assistant', status: 'streaming', parts: [] });
  return { conversationId: item.id, messageId: answer.id };
}

async function newDoc(
  contentMd = '# Section 1\n\nOld sentence in section 1.\n\nRemovable passage.\n\n# Section 2\n\nSection 2 intact.',
  spaceId = fx.spaceId,
) {
  const { response } = await core.createDoc(fx.ctx, { title: 'Specification', location: DocLocation.parse({ kind: 'space', id: spaceId }), contentMd }, key());
  return response;
}

const editDoc = (answer: Answer, seq: number, input: ChatDocEditInput, options: { hideLocalOnly: boolean } = CLOUD) =>
  core.applyChatDocEdit(fx.ctx, { conversationId: answer.conversationId, messageId: answer.messageId, seq }, input, options);

describe('[core:chat-edit-doc] Brain applyChatDocEdit', () => {
  it('[core:chat-edit-doc] queues targeted edits and full doc edits as Brain actor, idempotently, and activates agentEditors', async () => {
    const doc = await newDoc();
    const answer = await streamingAnswer();

    const res = await editDoc(answer, 1, {
      ref: doc.ref,
      edits: [
        { oldText: 'Old sentence in section 1.', newText: 'Updated sentence in section 1.' },
        { oldText: '\n\nRemovable passage.', newText: '' },
      ],
    });

    expect(res).toMatchObject({ kind: 'queued', ref: doc.ref, title: 'Specification' });
    if (res.kind !== 'queued') throw new Error('expected queued');

    const [brain] = await testDb.db
      .select({ id: actors.id, name: actors.name, kind: actors.kind })
      .from(actors)
      .where(and(eq(actors.workspaceId, fx.workspaceId), eq(actors.systemKey, 'brain')));
    expect(brain).toMatchObject({ name: 'Brain', kind: 'agent' });

    const [op] = await testDb.db.select().from(docOperations).where(eq(docOperations.id, res.operationId));
    expect(op).toMatchObject({
      workspaceId: fx.workspaceId,
      docItemId: doc.id,
      actorId: brain?.id,
      sessionId: null,
      kind: 'edit',
      contentMd: '',
      payload: {
        mode: 'replace_text',
        edits: [
          { oldText: 'Old sentence in section 1.', newText: 'Updated sentence in section 1.', replaceAll: false },
          { oldText: '\n\nRemovable passage.', newText: '', replaceAll: false },
        ],
      },
    });

    const [entry] = await testDb.db
      .select()
      .from(activity)
      .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.itemId, doc.id), eq(activity.operation, 'edit_doc')));
    expect(entry).toMatchObject({ actorId: brain?.id, after: { operationId: res.operationId }, revision: null, sessionId: null });

    expect((await core.getDoc(fx.ctx, doc.id)).agentEditors.map((e) => e.actorId)).toEqual([brain?.id]);

    expect(
      await editDoc(answer, 1, {
        ref: doc.ref,
        edits: [
          { oldText: 'Old sentence in section 1.', newText: 'Updated sentence in section 1.' },
          { oldText: '\n\nRemovable passage.', newText: '' },
        ],
      }),
    ).toEqual(res);

    const unchanged = await editDoc(answer, 2, {
      ref: doc.ref,
      contentMd: '# Section 1\n\nUpdated sentence in section 1.\n\n# Section 2\n\nSection 2 intact.',
    });
    expect(unchanged).toEqual({ kind: 'unchanged', ref: doc.ref, title: 'Specification' });
  });

  it('[core:chat-edit-doc] refuses missing/ambiguous/too_big cleanly without claiming key, and enforces "Local only" and doc_archived', async () => {
    const doc = await newDoc('Repeated and Repeated.');
    const answer = await streamingAnswer();

    expect(await editDoc(answer, 1, { ref: doc.ref, edits: [{ oldText: 'absent', newText: 'x' }] })).toEqual({ kind: 'text_not_found', ref: doc.ref });
    expect(await editDoc(answer, 1, { ref: doc.ref, edits: [{ oldText: 'Repeated', newText: 'x' }] })).toEqual({ kind: 'ambiguous_match', ref: doc.ref });
    expect(await editDoc(answer, 1, { ref: doc.ref, edits: [{ oldText: 'Repeated and Repeated.', newText: 'x'.repeat(DOC_MAX_BYTES) }] })).toMatchObject({
      kind: 'queued',
      ref: doc.ref,
      title: 'Specification',
    });

    const nearMax = await newDoc(`y${'a'.repeat(DOC_MAX_BYTES - 2)}`);
    expect(await editDoc(answer, 2, { ref: nearMax.ref, edits: [{ oldText: 'y', newText: 'bbbb' }] })).toEqual({ kind: 'too_big', ref: nearMax.ref });

    const [localSpace] = await testDb.db
      .insert(spaces)
      .values({ workspaceId: fx.workspaceId, name: 'Secreto', position: 'b0', aiPolicy: 'local_only' })
      .returning({ id: spaces.id });
    const localDoc = await newDoc('Secret content.', localSpace?.id ?? '');
    expect(await domainErrorOf(editDoc(answer, 3, { ref: localDoc.ref, contentMd: 'Leaked' }, CLOUD))).toEqual({ kind: 'not_found', resource: 'doc' });
    expect(await editDoc(answer, 3, { ref: localDoc.ref, contentMd: 'Updated locally' }, LOCAL)).toMatchObject({ kind: 'queued', ref: localDoc.ref });

    await testDb.db.update(items).set({ archivedAt: sql`now()` }).where(eq(items.id, doc.id));
    expect(await domainErrorOf(editDoc(answer, 4, { ref: doc.ref, contentMd: 'New' }))).toEqual({
      kind: 'validation',
      issues: [{ path: ['ref'], code: 'doc_archived' }],
    });

    await testDb.db.update(items).set({ deletedAt: sql`now()` }).where(eq(items.id, localDoc.id));
    expect(await domainErrorOf(editDoc(answer, 5, { ref: localDoc.ref, contentMd: 'New' }, LOCAL))).toEqual({ kind: 'not_found', resource: 'doc' });

    const otherUser = await createUserActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Another' });
    expect(
      await domainErrorOf(
        core.applyChatDocEdit(
          { workspaceId: fx.workspaceId, actorId: otherUser.actor.id },
          { conversationId: answer.conversationId, messageId: answer.messageId, seq: 6 },
          { ref: nearMax.ref, contentMd: 'x' },
          CLOUD,
        ),
      ),
    ).toEqual({ kind: 'not_found', resource: 'conversation' });
  });
});

describe('[core:chat-edit-doc] the Brain only rewrites a whole doc it could read to the end', () => {
  it('[core:chat-edit-doc] a contentMd rewrite of a doc whose reading is cut is rewrite_too_long, while edits still work on it', async () => {
    const answer = await streamingAnswer();
    const longText = `Start of the doc.\n\n${'Paragraph long. '.repeat(600)}\n\nEnd of the doc.`;
    const long = await newDoc(longText);

    expect(await editDoc(answer, 1, { ref: long.ref, contentMd: 'Only the beginning.' })).toEqual({ kind: 'rewrite_too_long', ref: long.ref });
    expect(await editDoc(answer, 1, { ref: long.ref, edits: [{ oldText: 'End of the doc.', newText: 'Revised ending.' }] })).toMatchObject({ kind: 'queued', ref: long.ref });

    const short = await newDoc('Short.');
    expect(await editDoc(answer, 2, { ref: short.ref, edits: [{ oldText: 'Short.', newText: longText }] })).toMatchObject({ kind: 'queued', ref: short.ref });
    expect(await editDoc(answer, 3, { ref: short.ref, contentMd: 'Rewritten.' })).toEqual({ kind: 'rewrite_too_long', ref: short.ref });

    const operations = await testDb.db.select({ id: docOperations.id }).from(docOperations).where(eq(docOperations.workspaceId, fx.workspaceId));
    expect(operations).toHaveLength(2);
  });

  it('[core:chat-edit-doc] an edit too big for the stored payload is too_big, and the same text apart from the final line break is unchanged', async () => {
    const answer = await streamingAnswer();
    const doc = await newDoc('Same.');

    expect(await editDoc(answer, 1, { ref: doc.ref, edits: [{ oldText: 'x'.repeat(DOC_MAX_BYTES), newText: 'y'.repeat(DOC_MAX_BYTES) }] })).toEqual({
      kind: 'too_big',
      ref: doc.ref,
    });
    expect(await editDoc(answer, 1, { ref: doc.ref, contentMd: 'Same.\n' })).toEqual({ kind: 'unchanged', ref: doc.ref, title: 'Specification' });
    const operations = await testDb.db.select({ id: docOperations.id }).from(docOperations).where(eq(docOperations.workspaceId, fx.workspaceId));
    expect(operations).toHaveLength(0);
  });
});
