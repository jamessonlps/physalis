import {
  AppendToDocResponse,
  conflict,
  CreateDocResponse,
  EditDocResponse,
  forbidden,
  notFound,
  missingScope,
  validation,
  type AppendToDocResponse as AppendToDocOutput,
  type CreateDocResponse as CreateDocOutput,
  type EditDocResponse as EditDocOutput,
} from '@physalis/contracts';
import { DomainFailure, type Core } from '@physalis/core';
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AGENT_ACTOR_ID,
  DOC_ID,
  FOLDER_ID,
  HIERARCHY,
  LIST_IN_FOLDER_ID,
  MCP_TOKEN_ID,
  MCP_TOKEN_TEXT,
  SPACE_ID,
  WORKSPACE_ID,
  AUTH,
} from '../test-kit/fake-core.ts';
import { callTool, createTestMcp, errorOf, listTools, T0 } from '../test-kit/harness.ts';
import { installTracing } from '../test-kit/tracing.ts';

const TRACE_ID = /^[0-9a-f]{32}$/;
const OPERATION_ID = '019a0000-0000-7000-8000-000000006101';
const SECRET_TEXT = 'secret-of-the-text-of-the-doc';
const sessionless = { workspaceId: WORKSPACE_ID, actorId: AGENT_ACTOR_ID, tokenId: MCP_TOKEN_ID };

const created: { readonly response: CreateDocOutput; readonly replayed: boolean } = {
  response: CreateDocResponse.parse({ id: DOC_ID, ref: 'DOC-7', revision: 1 }),
  replayed: false,
};
const queued: { readonly response: AppendToDocOutput; readonly replayed: boolean } = {
  response: AppendToDocResponse.parse({ id: DOC_ID, ref: 'DOC-7', operationId: OPERATION_ID, status: 'queued' }),
  replayed: false,
};
const edited: { readonly response: EditDocOutput; readonly replayed: boolean } = {
  response: EditDocResponse.parse({ id: DOC_ID, ref: 'DOC-7', operationId: OPERATION_ID, status: 'queued' }),
  replayed: false,
};

const withAuth = (): Partial<Core> => ({
  authenticateMcpToken: (token) => Promise.resolve(token === MCP_TOKEN_TEXT ? AUTH : null),
});

const failing = (error: DomainFailure) => () => Promise.reject(error);

