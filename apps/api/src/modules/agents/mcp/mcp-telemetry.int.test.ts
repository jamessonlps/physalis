import { AttachFileToolOutput, CreateDocToolOutput, CreateTaskToolOutput, LinkDocToolOutput, MCP_TOOL_NAMES, SearchToolOutput } from '@physalis/contracts';
import { createCore, type ApiCore } from '@physalis/core';
import { activityTraceIds, buildWorld, insertFileRow, KEYWORD, connectionRows, newAgentGrant, openTestDb, type TestDb, type World } from '@physalis/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { movableClock } from '../../../../test-kit/fake-core.ts';
import { assertTextEqualsStructured, connectClient, errorOf, rawPost, recordingJobQueue, startApi, structured, jsonOf, type RunningApi, type ToolReply } from '../../../../test-kit/mcp-kit.ts';
import { installTracing } from '../../../../test-kit/tracing.ts';

const IMPORT_TOOLS: readonly string[] = ['begin_import', 'record_import_note', 'finish_import', 'set_task_tags', 'set_task_fields', 'update_checklist', 'set_task_parent', 'get_session', 'list_hierarchy', 'list_actors', 'list_tags', 'get_list', 'list_docs', 'list_comments', 'get_task_activity', 'list_doc_versions', 'get_doc_version'];

const clock = movableClock(new Date());
const tracing = installTracing();

let testDb: TestDb;
let core: ApiCore;
let api: RunningApi;
let world: World;

