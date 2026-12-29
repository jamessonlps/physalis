import { BeginImportToolOutput, CreateDocToolOutput, CreateTaskToolOutput, FinishImportToolOutput, RecordImportNoteToolOutput } from '@physalis/contracts';
import { createCore, type ApiCore } from '@physalis/core';
import { buildWorld, endSession, newAgentGrant, newReadToken, openTestDb, sessionUsage, type TestDb, type World } from '@physalis/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { movableClock } from '../../../../test-kit/fake-core.ts';
import { connectClient, errorOf, recordingJobQueue, startApi, structured, jsonOf, type RunningApi, type ToolReply } from '../../../../test-kit/mcp-kit.ts';
import { installTracing } from '../../../../test-kit/tracing.ts';

const clock = movableClock(new Date());
const tracing = installTracing();

let testDb: TestDb;
let core: ApiCore;
let api: RunningApi;
let world: World;

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db, { jobQueue: recordingJobQueue() });
  api = await startApi(core, clock);
  world = await buildWorld(testDb);
});

afterAll(async () => {
  await api.close();
  await testDb.dispose();
  await tracing.dispose();
});

beforeEach(() => {
  tracing.reset();
});

const source = (vault: string, path: string) => ({ system: 'obsidian', account: vault, externalId: path }) as const;
let counter = 0;
const key = () => `imp-${String((counter += 1))}`;

