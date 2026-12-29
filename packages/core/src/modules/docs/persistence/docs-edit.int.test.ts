import { DOC_MAX_BYTES, DocLocation } from '@physalis/contracts';
import { activity, docOperations, idempotencyKeys, items } from '@physalis/db';
import {
  createCoreFixture,
  createFolder,
  domainErrorOf,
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
import type { ApiCore } from '../../../api-core.ts';
import { openCore, type OpenedCore } from '../../../create-core.ts';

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
  fx = await createCoreFixture(testDb.db, 'Workspace of the edit_doc');
});

const key = () => `edit-${randomUUID()}`;

function grant(input: Partial<AgentGrantInput> = {}) {
  return grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId, ...input });
}

async function newDoc(
  contentMd = '# Section 1\n\nOld sentence in section 1.\n\nPassage to remove.\n\n# Section 2\n\nSection 2 intact.',
  location: { kind: 'space' | 'folder' | 'list'; id: string } = { kind: 'space', id: fx.spaceId },
) {
  const { response } = await core.createDoc(fx.ctx, { title: 'Editable doc', location: DocLocation.parse(location), contentMd }, key());
  return response;
}

async function traces() {
  const [operations] = await testDb.db.select({ total: count() }).from(docOperations).where(eq(docOperations.workspaceId, fx.workspaceId));
  const [activities] = await testDb.db
    .select({ total: count() })
    .from(activity)
    .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.operation, 'edit_doc')));
  const [keys] = await testDb.db
    .select({ total: count() })
    .from(idempotencyKeys)
    .where(and(eq(idempotencyKeys.workspaceId, fx.workspaceId), eq(idempotencyKeys.operation, 'edit_doc')));
  const jobs = await testDb.db.execute(sql`select count(*)::int as total from pgboss.job where name = 'doc-ops' and data->>'workspaceId' = ${fx.workspaceId}`);
  return { operations: operations?.total, activities: activities?.total, keys: keys?.total, jobs: jobs.rows[0]?.['total'] };
}