describe('[mcp:docs-tools] create_doc', () => {
  let tracing: ReturnType<typeof installTracing> | undefined;

  afterEach(async () => {
    await tracing?.dispose();
    tracing = undefined;
  });

  it('[mcp:docs-tools] passes the location, the title, the text, the key and the clock to createAgentDoc and responds with id, ref, revision, replayed and trace_id', async () => {
    tracing = installTracing();
    const calls: unknown[] = [];
    const { app } = createTestMcp({
      core: {
        createAgentDoc: (...args) => {
          calls.push(args);
          return Promise.resolve({ ...created, replayed: true });
        },
      },
    });

    const result = await callTool(app, 'create_doc', {
      title: '  Plan  ',
      location: { kind: 'space', id: SPACE_ID },
      contentMd: `First text ${SECRET_TEXT}.`,
      idempotencyKey: 'doc-1',
    });

    const traceId = result.structuredContent?.['trace_id'];
    expect(traceId).toMatch(TRACE_ID);
    expect(result.structuredContent).toEqual({ id: DOC_ID, ref: 'DOC-7', revision: 1, replayed: true, trace_id: traceId });
    expect(calls).toEqual([
      [{ ...sessionless, traceId }, { title: 'Plan', location: { kind: 'space', id: SPACE_ID }, contentMd: `First text ${SECRET_TEXT}.` }, 'doc-1', T0],
    ]);
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify({ id: DOC_ID, ref: 'DOC-7', revision: 1, replayed: true, trace_id: traceId }) }]);
    expect(JSON.stringify(result)).not.toContain(SECRET_TEXT);
    expect(JSON.stringify(tracing.spansNamed('mcp_tool.call').map((span) => span.attributes))).not.toContain(SECRET_TEXT);
  });

  it('[mcp:docs-tools] the initial text is empty if absent; without a title, location or key, and with a location of another kind, it is validation without the value', async () => {
    const calls: unknown[] = [];
    const { app } = createTestMcp({
      core: {
        createAgentDoc: (_ctx, input) => {
          calls.push(input);
          return Promise.resolve(created);
        },
      },
    });

    await callTool(app, 'create_doc', { title: 'No text', location: { kind: 'list', id: LIST_IN_FOLDER_ID }, idempotencyKey: 'doc-2' });
    expect(calls).toEqual([{ title: 'No text', location: { kind: 'list', id: LIST_IN_FOLDER_ID }, contentMd: '' }]);

    const invalid = errorOf(await callTool(app, 'create_doc', { title: '   ', location: { kind: 'task', id: SECRET_TEXT } }));
    expect(invalid.code).toBe('validation');
    const paths = (invalid.details?.issues ?? []).map((issue) => issue.path.join('.'));
    expect(paths).toEqual(expect.arrayContaining(['arguments.title', 'arguments.location.kind', 'arguments.idempotencyKey']));
    expect(JSON.stringify(invalid)).not.toContain(SECRET_TEXT);
    expect(calls).toHaveLength(1);
  });

  it('[mcp:docs-tools] core errors become a structured error: a location in a "Local only" space is forbidden, a nonexistent location is not_found and a missing permission is forbidden with the scope', async () => {
    const run = async (error: DomainFailure) => {
      const { app } = createTestMcp({ core: { createAgentDoc: failing(error) } });
      return errorOf(await callTool(app, 'create_doc', { title: 'Doc', location: { kind: 'folder', id: FOLDER_ID }, idempotencyKey: 'doc-3' }));
    };

    expect(await run(new DomainFailure(forbidden()))).toMatchObject({ code: 'forbidden' });
    expect(await run(new DomainFailure(notFound('folder')))).toMatchObject({ code: 'not_found', details: { resource: 'folder' } });
    expect(await run(new DomainFailure(missingScope('docs:write')))).toMatchObject({ code: 'forbidden', details: { scope: 'docs:write' } });
  });

  it('[mcp:docs-tools] the versioned description says the doc starts with the text, that editing is through append_to_doc and that it requires a session; the span carries the sha256', async () => {
    tracing = installTracing();
    const { app } = createTestMcp({ core: { createAgentDoc: () => Promise.resolve(created) } });
    const tool = (await listTools(app)).find((entry) => entry.name === 'create_doc');
    if (tool === undefined) throw new Error('create_doc missing');
    for (const fragment of ['starts with the text already in it', 'append_to_doc', 'permission of your connection', 'idempotency']) {
      expect(tool.description).toContain(fragment);
    }
    expect(tool.annotations.readOnlyHint).toBe(false);

    await callTool(app, 'create_doc', { title: 'Doc', location: { kind: 'space', id: SPACE_ID }, idempotencyKey: 'doc-4' });

    const [span] = tracing.spansNamed('mcp_tool.call');
    expect(span?.attributes['mcp.tool.name']).toBe('create_doc');
    expect(span?.attributes['mcp.tool.description_sha256']).toBe(createHash('sha256').update(tool.description, 'utf8').digest('hex'));
  });
});

