import { AppendToDocToolOutput, CreateDocToolOutput, EditDocToolOutput } from '@physalis/contracts';
import { createCore, type ApiCore } from '@physalis/core';
import { buildWorld, newAgentGrant, newReadToken, openTestDb, sessionUsage, type TestDb, type World } from '@physalis/testing';
import { McpError } from '@modelcontextprotocol/sdk/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { movableClock } from '../../../../test-kit/fake-core.ts';
import { connectClient, errorOf, recordingJobQueue, startApi, structured, jsonOf, type RunningApi } from '../../../../test-kit/mcp-kit.ts';

const clock = movableClock(new Date());
const queue = recordingJobQueue();

let testDb: TestDb;
let core: ApiCore;
let api: RunningApi;
let tightApi: RunningApi;
let world: World;

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db, { jobQueue: queue });
  api = await startApi(core, clock);
  tightApi = await startApi(core, clock, { responseTokenLimit: 300 });
  world = await buildWorld(testDb);
});

afterAll(async () => {
  await tightApi.close();
  await api.close();
  await testDb.dispose();
});

const TRACE_PATTERN = /^[0-9a-f]{32}$/;
const Failure = z.object({ error: z.object({ code: z.string(), details: z.object({ resource: z.string() }).optional(), traceId: z.string() }) });

async function createDocActivity(docId: string) {
  const { rows } = await testDb.pool.query<{ actor_id: string; session_id: string | null; trace_id: string }>(
    "SELECT actor_id, session_id, trace_id FROM activity WHERE workspace_id = $1 AND operation = 'create_doc' AND item_id = $2",
    [world.fx.workspaceId, docId],
  );
  return rows.map((row) => ({ actorId: row.actor_id, sessionId: row.session_id, traceId: row.trace_id }));
}

async function operationsOf(docId: string) {
  const { rows } = await testDb.pool.query<{ id: string; actor_id: string; session_id: string | null; kind: string; key: string; content_md: string; payload: unknown; trace_id: string | null; applied_at: Date | null }>(
    'SELECT id, actor_id, session_id, kind, key, content_md, payload, trace_id, applied_at FROM doc_operations WHERE doc_item_id = $1',
    [docId],
  );
  return rows.map((row) => ({ id: row.id, actorId: row.actor_id, sessionId: row.session_id, kind: row.kind, key: row.key, contentMd: row.content_md, payload: row.payload, traceId: row.trace_id, appliedAt: row.applied_at }));
}

async function readFailure(read: () => Promise<unknown>) {
  try {
    await read();
  } catch (error) {
    if (error instanceof McpError) return { code: error.code, data: Failure.parse(error.data).error };
    throw error;
  }
  throw new Error('the read should have failed');
}

describe('[mcp:docs-by-real-core] create_doc', () => {
  it('[mcp:docs-by-real-core] creates the synchronous doc with the text, the session and the trace in the activity and the quota debited; repeating the key returns the stored response', async () => {
    const { grant, agentActorId } = await newAgentGrant(testDb, world, { now: clock.now() });
    const mcp = await connectClient(api.mcpUrl, grant.token);
    try {
      const args = { title: 'Agent notes', location: { kind: 'list', id: world.listDirect }, contentMd: 'First **text**.', idempotencyKey: 'doc-create-1' };

      const reply = await mcp.call('create_doc', args);
      const created = structured(reply, CreateDocToolOutput);
      const again = structured(await mcp.call('create_doc', args), CreateDocToolOutput);

      expect(created).toMatchObject({ revision: 1, replayed: false });
      expect(created.trace_id).toMatch(TRACE_PATTERN);
      expect(jsonOf(reply)).toContain(`"ref":"${created.ref}"`);
      expect(again).toMatchObject({ id: created.id, ref: created.ref, replayed: true });
      const doc = await core.getDoc(world.fx.ctx, created.ref);
      expect(doc).toMatchObject({ title: 'Agent notes', contentMd: 'First **text**.', location: { kind: 'list', id: world.listDirect }, createdByActorId: agentActorId });
      expect(await createDocActivity(created.id)).toEqual([{ actorId: agentActorId, sessionId: grant.sessionId, traceId: created.trace_id }]);
      expect((await sessionUsage(testDb.db, grant.sessionId)).used.create_doc).toBe(1);
    } finally {
      await mcp.close();
    }
  });

  it('[mcp:docs-by-real-core] a location in another space outside the places is not_found; a read-only connection is forbidden with the scope; none of it writes', async () => {
    const rooted = await newAgentGrant(testDb, world, { now: clock.now(), root: { kind: 'space', id: world.otherSpace } });
    const reader = await newReadToken(core, world, testDb, undefined, clock.now());
    const mcp = await connectClient(api.mcpUrl, rooted.grant.token);
    const readOnly = await connectClient(api.mcpUrl, reader.token);
    try {
      const outside = errorOf(await mcp.call('create_doc', { title: 'Outside', location: { kind: 'list', id: world.listDirect }, idempotencyKey: 'doc-outside-1' }));
      expect(outside).toMatchObject({ code: 'not_found', details: { resource: 'list' } });
      const inside = structured(await mcp.call('create_doc', { title: 'Inside', location: { kind: 'list', id: world.listInOtherSpace }, idempotencyKey: 'doc-inside-1' }), CreateDocToolOutput);
      const sessionless = errorOf(await readOnly.call('create_doc', { title: 'No session', location: { kind: 'list', id: world.listInOtherSpace }, idempotencyKey: 'doc-reader-1' }));
      expect(sessionless).toMatchObject({ code: 'forbidden', details: { scope: 'docs:write' } });
      expect((await core.listDocs(world.fx.ctx, { listId: world.listInOtherSpace })).items.map((doc) => doc.id)).toEqual([inside.id]);
      expect((await sessionUsage(testDb.db, rooted.grant.sessionId)).used.create_doc).toBe(1);
    } finally {
      await readOnly.close();
      await mcp.close();
    }
  });
});