beforeAll(async () => {
  testDb = await openTestDb();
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

const TRACE_PATTERN = /^[0-9a-f]{32}$/;
const traceOf = (reply: ToolReply) => (reply.isError === true ? errorOf(reply).traceId : z.object({ trace_id: z.string() }).parse(reply.structuredContent).trace_id);

const RpcToolReply = z.object({ result: z.object({ content: z.array(z.unknown()), structuredContent: z.record(z.string(), z.unknown()) }) });

async function rawToolCall(token: string, name: string, args: Record<string, unknown>, headers: Record<string, string> = {}) {
  const reply = await rawPost(api.port, {
    headers: { Authorization: `Bearer ${token}`, ...headers },
    body: { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name, arguments: args } },
  });
  return { status: reply.status, headerTraceId: reply.headers['x-trace-id'], structured: assertTextEqualsStructured(RpcToolReply.parse(JSON.parse(reply.body)).result).structuredContent };
}

describe('[mcp:trace-id-in-response] every response carries the trace_id', () => {
  it('[mcp:trace-id-in-response] the response trace_id is the tool span’s, in the body, in the text and in the error', async () => {
    const { grant } = await newAgentGrant(testDb, world, { now: clock.now() });
    const mcp = await connectClient(api.mcpUrl, grant.token);
    try {
      const ok = await mcp.call('search', { q: KEYWORD });
      const failed = await mcp.call('get_item', { id: world.stranger.task.id });

      for (const reply of [ok, failed]) {
        expect(traceOf(reply)).toMatch(TRACE_PATTERN);
        expect(jsonOf(reply)).toContain(traceOf(reply));
      }
      expect(traceOf(ok)).not.toBe(traceOf(failed));
      const toolSpans = tracing.spansNamed('mcp_tool.call');
      expect(toolSpans.map((span) => span.spanContext().traceId)).toEqual([traceOf(ok), traceOf(failed)]);
    } finally {
      await mcp.close();
    }
  });

  it('[mcp:trace-id-in-response] the write records the same response trace_id in the activity', async () => {
    const { grant } = await newAgentGrant(testDb, world, { now: clock.now() });
    const mcp = await connectClient(api.mcpUrl, grant.token);
    try {
      const reply = await mcp.call('create_task', { listId: world.listDirect, title: 'Com trace', idempotencyKey: 'trace-1' });
      structured(reply, CreateTaskToolOutput);

      expect(await activityTraceIds(testDb.db, world.fx.workspaceId)).toContain(traceOf(reply));
    } finally {
      await mcp.close();
    }
  });
});

describe('[mcp:traceparent] the POST’s traceparent continues the trace', () => {
  const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
  const PARENT = '00f067aa0ba902b7';

  it('[mcp:traceparent] the tool and core spans become children of the traceparent, and the response carries its trace_id', async () => {
    const { grant } = await newAgentGrant(testDb, world, { now: clock.now() });

    const call = await rawToolCall(grant.token, 'search', { q: KEYWORD }, { traceparent: `00-${TRACE}-${PARENT}-01` });

    expect(call.status).toBe(200);
    expect(structured({ content: [], structuredContent: call.structured }, SearchToolOutput).trace_id).toBe(TRACE);
    const [toolSpan] = tracing.spansNamed('mcp_tool.call');
    const coreSpans = tracing.spansNamed('search.hybrid');
    expect(toolSpan?.spanContext().traceId).toBe(TRACE);
    expect(toolSpan?.parentSpanContext?.spanId).toBe(PARENT);
    expect(coreSpans).toHaveLength(1);
    expect(coreSpans[0]?.spanContext().traceId).toBe(TRACE);
    expect(coreSpans[0]?.parentSpanContext?.spanId).toBe(toolSpan?.spanContext().spanId);
  });

  it('[mcp:traceparent] the write with traceparent records its trace_id in the activity', async () => {
    const { grant } = await newAgentGrant(testDb, world, { now: clock.now() });

    const call = await rawToolCall(
      grant.token,
      'create_task',
      { listId: world.listDirect, title: 'Continues the trace', idempotencyKey: 'traceparent-1' },
      { traceparent: `00-${TRACE}-${PARENT}-01` },
    );

    expect(call.structured['trace_id']).toBe(TRACE);
    expect(await activityTraceIds(testDb.db, world.fx.workspaceId)).toContain(TRACE);
    const writeSpan = tracing.spansNamed('task.create')[0];
    expect(writeSpan?.spanContext().traceId).toBe(TRACE);
  });

  it('[mcp:traceparent] without traceparent each call opens its own trace', async () => {
    const { grant } = await newAgentGrant(testDb, world, { now: clock.now() });

    const first = await rawToolCall(grant.token, 'search', { q: KEYWORD });
    const second = await rawToolCall(grant.token, 'search', { q: KEYWORD });

    expect(first.structured['trace_id']).toMatch(TRACE_PATTERN);
    expect(first.structured['trace_id']).not.toBe(second.structured['trace_id']);
    expect(first.structured['trace_id']).not.toBe(TRACE);
  });
});

describe('[mcp:spans-no-content] spans and logs without user content or secret', () => {
  it('[mcp:spans-no-content] the tools (except the import ones, in mcp-import.int.test.ts) and the doc resource, with confidential title, description, comment, doc, term and key, leave none of that in a span, event, link, status or log', async () => {
    const { grant } = await newAgentGrant(testDb, world, { now: clock.now() });
    const secrets = [
      'Title confidential Zephyr',
      'Description confidential Orion',
      'term confidential Vega',
      'key-confidential-Altair',
      'Space confidential Lira',
      'Folder confidential Sirius',
      'Comment confidential Antares',
      'Title of doc confidential Rigel',
      'Text of doc confidential Deneb',
      'file-confidential-Canopus.txt',
      'Content confidential Procyon',
    ];
    const [title, description, term, key, spaceName, folderName, commentBody, docTitle, docText, fileName, fileText] = secrets;
    const mcp = await connectClient(api.mcpUrl, grant.token);
    try {
      await mcp.call('search', { q: term });
      const space = structured(await mcp.call('create_space', { name: spaceName, idempotencyKey: `${String(key)}-1` }), z.object({ id: z.string() }));
      const folder = structured(await mcp.call('create_folder', { spaceId: space.id, name: folderName, idempotencyKey: `${String(key)}-2` }), z.object({ id: z.string() }));
      const list = structured(await mcp.call('create_list', { spaceId: space.id, folderId: folder.id, name: spaceName, idempotencyKey: `${String(key)}-3` }), z.object({ id: z.string() }));
      const task = structured(await mcp.call('create_task', { listId: list.id, title, descriptionMd: description, idempotencyKey: `${String(key)}-4` }), CreateTaskToolOutput);
      const seededFile = await insertFileRow(testDb.db, {
        workspaceId: world.fx.workspaceId,
        authorActorId: world.fx.actorId,
        title: String(fileName),
        ref: 'FILE-901',
        state: 'available',
        availableAt: new Date(),
        sizeBytes: 32,
        sha256: 'a'.repeat(64),
      });
      await core.addAttachment(world.fx.ctx, task.id, { fileId: seededFile.item.id }, `${String(key)}-seed`);
      await mcp.call('update_task', { taskId: task.id, expectedRevision: task.revision, changes: { title: `${String(title)} 2`, descriptionMd: description }, idempotencyKey: `${String(key)}-5` });
      await mcp.call('add_comment', { taskId: task.id, bodyMd: commentBody, idempotencyKey: `${String(key)}-8` });
      await mcp.call('add_comment', { taskId: world.stranger.task.id, bodyMd: commentBody, idempotencyKey: `${String(key)}-9` });
      const doc = structured(await mcp.call('create_doc', { title: docTitle, location: { kind: 'space', id: space.id }, contentMd: docText, idempotencyKey: `${String(key)}-10` }), CreateDocToolOutput);
      await mcp.call('append_to_doc', { doc: doc.ref, contentMd: docText, idempotencyKey: `${String(key)}-11` });
      await mcp.call('edit_doc', { doc: doc.ref, edits: [{ oldText: String(docText), newText: `${String(docText)} edited`, replaceAll: true }], idempotencyKey: `${String(key)}-11b` });
      await mcp.call('create_doc', { title: docTitle, location: { kind: 'space', id: world.stranger.fx.spaceId }, contentMd: docText, idempotencyKey: `${String(key)}-12` });
      const plan = structured(
        await mcp.call('propose_plan', { kind: 'archive', title: `${String(title)} plan`, taskIds: [task.id], idempotencyKey: `${String(key)}-13` }),
        z.object({ plan: z.object({ id: z.string() }) }),
      );
      await mcp.call('get_plan', { planId: plan.plan.id });
      await mcp.call('propose_plan', { kind: 'archive', title: `${String(title)} plan`, taskIds: [world.stranger.task.id], idempotencyKey: `${String(key)}-14` });
      expect((await mcp.readResource(`app://doc/${doc.ref}`)).text).toContain(String(docText));
      await mcp.call('get_item', { id: task.id });
      await mcp.call('get_item', { ref: doc.ref });
      await mcp.call('get_context', { ref: task.ref, depth: 2 });
      await mcp.call('get_context', { ref: doc.ref });
      await mcp.call('list_tasks', { listId: list.id, filters: { q: term } });
      const other = structured(await mcp.call('create_task', { listId: list.id, title, idempotencyKey: `${String(key)}-15` }), CreateTaskToolOutput);
      const linked = structured(await mcp.call('link_tasks', { ref: task.ref, otherRef: other.ref, kind: 'blocks', idempotencyKey: `${String(key)}-16` }), z.object({ link: z.object({ id: z.string() }) }));
      await mcp.call('unlink_tasks', { ref: task.ref, linkId: linked.link.id, idempotencyKey: `${String(key)}-17` });
      await mcp.call('set_task_recurrence', { ref: task.ref, recurrence: { rule: { kind: 'daily' }, from: 'due' }, idempotencyKey: `${String(key)}-18` });
      const reminded = structured(
        await mcp.call('add_reminder', { ref: task.ref, trigger: { kind: 'at', at: '2099-01-01T00:00:00Z' }, idempotencyKey: `${String(key)}-19` }),
        z.object({ reminder: z.object({ id: z.string() }) }),
      );
      await mcp.call('remove_reminder', { ref: task.ref, reminderId: reminded.reminder.id, idempotencyKey: `${String(key)}-20` });
      await mcp.call('find_tasks', { listIds: [list.id], due: { overdue: true } });
      await mcp.call('find_tasks', { listIds: [world.stranger.fx.listId] });
      await mcp.call('rename_space', { id: space.id, name: `${String(spaceName)} renamed`, idempotencyKey: `${String(key)}-21` });
      await mcp.call('rename_folder', { id: folder.id, name: `${String(folderName)} renamed`, idempotencyKey: `${String(key)}-22` });
      await mcp.call('rename_list', { id: list.id, name: `${String(spaceName)} list renamed`, idempotencyKey: `${String(key)}-23` });
      await mcp.call('rename_doc', { doc: doc.ref, title: `${String(docTitle)} renamed`, idempotencyKey: `${String(key)}-24` });
      await mcp.call('archive_doc', { ref: doc.ref, idempotencyKey: `${String(key)}-28` });
      await mcp.call('restore_doc', { ref: doc.ref, idempotencyKey: `${String(key)}-29` });
      await mcp.call('delete_doc', { ref: doc.ref, idempotencyKey: `${String(key)}-30` });
      await mcp.call('restore_doc_from_trash', { ref: doc.ref, idempotencyKey: `${String(key)}-31` });
      await mcp.call('move_list', { id: list.id, spaceId: space.id, folderId: folder.id, idempotencyKey: `${String(key)}-32` });
      await mcp.call('move_doc', { doc: doc.ref, location: { kind: 'folder', id: folder.id }, idempotencyKey: `${String(key)}-33` });
      await mcp.call('move_folder', { id: folder.id, spaceId: space.id, parentFolderId: null, idempotencyKey: `${String(key)}-34` });
      await mcp.call('reorder_space', { id: space.id, idempotencyKey: `${String(key)}-35` });
      const attached = structured(await mcp.call('attach_file', { ref: other.ref, fileRef: seededFile.item.ref, idempotencyKey: `${String(key)}-25` }), AttachFileToolOutput);
      await mcp.call('detach_file', { ref: other.ref, attachmentId: attached.attachment.id, idempotencyKey: `${String(key)}-26` });
      const docLinked = structured(await mcp.call('link_doc', { ref: other.ref, doc: doc.ref, idempotencyKey: `${String(key)}-36` }), LinkDocToolOutput);
      await mcp.call('list_references', { ref: other.ref });
      await mcp.call('unlink_doc', { ref: other.ref, linkId: docLinked.link.id, idempotencyKey: `${String(key)}-37` });
      await mcp.call('upload_attachment', { ref: task.ref, name: String(fileName), contentText: String(fileText), idempotencyKey: `${String(key)}-27` });
      await mcp.call('begin_upload', { ref: task.ref, name: String(fileName) });
      await mcp.call('read_attachment', { fileRef: seededFile.item.ref });
      await mcp.call('begin_download', { fileRef: seededFile.item.ref });
      await mcp.call('create_task', { listId: world.stranger.fx.listId, title, idempotencyKey: `${String(key)}-6` });
      await mcp.call('create_task', { listId: 'not-a-uuid', title, descriptionMd: description, idempotencyKey: `${String(key)}-7` });
    } finally {
      await mcp.close();
    }

    const [row] = (await connectionRows(testDb.db)).filter((candidate) => candidate.id === grant.tokenId);
    const spans = tracing.spans();
    expect(tracing.spansNamed('mcp_tool.call').length).toBeGreaterThanOrEqual(12);
    expect(new Set(tracing.spansNamed('mcp_tool.call').map((span) => span.attributes['mcp.tool.name']))).toEqual(new Set(MCP_TOOL_NAMES.filter((name) => !IMPORT_TOOLS.includes(name))));
    const everything = [...spans.map((span) => tracing.exported(span)), api.logs.text()].join('\n');
    for (const secret of [...secrets, grant.token, `Bearer ${grant.token}`, row?.tokenHash ?? 'no-hash']) {
      expect(everything).not.toContain(secret);
    }
    for (const span of tracing.spansNamed('mcp_tool.call')) {
      expect(Object.keys(span.attributes).filter((name) => name !== 'error.type').sort()).toEqual(
        ['feature', 'mcp.tool.description_sha256', 'mcp.tool.name', 'session_id', 'workspace_id'],
      );
      expect(span.attributes['feature']).toBe('mcp');
    }
    const reads = tracing.spansNamed('mcp_resource.read');
    expect(reads).toHaveLength(1);
    expect(Object.keys(reads[0]?.attributes ?? {}).sort()).toEqual(['feature', 'session_id', 'workspace_id']);
  });
});