describe('[mcp:docs-tools] append_to_doc', () => {
  let tracing: ReturnType<typeof installTracing> | undefined;

  afterEach(async () => {
    await tracing?.dispose();
    tracing = undefined;
  });

  const noReads: Partial<Core> = {
    getDoc: failing(new DomainFailure(forbidden())),
    getHierarchy: failing(new DomainFailure(forbidden())),
    getAiPolicies: failing(new DomainFailure(forbidden())),
  };
  const hidden = (calls: unknown[]): Partial<Core> => ({
    appendToDoc: (...args) => {
      calls.push(args);
      return Promise.reject(new DomainFailure(notFound('doc')));
    },
  });

  const appendCore = (calls: unknown[], extra: Partial<Core> = {}): Partial<Core> => ({
    ...noReads,
    appendToDoc: (...args) => {
      calls.push(args);
      return Promise.resolve(queued);
    },
    ...extra,
  });

  it('[mcp:docs-tools] passes the doc as it came (the ref), the text, the key and the clock to the core, without reading it first, and responds status queued with the operationId', async () => {
    tracing = installTracing();
    const calls: unknown[] = [];
    const { app } = createTestMcp({ core: appendCore(calls) });

    const result = await callTool(app, 'append_to_doc', { doc: 'DOC-7', contentMd: `More ${SECRET_TEXT}.`, idempotencyKey: 'attachment-1' });

    const traceId = result.structuredContent?.['trace_id'];
    expect(traceId).toMatch(TRACE_ID);
    expect(result.structuredContent).toEqual({ id: DOC_ID, ref: 'DOC-7', operationId: OPERATION_ID, status: 'queued', replayed: false, trace_id: traceId });
    expect(calls).toEqual([[{ ...sessionless, traceId }, 'DOC-7', { contentMd: `More ${SECRET_TEXT}.` }, 'attachment-1', T0]]);
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify({ id: DOC_ID, ref: 'DOC-7', operationId: OPERATION_ID, status: 'queued', replayed: false, trace_id: traceId }) }]);
    expect(JSON.stringify(result)).not.toContain(SECRET_TEXT);
    expect((await listTools(app)).find((tool) => tool.name === 'append_to_doc')?.description).toContain('the response has status queued and the operationId');
    expect(JSON.stringify(tracing.spansNamed('mcp_tool.call').map((span) => span.attributes))).not.toContain(SECRET_TEXT);
  });

  it('[mcp:docs-tools] a replay returns replayed and the description says the response came stored', async () => {
    const { app } = createTestMcp({ core: appendCore([], { appendToDoc: () => Promise.resolve({ ...queued, replayed: true }) }) });

    const result = await callTool(app, 'append_to_doc', { doc: DOC_ID, contentMd: 'Text.', idempotencyKey: 'attachment-2' });

    expect(result.structuredContent).toMatchObject({ replayed: true });
    expect((await listTools(app)).find((tool) => tool.name === 'append_to_doc')?.description).toContain('returns the stored response, with no new effect');
  });

  it('[mcp:docs-tools] without a doc, with blank text or without a key it is validation, and the core is not even called', async () => {
    const calls: unknown[] = [];
    const { app } = createTestMcp({ core: appendCore(calls) });

    const blank = errorOf(await callTool(app, 'append_to_doc', { doc: 'DOC-7', contentMd: '   ', idempotencyKey: 'attachment-3' }));
    expect(blank).toMatchObject({ code: 'validation' });
    expect((blank.details?.issues ?? []).map((issue) => issue.path.join('.'))).toEqual(['arguments.contentMd']);
    const missing = errorOf(await callTool(app, 'append_to_doc', { contentMd: 'Text.' }));
    expect((missing.details?.issues ?? []).map((issue) => issue.path.join('.'))).toEqual(expect.arrayContaining(['arguments.doc', 'arguments.idempotencyKey']));
    expect(calls).toEqual([]);
  });

  it('[mcp:docs-tools] a doc the core cannot find, and the write errors, come out as a structured error', async () => {
    const notFoundApp = createTestMcp({ core: appendCore([], { appendToDoc: failing(new DomainFailure(notFound('doc'))) }) }).app;
    expect(errorOf(await callTool(notFoundApp, 'append_to_doc', { doc: 'DOC-9', contentMd: 'Text.', idempotencyKey: 'a' }))).toMatchObject({
      code: 'not_found',
      details: { resource: 'doc' },
    });
    const run = async (error: DomainFailure) => {
      const { app } = createTestMcp({ core: appendCore([], { appendToDoc: failing(error) }) });
      return errorOf(await callTool(app, 'append_to_doc', { doc: 'DOC-7', contentMd: 'Text.', idempotencyKey: 'b' }));
    };
    expect(await run(new DomainFailure(forbidden()))).toMatchObject({ code: 'forbidden' });
    expect(await run(new DomainFailure(conflict('idempotency')))).toMatchObject({ code: 'conflict', details: { reason: 'idempotency' } });
  });

  it('[mcp:docs-tools] the places apply in the core: a doc outside them is the not_found of the core write, as it came', async () => {
    const calls: unknown[] = [];
    const { app } = createTestMcp({ core: appendCore(calls, { ...withAuth(), ...hidden(calls) }) });
    const result = await callTool(app, 'append_to_doc', { doc: 'DOC-7', contentMd: 'Text.', idempotencyKey: 'root-1' });
    expect(errorOf(result)).toMatchObject({ code: 'not_found', details: { resource: 'doc' } });
    expect(errorOf(result).traceId).toMatch(TRACE_ID);
    expect(calls).toHaveLength(1);
  });

  it('[mcp:docs-tools] MCP reads neither the doc nor the hierarchy: the core writes, or refuses a doc outside the places', async () => {
    const calls: unknown[] = [];
    const { app } = createTestMcp({ core: appendCore(calls, withAuth()) });
    const result = await callTool(app, 'append_to_doc', { doc: 'DOC-7', contentMd: 'Text.', idempotencyKey: 'root-2' });
    expect(result.isError).toBeUndefined();
    expect(calls).toHaveLength(1);

    const refusedCalls: unknown[] = [];
    const refusing = createTestMcp({ core: appendCore(refusedCalls, { ...withAuth(), ...hidden(refusedCalls) }) });
    expect(errorOf(await callTool(refusing.app, 'append_to_doc', { doc: DOC_ID, contentMd: 'Text.', idempotencyKey: 'root-3' }))).toMatchObject({ code: 'not_found' });
    expect(refusedCalls).toEqual([[expect.objectContaining(sessionless), DOC_ID, { contentMd: 'Text.' }, 'root-3', T0]]);
  });

  it('[mcp:docs-tools] a doc in a local_only space or whose location is no longer in the hierarchy is the not_found of the core write, also for the workspace token, without MCP reading the AI policy', async () => {
    const calls: unknown[] = [];
    const { app } = createTestMcp({ core: appendCore(calls, hidden(calls)) });
    expect(errorOf(await callTool(app, 'append_to_doc', { doc: 'DOC-7', contentMd: 'Text.', idempotencyKey: 'local-1' }))).toMatchObject({
      code: 'not_found',
      details: { resource: 'doc' },
    });
    expect(errorOf(await callTool(app, 'append_to_doc', { doc: 'DOC-8', contentMd: 'Text.', idempotencyKey: 'local-2' }))).toMatchObject({ code: 'not_found' });
    expect(calls).toEqual([
      [expect.objectContaining(sessionless), 'DOC-7', { contentMd: 'Text.' }, 'local-1', T0],
      [expect.objectContaining(sessionless), 'DOC-8', { contentMd: 'Text.' }, 'local-2', T0],
    ]);
    expect(HIERARCHY.spaces).toHaveLength(2);
  });

  it('[mcp:docs-tools] the versioned description says it is asynchronous and that the text only appears after the collaboration server; the span carries the sha256', async () => {
    tracing = installTracing();
    const { app } = createTestMcp({ core: appendCore([]) });
    const tool = (await listTools(app)).find((entry) => entry.name === 'append_to_doc');
    if (tool === undefined) throw new Error('append_to_doc missing');
    for (const fragment of ['asynchronous', 'status queued', 'collaboration server', 'app://doc/', 'permission of your connection', 'idempotency', 'too_big']) {
      expect(tool.description).toContain(fragment);
    }
    expect(tool.annotations.readOnlyHint).toBe(false);

    await callTool(app, 'append_to_doc', { doc: 'DOC-7', contentMd: 'Text.', idempotencyKey: 'sha-1' });

    const [span] = tracing.spansNamed('mcp_tool.call');
    expect(span?.attributes['mcp.tool.name']).toBe('append_to_doc');
    expect(span?.attributes['mcp.tool.description_sha256']).toBe(createHash('sha256').update(tool.description, 'utf8').digest('hex'));
  });
});