describe('[mcp:docs-by-real-core] append_to_doc', () => {
  it('[mcp:docs-by-real-core] enqueues the operation (pending, with the trace_id, the session and the job) and the repetition with the same key duplicates nothing', async () => {
    const { grant, agentActorId } = await newAgentGrant(testDb, world, { now: clock.now() });
    const existing = (await core.createDoc(world.fx.ctx, { title: "The person's doc", location: { kind: 'space', id: world.space }, contentMd: "The person's text." }, 'doc-of-the-person-1')).response;
    const mcp = await connectClient(api.mcpUrl, grant.token);
    try {
      const jobsBefore = queue.jobs.length;
      const args = { doc: existing.ref, contentMd: 'Agent text.', idempotencyKey: 'doc-attachment-1' };

      const reply = await mcp.call('append_to_doc', args);
      const queued = structured(reply, AppendToDocToolOutput);
      const again = structured(await mcp.call('append_to_doc', args), AppendToDocToolOutput);

      expect(queued).toMatchObject({ id: existing.id, ref: existing.ref, status: 'queued', replayed: false });
      expect(queued.trace_id).toMatch(TRACE_PATTERN);
      expect(jsonOf(reply)).toContain('"status":"queued"');
      expect(jsonOf(reply)).toContain(`"operationId":"${queued.operationId}"`);
      expect(again).toMatchObject({ operationId: queued.operationId, replayed: true });
      const operations = await operationsOf(existing.id);
      expect(operations).toHaveLength(1);
      expect(operations[0]).toMatchObject({
        id: queued.operationId,
        actorId: agentActorId,
        sessionId: grant.sessionId,
        kind: 'append',
        key: 'doc-attachment-1',
        contentMd: 'Agent text.',
        traceId: queued.trace_id,
        appliedAt: null,
      });
      expect(queue.jobs).toHaveLength(jobsBefore + 1);
      expect(queue.jobs[jobsBefore]).toMatchObject({
        queue: 'doc-ops',
        payload: { workspaceId: world.fx.workspaceId, docItemId: existing.id, operationId: queued.operationId },
      });
      expect((await core.getDoc(world.fx.ctx, existing.id)).contentMd).toBe("The person's text.");
      expect((await sessionUsage(testDb.db, grant.sessionId)).used.append_to_doc).toBe(1);
    } finally {
      await mcp.close();
    }
  });

  it('[mcp:docs-by-real-core] doc outside the token root, from another workspace or nonexistent is the same not_found, without writing an operation or debiting', async () => {
    const rooted = await newAgentGrant(testDb, world, { now: clock.now(), root: { kind: 'space', id: world.otherSpace } });
    const inOtherSpace = (await core.createDoc(world.fx.ctx, { title: 'Doc from the other space', location: { kind: 'space', id: world.otherSpace }, contentMd: 'Text.' }, 'doc-other-space-1')).response;
    const outside = (await core.createDoc(world.fx.ctx, { title: 'Doc outside the root', location: { kind: 'space', id: world.space }, contentMd: 'Text.' }, 'doc-outside-root-1')).response;
    const strangers = (await core.createDoc(world.stranger.fx.ctx, { title: 'Foreign doc', location: { kind: 'space', id: world.stranger.fx.spaceId }, contentMd: 'Secret.' }, 'doc-foreign-1')).response;
    const mcp = await connectClient(api.mcpUrl, rooted.grant.token);
    try {
      for (const doc of [outside.id, outside.ref, strangers.id, 'DOC-999999']) {
        const error = errorOf(await mcp.call('append_to_doc', { doc, contentMd: 'Intrusion.', idempotencyKey: `attachment-outside-${doc}` }));
        expect({ code: error.code, details: error.details }).toEqual({ code: 'not_found', details: { resource: 'doc' } });
      }
      expect(await operationsOf(outside.id)).toEqual([]);
      expect((await sessionUsage(testDb.db, rooted.grant.sessionId)).used.append_to_doc).toBe(0);
      expect(structured(await mcp.call('append_to_doc', { doc: inOtherSpace.ref, contentMd: 'Inside.', idempotencyKey: 'attachment-inside-1' }), AppendToDocToolOutput).status).toBe('queued');
    } finally {
      await mcp.close();
    }
  });
});