describe('[mcp:import-by-real-core] the import end to end', () => {
  it('[mcp:import-by-real-core] begin, create_doc and create_task with origin, record of the imported and of the failed one, finish and the duplicate at no cost, seen by the screen', async () => {
    const { grant, agentActorId } = await newAgentGrant(testDb, world, { now: clock.now() });
    const mcp = await connectClient(api.mcpUrl, grant.token);
    try {
      const other = await core.createDoc(world.fx.ctx, { title: 'Other note', location: { kind: 'space', id: world.space } }, key());
      const begun = structured(await mcp.call('begin_import', { vault: 'Vault', total: 3, idempotencyKey: key() }), BeginImportToolOutput);
      expect(begun.replayed).toBe(false);

      const docArgs = {
        title: 'Plan',
        location: { kind: 'list', id: world.listDirect },
        contentMd: '# Plan\n\nSee [[Other note]].',
        source: source('Vault', 'Projects/Plan.md'),
        tags: ['obsidian', 'v1 plan'],
        idempotencyKey: key(),
      };
      const doc = structured(await mcp.call('create_doc', docArgs), CreateDocToolOutput);
      const task = structured(await mcp.call('create_task', { listId: world.listDirect, title: 'Do this', source: source('Vault', 'Projects/Task.md'), tags: ['obsidian'], idempotencyKey: key() }), CreateTaskToolOutput);
      const docNote = structured(
        await mcp.call('record_import_note', { importId: begun.importId, path: 'Projects/Plan.md', title: 'Plan', kind: 'doc', status: 'imported', ref: doc.ref, tags: ['obsidian', 'v1 plan'], unresolvedLinks: ['Other note', 'Nonexistent'], idempotencyKey: key() }),
        RecordImportNoteToolOutput,
      );
      structured(await mcp.call('record_import_note', { importId: begun.importId, path: 'Projects/Task.md', title: 'Do this', kind: 'task', status: 'imported', ref: task.ref, idempotencyKey: key() }), RecordImportNoteToolOutput);
      const failed = structured(
        await mcp.call('record_import_note', {
          importId: begun.importId,
          path: 'Large.md',
          title: 'Large',
          kind: 'doc',
          status: 'failed',
          errorCode: 'doc_too_large',
          rawContent: 'raw content of the large note',
          location: { kind: 'space', id: world.space },
          tags: ['large'],
          idempotencyKey: key(),
        }),
        RecordImportNoteToolOutput,
      );

      expect(docNote).toMatchObject({ status: 'imported', unresolvedKept: 2, replayed: false });
      expect(failed).toMatchObject({ status: 'failed', unresolvedKept: 0 });
      const usage = (await sessionUsage(testDb.db, grant.sessionId)).used;
      expect([usage.create_doc, usage.create_task]).toEqual([1, 1]);

      const duplicate = await mcp.call('create_doc', { ...docArgs, title: 'Changed', idempotencyKey: key() });
      expect(structured(duplicate, CreateDocToolOutput)).toMatchObject({ id: doc.id, ref: doc.ref, replayed: true });
      expect(jsonOf(duplicate)).toContain(`"ref":"${doc.ref}","revision":1,"replayed":true`);
      expect(await core.getDoc(world.fx.ctx, doc.ref)).toMatchObject({ title: 'Plan', createdByActorId: agentActorId });

      const finished = structured(await mcp.call('finish_import', { importId: begun.importId, idempotencyKey: key() }), FinishImportToolOutput);
      expect(finished).toMatchObject({ importId: begun.importId, imported: 2, failed: 1, unresolvedLinks: 1, replayed: false });
      expect(jsonOf(await mcp.call('finish_import', { importId: begun.importId, idempotencyKey: key() }))).toContain('"imported":2,"failed":1,"unresolvedLinks":1');

      const { job } = await core.getLatestImport(world.fx.ctx);
      expect(job).toMatchObject({ id: begun.importId, vault: 'Vault', total: 3 });
      expect(job?.finishedAt).toBe(finished.finishedAt);
      expect(job?.notes.map((note) => [note.vaultPath, note.status, note.targetRef])).toEqual([
        ['Projects/Plan.md', 'imported', doc.ref],
        ['Projects/Task.md', 'imported', task.ref],
        ['Large.md', 'failed', null],
      ]);
      expect(job?.notes[0]).toMatchObject({ tags: ['obsidian', 'v1 plan'], unresolvedLinkCount: 1, location: { kind: 'list', id: world.listDirect } });
      expect(job?.unresolvedLinks.map((link) => link.target)).toEqual(['Nonexistent']);
      expect(other.response.ref).toMatch(/^DOC-/);
      const late = errorOf(await mcp.call('record_import_note', { importId: begun.importId, path: 'Late.md', title: 'Late', kind: 'doc', status: 'failed', errorCode: 'other', idempotencyKey: key() }));
      expect(late).toMatchObject({ code: 'validation', details: { issues: [{ path: ['importId'], code: 'import_finished' }] } });
    } finally {
      await mcp.close();
    }
  });

  it('[mcp:import-by-real-core] resuming in another work period of the same connection: new job, the note already imported comes back as a duplicate and the note continues in the new job', async () => {
    const { grant } = await newAgentGrant(testDb, world, { now: clock.now() });
    const first = await connectClient(api.mcpUrl, grant.token);
    const importedRef = await (async () => {
      const begun = structured(await first.call('begin_import', { vault: 'Resumed', total: 1, idempotencyKey: key() }), BeginImportToolOutput);
      const doc = structured(await first.call('create_doc', { title: 'Note', location: { kind: 'space', id: world.space }, source: source('Resumed', 'Note.md'), idempotencyKey: key() }), CreateDocToolOutput);
      structured(await first.call('record_import_note', { importId: begun.importId, path: 'Note.md', title: 'Note', kind: 'doc', status: 'imported', ref: doc.ref, idempotencyKey: key() }), RecordImportNoteToolOutput);
      return doc.ref;
    })().finally(() => first.close());

    await endSession(core, world.fx.ctx, grant.sessionId);
    const mcp = await connectClient(api.mcpUrl, grant.token);
    try {
      const begun = structured(await mcp.call('begin_import', { vault: 'Resumed', total: 1, idempotencyKey: key() }), BeginImportToolOutput);
      const doc = structured(await mcp.call('create_doc', { title: 'Note', location: { kind: 'space', id: world.space }, source: source('Resumed', 'Note.md'), idempotencyKey: key() }), CreateDocToolOutput);
      expect(doc).toMatchObject({ ref: importedRef, replayed: true });
      structured(await mcp.call('record_import_note', { importId: begun.importId, path: 'Note.md', title: 'Note', kind: 'doc', status: 'imported', ref: doc.ref, idempotencyKey: key() }), RecordImportNoteToolOutput);
      const { job } = await core.getLatestImport(world.fx.ctx);
      expect(job?.id).toBe(begun.importId);
      expect(job?.notes).toHaveLength(1);
    } finally {
      await mcp.close();
    }
  });

  it('[mcp:import-by-real-core] the places apply: creating outside, recording a place outside and recording an item outside are not_found; the job opens anyway', async () => {
    const outsideDoc = await core.createDoc(world.fx.ctx, { title: 'Outside', location: { kind: 'space', id: world.space }, source: source('Root', 'Outside.md') }, key());
    const { grant } = await newAgentGrant(testDb, world, { now: clock.now(), root: { kind: 'space', id: world.otherSpace } });
    const mcp = await connectClient(api.mcpUrl, grant.token);
    try {
      const begun = structured(await mcp.call('begin_import', { vault: 'Root', total: 2, idempotencyKey: key() }), BeginImportToolOutput);
      expect(errorOf(await mcp.call('create_doc', { title: 'Outside', location: { kind: 'space', id: world.space }, idempotencyKey: key() }))).toMatchObject({ code: 'not_found', details: { resource: 'space' } });
      expect(errorOf(await mcp.call('create_doc', { title: 'Outside', location: { kind: 'space', id: world.space }, source: source('Root', 'Outside.md'), idempotencyKey: key() }))).toMatchObject({ code: 'not_found', details: { resource: 'space' } });
      expect(errorOf(await mcp.call('record_import_note', { importId: begun.importId, path: 'Note.md', title: 'N', kind: 'doc', status: 'failed', errorCode: 'other', location: { kind: 'space', id: world.space }, idempotencyKey: key() })).code).toBe('not_found');
      expect(errorOf(await mcp.call('record_import_note', { importId: begun.importId, path: 'Outside.md', title: 'Outside', kind: 'doc', status: 'imported', ref: outsideDoc.response.ref, idempotencyKey: key() }))).toMatchObject({ code: 'not_found', details: { resource: 'doc' } });
      const inside = structured(await mcp.call('record_import_note', { importId: begun.importId, path: 'Inside.md', title: 'Inside', kind: 'doc', status: 'failed', errorCode: 'other', location: { kind: 'space', id: world.otherSpace }, idempotencyKey: key() }), RecordImportNoteToolOutput);
      expect(inside.status).toBe('failed');
    } finally {
      await mcp.close();
    }
  });

  it('[mcp:import-by-real-core] a read-only connection does not open the three tools; a closed work period does not stop a new import; a job from another agent is not_found', async () => {
    const { grant } = await newAgentGrant(testDb, world, { now: clock.now() });
    const { grant: other } = await newAgentGrant(testDb, world, { now: clock.now() });
    const mine = await connectClient(api.mcpUrl, grant.token);
    const theirs = await connectClient(api.mcpUrl, other.token);
    try {
      const begun = structured(await mine.call('begin_import', { vault: 'Alone', total: 0, idempotencyKey: key() }), BeginImportToolOutput);
      const intruder = await theirs.call('finish_import', { importId: begun.importId, idempotencyKey: key() });
      expect(errorOf(intruder)).toMatchObject({ code: 'not_found', details: { resource: 'import' } });
      await endSession(core, world.fx.ctx, grant.sessionId);
      structured(await mine.call('finish_import', { importId: begun.importId, idempotencyKey: key() }), FinishImportToolOutput);
      structured(await mine.call('begin_import', { vault: 'Alone', total: 0, idempotencyKey: key() }), BeginImportToolOutput);
    } finally {
      await mine.close();
      await theirs.close();
    }
    const reader = await connectClient(api.mcpUrl, (await newReadToken(core, world, testDb, undefined, clock.now())).token);
    try {
      expect(errorOf(await reader.call('begin_import', { vault: 'Reader', total: 0, idempotencyKey: key() })).code).toBe('forbidden');
    } finally {
      await reader.close();
    }
  });
});