describe('[mcp:docs-tools] edit_doc', () => {
  let tracing: ReturnType<typeof installTracing> | undefined;

  afterEach(async () => {
    await tracing?.dispose();
    tracing = undefined;
  });

  const noReads: Partial<Core> = {
    getDoc: failing(new DomainFailure(forbidden())),
    getHierarchy: failing(new DomainFailure(forbidden())),
    getAiPolicies: failing(new DomainFailure(forbidden())),
  };

  const editCore = (calls: unknown[], extra: Partial<Core> = {}): Partial<Core> => ({
    ...noReads,
    editDoc: (...args) => {
      calls.push(args);
      return Promise.resolve(edited);
    },
    ...extra,
  });

  it('[mcp:docs-tools] passes targeted edits and full contentMd to core.editDoc without reading first and never leaks text into spans or output', async () => {
    tracing = installTracing();
    const calls: unknown[] = [];
    const { app } = createTestMcp({ core: editCore(calls) });

    const resEdits = await callTool(app, 'edit_doc', {
      doc: 'DOC-7',
      edits: [
        { oldText: `Old ${SECRET_TEXT}`, newText: 'New' },
        { oldText: 'Remove', newText: '' },
      ],
      idempotencyKey: 'edit-1',
    });
    const traceId = resEdits.structuredContent?.['trace_id'];
    expect(traceId).toMatch(TRACE_ID);
    expect(resEdits.structuredContent).toEqual({ id: DOC_ID, ref: 'DOC-7', operationId: OPERATION_ID, status: 'queued', replayed: false, trace_id: traceId });
    expect(resEdits.content).toEqual([{ type: 'text', text: JSON.stringify({ id: DOC_ID, ref: 'DOC-7', operationId: OPERATION_ID, status: 'queued', replayed: false, trace_id: traceId }) }]);
    expect(JSON.stringify(resEdits)).not.toContain(SECRET_TEXT);
    expect(JSON.stringify(tracing.spansNamed('mcp_tool.call').map((span) => span.attributes))).not.toContain(SECRET_TEXT);

    const resFull = await callTool(app, 'edit_doc', { doc: DOC_ID, contentMd: '', idempotencyKey: 'edit-2' });
    expect(resFull.isError).toBeUndefined();
    expect(calls).toEqual([
      [
        { ...sessionless, traceId },
        'DOC-7',
        {
          edits: [
            { oldText: `Old ${SECRET_TEXT}`, newText: 'New', replaceAll: false },
            { oldText: 'Remove', newText: '', replaceAll: false },
          ],
        },
        'edit-1',
        T0,
      ],
      [expect.objectContaining(sessionless), DOC_ID, { contentMd: '' }, 'edit-2', T0],
    ]);
  });

  it('[mcp:docs-tools] validates mutually exclusive modes and surfaces validation hints for text_not_found and ambiguous_match', async () => {
    const calls: unknown[] = [];
    const { app } = createTestMcp({ core: editCore(calls) });

    expect(errorOf(await callTool(app, 'edit_doc', { doc: 'DOC-7', idempotencyKey: 'e-1' })).code).toBe('validation');
    expect(errorOf(await callTool(app, 'edit_doc', { doc: 'DOC-7', edits: [{ oldText: 'a', newText: 'b' }], contentMd: 'c', idempotencyKey: 'e-2' })).code).toBe('validation');
    expect(errorOf(await callTool(app, 'edit_doc', { doc: 'DOC-7', edits: [{ oldText: 'a', newText: 'a' }], idempotencyKey: 'e-3' })).code).toBe('validation');
    expect(calls).toEqual([]);

    const missingApp = createTestMcp({ core: editCore([], { editDoc: failing(new DomainFailure(validation([{ path: ['edits', 0, 'oldText'], code: 'text_not_found' }]))) }) }).app;
    const missingErr = errorOf(await callTool(missingApp, 'edit_doc', { doc: 'DOC-7', edits: [{ oldText: 'a', newText: 'b' }], idempotencyKey: 'e-4' }));
    expect(missingErr).toMatchObject({ code: 'validation', message: 'Read the doc with app://doc/DOC-n and pass the exact text currently in the doc in oldText.' });

    const ambApp = createTestMcp({ core: editCore([], { editDoc: failing(new DomainFailure(validation([{ path: ['edits', 0, 'oldText'], code: 'ambiguous_match' }]))) }) }).app;
    const ambErr = errorOf(await callTool(ambApp, 'edit_doc', { doc: 'DOC-7', edits: [{ oldText: 'a', newText: 'b' }], idempotencyKey: 'e-5' }));
    expect(ambErr).toMatchObject({ code: 'validation', message: 'Include more surrounding context in oldText to make the match unique, or set replaceAll: true.' });
  });

  it('[mcp:docs-tools] edit_doc description documents session, append_to_doc quota, edits/contentMd, async queue and span hash', async () => {
    tracing = installTracing();
    const { app } = createTestMcp({ core: editCore([]) });
    const tool = (await listTools(app)).find((entry) => entry.name === 'edit_doc');
    if (tool === undefined) throw new Error('edit_doc missing');
    for (const fragment of ['permission of your connection', 'docs:write permission', 'edits', 'contentMd', 'asynchronous', 'app://doc/', 'idempotency']) {
      expect(tool.description).toContain(fragment);
    }
    expect(tool.annotations.readOnlyHint).toBe(false);

    await callTool(app, 'edit_doc', { doc: 'DOC-7', contentMd: '# Ok', idempotencyKey: 'e-hash' });
    const [span] = tracing.spansNamed('mcp_tool.call');
    expect(span?.attributes['mcp.tool.name']).toBe('edit_doc');
    expect(span?.attributes['mcp.tool.description_sha256']).toBe(createHash('sha256').update(tool.description, 'utf8').digest('hex'));
  });
});