describe('[mcp:docs-by-real-core] edit_doc', () => {
  it('[mcp:docs-by-real-core] enqueues an edit operation (with payload, activity and append_to_doc quota), replays on repeat key, and refuses missing/ambiguous matches without charging', async () => {
    const { grant, agentActorId } = await newAgentGrant(testDb, world, { now: clock.now() });
    const existing = (await core.createDoc(world.fx.ctx, { title: 'Editable doc', location: { kind: 'space', id: world.space }, contentMd: 'Section 1: Version A.\n\nRepeated. Repeated.' }, 'doc-edit-setup-1')).response;
    const mcp = await connectClient(api.mcpUrl, grant.token);
    try {
      const jobsBefore = queue.jobs.length;
      const missing = errorOf(await mcp.call('edit_doc', { doc: existing.ref, edits: [{ oldText: 'Does not exist', newText: 'New' }], idempotencyKey: 'doc-edit-miss-1' }));
      expect(missing.code).toBe('validation');

      const ambiguous = errorOf(await mcp.call('edit_doc', { doc: existing.ref, edits: [{ oldText: 'Repeated', newText: 'Unique' }], idempotencyKey: 'doc-edit-amb-1' }));
      expect(ambiguous.code).toBe('validation');
      expect((await sessionUsage(testDb.db, grant.sessionId)).used.append_to_doc).toBe(0);

      const args = { doc: existing.ref, edits: [{ oldText: 'Version A.', newText: 'Version B.' }], idempotencyKey: 'doc-edit-ok-1' };
      const reply = await mcp.call('edit_doc', args);
      const queued = structured(reply, EditDocToolOutput);
      const again = structured(await mcp.call('edit_doc', args), EditDocToolOutput);

      expect(queued).toMatchObject({ id: existing.id, ref: existing.ref, status: 'queued', replayed: false });
      expect(queued.trace_id).toMatch(TRACE_PATTERN);
      expect(jsonOf(reply)).toContain(`"ref":"${existing.ref}","operationId":"${queued.operationId}","status":"queued"`);
      expect(again).toMatchObject({ operationId: queued.operationId, replayed: true });
      const operations = await operationsOf(existing.id);
      expect(operations).toHaveLength(1);
      expect(operations[0]).toMatchObject({
        id: queued.operationId,
        actorId: agentActorId,
        sessionId: grant.sessionId,
        kind: 'edit',
        key: 'doc-edit-ok-1',
        payload: { mode: 'replace_text', edits: [{ oldText: 'Version A.', newText: 'Version B.', replaceAll: false }] },
        traceId: queued.trace_id,
        appliedAt: null,
      });
      expect(queue.jobs).toHaveLength(jobsBefore + 1);
      expect(queue.jobs[jobsBefore]).toMatchObject({
        queue: 'doc-ops',
        payload: { workspaceId: world.fx.workspaceId, docItemId: existing.id, operationId: queued.operationId },
      });
      expect((await sessionUsage(testDb.db, grant.sessionId)).used.append_to_doc).toBe(1);
    } finally {
      await mcp.close();
    }
  });
});