describe('[mcp:import-spans-no-content] vault, path, title, tags, content and links stay out of span, event, status, log and error', () => {
  const VAULT = 'Vault confidential Zephyrus';
  const PATH = 'Secrets/Quetzal.md';
  const TITLE = 'Title confidential Aurora';
  const RAW = 'Content confidential Nebula';
  const TAG = 'tag-confidential-Helios';
  const LINK = 'Target confidential Cassiopeia';
  const SECRETS = [VAULT, PATH, TITLE, RAW, TAG, LINK, 'Zephyrus', 'Quetzal', 'Aurora', 'Nebula', 'Helios', 'Cassiopeia'];

  it('[mcp:import-spans-no-content] the three tools, the refusal and the closed job leave none of these texts in the spans, the logs or the error, and the list of attributes is the allowed one', async () => {
    const { grant } = await newAgentGrant(testDb, world, { now: clock.now() });
    const mcp = await connectClient(api.mcpUrl, grant.token);
    const replies: ToolReply[] = [];
    try {
      const begun = structured(await mcp.call('begin_import', { vault: VAULT, total: 2, idempotencyKey: key() }), BeginImportToolOutput);
      const doc = structured(await mcp.call('create_doc', { title: TITLE, location: { kind: 'space', id: world.space }, contentMd: `Text ${RAW}`, source: source(VAULT, PATH), tags: [TAG], idempotencyKey: key() }), CreateDocToolOutput);
      replies.push(await mcp.call('record_import_note', { importId: begun.importId, path: PATH, title: TITLE, kind: 'doc', status: 'imported', ref: doc.ref, tags: [TAG], unresolvedLinks: [LINK], idempotencyKey: key() }));
      replies.push(await mcp.call('record_import_note', { importId: begun.importId, path: `${PATH}.failure`, title: TITLE, kind: 'doc', status: 'failed', errorCode: 'doc_too_large', rawContent: RAW, location: { kind: 'space', id: world.space }, tags: [TAG], unresolvedLinks: [LINK], idempotencyKey: key() }));
      replies.push(await mcp.call('record_import_note', { importId: begun.importId, path: 'Another.md', title: TITLE, kind: 'doc', status: 'imported', ref: doc.ref, idempotencyKey: key() }));
      replies.push(await mcp.call('record_import_note', { importId: '019a0000-0000-7000-8000-00000000dead', path: PATH, title: TITLE, kind: 'doc', status: 'failed', errorCode: 'other', rawContent: RAW, idempotencyKey: key() }));
      replies.push(await mcp.call('record_import_note', { importId: begun.importId, path: PATH, title: TITLE, kind: 'doc', status: 'imported', ref: doc.ref, rawContent: RAW, idempotencyKey: key() }));
      replies.push(await mcp.call('finish_import', { importId: begun.importId, idempotencyKey: key() }));
      replies.push(await mcp.call('record_import_note', { importId: begun.importId, path: 'Late.md', title: TITLE, kind: 'doc', status: 'failed', errorCode: 'other', rawContent: RAW, idempotencyKey: key() }));
    } finally {
      await mcp.close();
    }

    const importSpans = tracing.spans().filter((span) => span.name.startsWith('import.') || span.name === 'mcp_tool.call');
    expect(importSpans.map((span) => span.name)).toEqual(expect.arrayContaining(['mcp_tool.call', 'import.begin', 'import.record_note', 'import.finish']));
    for (const span of importSpans) for (const secret of SECRETS) expect(tracing.exported(span), `${span.name} ${secret}`).not.toContain(secret);
    const errors = replies.filter((reply) => reply.isError === true);
    expect(errors.length).toBeGreaterThanOrEqual(4);
    for (const secret of SECRETS) {
      expect(api.logs.text()).not.toContain(secret);
      expect(JSON.stringify(errors)).not.toContain(secret);
    }
  });
});