describe('[core:doc-edit-enqueues] edit_doc validates, queues, and charges append_to_doc quota', () => {
  it('[core:doc-edit-enqueues] queues targeted replace and delete edits, full replacement, records activity without text, and activates agentEditors', async () => {
    const doc = await newDoc();
    const agent = await grant();
    const firstKey = key();

    const result = await core.editDoc(
      { ...agent.ctx, traceId: TRACE },
      doc.ref,
      {
        edits: [
          { oldText: 'Old sentence in section 1.', newText: 'New sentence in section 1.' },
          { oldText: '\n\nPassage to remove.', newText: '' },
        ],
      },
      firstKey,
    );

    expect(result.replayed).toBe(false);
    expect(result.response).toMatchObject({ id: doc.id, ref: doc.ref, status: 'queued' });
    const [op] = await testDb.db.select().from(docOperations).where(eq(docOperations.id, result.response.operationId));
    expect(op).toMatchObject({
      workspaceId: fx.workspaceId,
      docItemId: doc.id,
      actorId: fx.agentActorId,
      sessionId: agent.sessionId,
      kind: 'edit',
      key: firstKey,
      contentMd: '',
      payload: {
        mode: 'replace_text',
        edits: [
          { oldText: 'Old sentence in section 1.', newText: 'New sentence in section 1.', replaceAll: false },
          { oldText: '\n\nPassage to remove.', newText: '', replaceAll: false },
        ],
      },
      traceId: TRACE,
      appliedAt: null,
      errorCode: null,
    });
    const [entry] = await testDb.db
      .select()
      .from(activity)
      .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.operation, 'edit_doc')));
    expect(entry).toMatchObject({
      actorId: fx.agentActorId,
      itemId: doc.id,
      before: null,
      after: { operationId: result.response.operationId },
      revision: null,
      traceId: TRACE,
      sessionId: agent.sessionId,
    });
    expect((await sessionUsage(testDb.db, agent.sessionId)).used.append_to_doc).toBe(1);
    expect((await core.getDoc(fx.ctx, doc.id)).agentEditors.map((editor) => editor.actorId)).toEqual([fx.agentActorId]);

    const replay = await core.editDoc(
      agent.ctx,
      doc.ref,
      {
        edits: [
          { oldText: 'Old sentence in section 1.', newText: 'New sentence in section 1.' },
          { oldText: '\n\nPassage to remove.', newText: '' },
        ],
      },
      firstKey,
    );
    expect(replay).toEqual({ replayed: true, response: result.response });
    expect((await sessionUsage(testDb.db, agent.sessionId)).used.append_to_doc).toBe(1);

    const chained = await core.editDoc(agent.ctx, doc.id, { edits: [{ oldText: 'New sentence in section 1.', newText: 'Final sentence.' }] }, key());
    expect(chained.replayed).toBe(false);

    await core.appendToDoc(agent.ctx, doc.id, { contentMd: 'More, one block.' }, key());
    await core.editDoc(agent.ctx, doc.id, { contentMd: '' }, key());
    expect((await sessionUsage(testDb.db, agent.sessionId)).used.append_to_doc).toBe(4);
  });

  it('[core:doc-edit-enqueues] pre-flight refuses text_not_found, ambiguous_match, and too_big without writing', async () => {
    const doc = await newDoc('A text repeated and repeated.\n\nAnother paragraph.');
    const agent = await grant();

    expect(await domainErrorOf(core.editDoc(agent.ctx, doc.id, { edits: [{ oldText: 'absent', newText: 'x' }] }, key()))).toEqual({
      kind: 'validation',
      issues: [{ path: ['edits', 0, 'oldText'], code: 'text_not_found' }],
    });
    expect(await domainErrorOf(core.editDoc(agent.ctx, doc.id, { edits: [{ oldText: 'repeated', newText: 'unique' }] }, key()))).toEqual({
      kind: 'validation',
      issues: [{ path: ['edits', 0, 'oldText'], code: 'ambiguous_match' }],
    });

    const nearLimit = await newDoc(`y${'x'.repeat(DOC_MAX_BYTES - 10)}`);
    expect(await domainErrorOf(core.editDoc(agent.ctx, nearLimit.id, { edits: [{ oldText: 'y', newText: 'z'.repeat(20) }] }, key()))).toEqual({
      kind: 'validation',
      issues: [{ path: ['edits'], code: 'too_big' }],
    });

    await core.editDoc(agent.ctx, doc.id, { contentMd: 'z'.repeat(DOC_MAX_BYTES - 5) }, key());
    expect(await domainErrorOf(core.appendToDoc(agent.ctx, doc.id, { contentMd: 'excede' }, key()))).toEqual({
      kind: 'validation',
      issues: [{ path: ['contentMd'], code: 'too_big' }],
    });

    expect(await traces()).toEqual({ operations: 1, activities: 1, keys: 1, jobs: 1 });
  });

  it('[core:doc-edit-enqueues] enforces agent-only access, the places, the docs:write scope, archived/deleted, and "Local only" scope', async () => {
    const folder = await createFolder(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId });
    const inSpace = await newDoc('In the space');
    const inFolder = await newDoc('In the folder', { kind: 'folder', id: folder.id });
    expect(await domainErrorOf(core.editDoc(fx.ctx, inSpace.id, { contentMd: 'Person.' }, key()))).toEqual({ kind: 'forbidden' });

    const limited = await grant({ root: { kind: 'folder', id: folder.id } });
    expect(await domainErrorOf(core.editDoc(limited.ctx, inSpace.id, { contentMd: 'Outside.' }, key()))).toEqual({ kind: 'not_found', resource: 'doc' });
    await core.editDoc(limited.ctx, inFolder.id, { contentMd: 'Inside.' }, key());
    const withoutScope = await grant({ scopes: ['tasks:write'] });
    expect(await domainErrorOf(core.editDoc(withoutScope.ctx, inFolder.id, { contentMd: 'No scope.' }, key()))).toEqual({ kind: 'forbidden', scope: 'docs:write' });

    await testDb.db.update(items).set({ archivedAt: sql`now()` }).where(eq(items.id, inFolder.id));
    await testDb.db.execute(sql`update agent_sessions set ended_at = now() where workspace_id = ${fx.workspaceId}`);
    const full = await grant();
    expect(await domainErrorOf(core.editDoc(full.ctx, inFolder.id, { contentMd: 'Archived.' }, key()))).toEqual({ kind: 'not_found', resource: 'doc' });
  });
});

describe('[core:doc-edit-enqueues] edits without effect and edits too big to store', () => {
  it('[core:doc-edit-enqueues] an edit that leaves the doc as it is, or too big for the stored payload, is refused with no trace', async () => {
    const doc = await newDoc('# Plan\n\nText.');
    const agent = await grant();

    expect(await domainErrorOf(core.editDoc(agent.ctx, doc.id, { contentMd: '# Plan\n\nText.\n' }, key()))).toEqual({
      kind: 'validation',
      issues: [{ path: ['contentMd'], code: 'no_change' }],
    });
    expect(
      await domainErrorOf(
        core.editDoc(agent.ctx, doc.ref, { edits: [{ oldText: 'Text.', newText: 'Other.' }, { oldText: 'Other.', newText: 'Text.' }] }, key()),
      ),
    ).toEqual({ kind: 'validation', issues: [{ path: ['edits'], code: 'no_change' }] });
    expect(
      await domainErrorOf(
        core.editDoc(agent.ctx, doc.id, { edits: [{ oldText: 'x'.repeat(DOC_MAX_BYTES), newText: 'y'.repeat(DOC_MAX_BYTES) }] }, key()),
      ),
    ).toEqual({ kind: 'validation', issues: [{ path: ['edits'], code: 'too_big' }] });

    expect(await traces()).toEqual({ operations: 0, activities: 0, keys: 0, jobs: 0 });
    expect((await core.editDoc(agent.ctx, doc.id, { contentMd: '# Plan\n\nNew text.' }, key())).response.status).toBe('queued');
    expect((await sessionUsage(testDb.db, agent.sessionId)).used.append_to_doc).toBe(1);
  });
});