describe('[mcp:docs-by-real-core] resource app://doc/DOC-n', () => {
  it('[mcp:docs-by-real-core] reads the projection with the header only with the read token (without session) and warns when an agent has a pending operation', async () => {
    const writer = await newAgentGrant(testDb, world, { now: clock.now() });
    const reader = await newReadToken(core, world, testDb, undefined, clock.now());
    const doc = (await core.createDoc(world.fx.ctx, { title: 'Doc to read', location: { kind: 'space', id: world.space }, contentMd: '# Title\n\nDoc body.' }, 'doc-read-1')).response;
    const writing = await connectClient(api.mcpUrl, writer.grant.token);
    const reading = await connectClient(api.mcpUrl, reader.token);
    try {
      const calm = await reading.readResource(`app://doc/${doc.ref}`);
      expect(calm.mimeType).toBe('text/markdown');
      expect(calm.text).toContain(`# ${doc.ref} · Doc to read`);
      expect(calm.text).toContain(`- Location: space \`${world.space}\``);
      expect(calm.text).toContain('# Title\n\nDoc body.');
      expect(calm.text).not.toContain('Warning');

      await writing.call('append_to_doc', { doc: doc.ref, contentMd: 'Pending.', idempotencyKey: 'doc-read-attachment-1' });
      const busy = await reading.readResource(`app://doc/${doc.ref}`);

      expect(busy.text).toContain('an agent is editing this doc right now');
      expect(busy.text).toContain('# Title\n\nDoc body.');
      const templates = await reading.client.listResourceTemplates();
      expect(templates.resourceTemplates.map((template) => template.uriTemplate)).toEqual(['app://doc/{ref}']);
      expect((await reading.client.listResources()).resources).toEqual([]);
    } finally {
      await reading.close();
      await writing.close();
    }
  });

  it('[mcp:docs-by-real-core] the long text comes cut at the limit, with the ?offset= instruction, and the parts together are the whole projection', async () => {
    const reader = await newReadToken(core, world, testDb, undefined, clock.now());
    const body = Array.from({ length: 80 }, (_, i) => `Paragraph ${String(i)} with accents, 😀 and filler text.`).join('\n\n');
    const doc = (await core.createDoc(world.fx.ctx, { title: 'Long doc', location: { kind: 'space', id: world.space }, contentMd: body }, 'doc-long-1')).response;
    const mcp = await connectClient(tightApi.mcpUrl, reader.token);
    try {
      let joined = '';
      let uri = `app://doc/${doc.ref}`;
      let rounds = 0;
      for (; rounds < 50; rounds += 1) {
        const { text } = await mcp.readResource(uri);
        const range = /characters (\d+)–(\d+) of (\d+)/.exec(text);
        const next = /`app:\/\/doc\/DOC-\d+\?offset=(\d+)`/.exec(text);
        const piece = text.split('\n\n').slice(1).join('\n\n').replace(/\n\nText cut[\s\S]*$/, '');
        expect(Number(range?.[3])).toBe(body.length);
        joined += piece;
        if (next === null) break;
        uri = `app://doc/${doc.ref}?offset=${String(next[1])}`;
      }
      expect(rounds).toBeGreaterThan(2);
      expect(joined).toBe(body);
      const beyond = await readFailure(() => mcp.readResource(`app://doc/${doc.ref}?offset=${String(body.length + 1)}`));
      expect(beyond.code).toBe(-32602);
    } finally {
      await mcp.close();
    }
  });

  it('[mcp:docs-by-real-core] doc outside the token root, archived, from another workspace or nonexistent is not_found (-32002) with the ErrorResponse and the trace_id in data', async () => {
    const rooted = await newReadToken(core, world, testDb, { kind: 'space', id: world.otherSpace }, clock.now());
    const outside = (await core.createDoc(world.fx.ctx, { title: 'Outside the root', location: { kind: 'space', id: world.space }, contentMd: 'Text.' }, 'doc-res-outside-1')).response;
    let strangers = (await core.createDoc(world.stranger.fx.ctx, { title: 'Foreign', location: { kind: 'space', id: world.stranger.fx.spaceId }, contentMd: 'Secret.' }, 'doc-res-foreign-0')).response;
    for (let n = 1; n <= 20; n += 1) {
      strangers = (await core.createDoc(world.stranger.fx.ctx, { title: `Foreign ${String(n)}`, location: { kind: 'space', id: world.stranger.fx.spaceId }, contentMd: 'Secret.' }, `doc-res-foreign-${String(n)}`)).response;
    }
    const archived = (await core.createDoc(world.fx.ctx, { title: 'Archived', location: { kind: 'space', id: world.otherSpace }, contentMd: 'Text.' }, 'doc-res-arch-1')).response;
    await testDb.pool.query('UPDATE items SET archived_at = now() WHERE id = $1', [archived.id]);
    const mcp = await connectClient(api.mcpUrl, rooted.token);
    try {
      for (const ref of [outside.ref, strangers.ref, archived.ref, 'DOC-999999']) {
        const failure = await readFailure(() => mcp.readResource(`app://doc/${ref}`));
        expect(failure.code, ref).toBe(-32002);
        expect(failure.data).toMatchObject({ code: 'not_found', details: { resource: 'doc' } });
        expect(failure.data.traceId).toMatch(TRACE_PATTERN);
      }
      const invalid = await readFailure(() => mcp.readResource('app://doc/no-ref'));
      expect(invalid.code).toBe(-32602);
    } finally {
      await mcp.close();
    }
  });
});
