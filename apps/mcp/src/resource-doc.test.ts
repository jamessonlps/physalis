import { MCP_DOC_RESOURCE_PREFIX, notFound } from '@physalis/contracts';
import { DomainFailure, type Core } from '@physalis/core';
import { ATTRIBUTES, NO_SESSION } from '@physalis/telemetry';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  AGENT_ACTOR_ID,
  docOutput,
  LIST_IN_FOLDER_ID,
  MCP_TOKEN_TEXT,
  NO_SCOPE_READS,
  SPACE_ID,
  WORKSPACE_ID,
  AUTH,
} from '../test-kit/fake-core.ts';
import { createTestMcp, post, rpc, type TestMcp } from '../test-kit/harness.ts';
import { installTracing } from '../test-kit/tracing.ts';
import { estimateTokens } from './budget.ts';
import { DOC_RESOURCE_TEMPLATE, InvalidResourceRequest, parseDocResourceUri, RESOURCE_NOT_FOUND } from './resources.ts';

const TRACE_ID = /^[0-9a-f]{32}$/;
const URI = `${MCP_DOC_RESOURCE_PREFIX}DOC-7`;

const ReadResult = z.object({ contents: z.array(z.object({ uri: z.string(), mimeType: z.string(), text: z.string() })).length(1) });
const Failure = z.object({
  error: z.object({
    code: z.number(),
    message: z.string(),
    data: z.object({ error: z.object({ code: z.string(), message: z.string(), traceId: z.string(), details: z.record(z.string(), z.unknown()).optional() }) }),
  }),
});

const withAuth = (): Partial<Core> => ({
  authenticateMcpToken: (token) => Promise.resolve(token === MCP_TOKEN_TEXT ? AUTH : null),
});

async function read(app: TestMcp['app'], uri: string) {
  const response = await post(app, { jsonrpc: '2.0', id: 7, method: 'resources/read', params: { uri } });
  const body: unknown = await response.json();
  const failure = Failure.safeParse(body);
  if (failure.success) return { failure: failure.data.error };
  return { read: ReadResult.parse(z.object({ result: z.unknown() }).parse(body).result).contents[0] };
}

async function textOfRead(app: TestMcp['app'], uri: string): Promise<string> {
  const { read: contents, failure } = await read(app, uri);
  if (contents === undefined) throw new Error(`read failed: ${failure?.message ?? '?'}`);
  return contents.text;
}

const readableDoc = (overrides: Record<string, unknown> = {}, extra: Partial<Core> = {}): Partial<Core> => ({
  getDoc: () => Promise.resolve(docOutput(overrides)),
  ...extra,
});

describe('[mcp:doc-resource] template, list and capability', () => {
  it('[mcp:doc-resource] the server declares the resources capability, lists the app://doc/{ref} template in Markdown and does not enumerate docs', async () => {
    const { app } = createTestMcp();

    const initialized = await rpc(app, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    expect(initialized.result?.['capabilities']).toMatchObject({ tools: {}, resources: {} });
    const templates = await rpc(app, 'resources/templates/list');
    expect(templates.result).toEqual({ resourceTemplates: [DOC_RESOURCE_TEMPLATE] });
    expect(DOC_RESOURCE_TEMPLATE).toMatchObject({ uriTemplate: 'app://doc/{ref}', mimeType: 'text/markdown' });
    const listed = await rpc(app, 'resources/list');
    expect(listed.result).toEqual({ resources: [] });
  });
});

describe('[mcp:doc-resource] read by ref', () => {
  let tracing: ReturnType<typeof installTracing> | undefined;

  afterEach(async () => {
    await tracing?.dispose();
    tracing = undefined;
  });

  it('[mcp:doc-resource] returns a text/markdown item with the header (ref, title, revision and location) and the projection, with the token only', async () => {
    const asked: string[] = [];
    const { app } = createTestMcp({ core: readableDoc({}, { getDoc: (_ctx, idOrRef) => (asked.push(idOrRef), Promise.resolve(docOutput())) }) });

    const { read: contents } = await read(app, URI);

    expect(asked).toEqual(['DOC-7']);
    expect(contents).toMatchObject({ uri: URI, mimeType: 'text/markdown' });
    const text = contents?.text ?? '';
    expect(text).toContain('# DOC-7 · Launch plan');
    expect(text).toContain('- Revision: 3');
    expect(text).toContain(`- Location: list \`${LIST_IN_FOLDER_ID}\``);
    expect(text).toContain('# Plan\n\nLaunch on Tuesday.');
    expect(text).not.toContain('Warning');
    expect(text).not.toContain('Text cut');
  });

  it('[mcp:doc-resource] with an agent editing, the header warns that the text may not have the pending operations', async () => {
    const { app } = createTestMcp({ core: readableDoc({ agentEditors: [{ actorId: AGENT_ACTOR_ID, since: '2026-11-07T12:00:00.000Z' }] }) });

    const text = await textOfRead(app, URI);

    expect(text).toContain('Warning: an agent is editing this doc right now');
    expect(text).toContain('pending operations');
  });

  it('[mcp:doc-resource] the location shows by type: space and folder too, and an empty doc says it has no text', async () => {
    const inSpace = createTestMcp({ core: readableDoc({ location: { kind: 'space', id: SPACE_ID }, contentMd: '' }) });
    const text = await textOfRead(inSpace.app, URI);
    expect(text).toContain(`- Location: space \`${SPACE_ID}\``);
    expect(text).toContain('_Doc with no text._');
  });

  it('[mcp:doc-resource] long text is cut at the token limit, with the instruction to continue with ?offset=, and the parts together are the whole doc', async () => {
    const body = Array.from({ length: 60 }, (_, i) => `Line ${String(i)} do doc com 😀 emoji.`).join('\n');
    const { app } = createTestMcp({ core: readableDoc({ contentMd: body }), deps: { responseTokenLimit: 180 } });

    let offset = 0;
    let joined = '';
    let rounds = 0;
    for (let uri = URI; ; rounds += 1) {
      const text = await textOfRead(app, uri);
      expect(estimateTokens(text.length)).toBeLessThanOrEqual(180);
      const continuation = /`app:\/\/doc\/DOC-7\?offset=(\d+)`/.exec(text);
      const [, header] = /^[\s\S]*?\n\n([\s\S]*?)(?:\n\nText cut[\s\S]*)?$/.exec(text) ?? [];
      const piece = header ?? '';
      const range = /characters (\d+)–(\d+) of (\d+)/.exec(text);
      expect(Number(range?.[1])).toBe(offset);
      expect(Number(range?.[3])).toBe(body.length);
      joined += piece;
      if (continuation === null) break;
      const next = Number(continuation[1]);
      expect(next).toBe(Number(range?.[2]));
      expect(piece.isWellFormed()).toBe(true);
      expect(next).toBeGreaterThan(offset);
      offset = next;
      uri = `${URI}?offset=${String(next)}`;
    }
    expect(rounds).toBeGreaterThan(2);
    expect(joined).toBe(body);
  });

  it('[mcp:doc-resource] with a size limit of a single character, the response advances at least one whole surrogate pair', async () => {
    const { app } = createTestMcp({ core: readableDoc({ contentMd: '😀😀' }), deps: { responseTokenLimit: 1 } });

    const text = await textOfRead(app, URI);

    expect(text).toContain('😀');
    expect(text.isWellFormed()).toBe(true);
    expect(text).toContain('?offset=2');
  });

  it('[mcp:doc-resource] an offset at the end of the text returns the end, with no error', async () => {
    const body = 'brief';
    const { app } = createTestMcp({ core: readableDoc({ contentMd: body }) });

    const text = await textOfRead(app, `${URI}?offset=${String(body.length)}`);

    expect(text).toContain('_End of text._');
  });

  it('[mcp:doc-resource] an offset larger than the text, non-integer or repeated, a URI outside the template and an invalid ref are InvalidParams (-32602), with the trace_id in data', async () => {
    const { app } = createTestMcp({ core: readableDoc({ contentMd: 'brief' }) });
    for (const uri of [
      `${URI}?offset=999`,
      `${URI}?offset=abc`,
      `${URI}?offset=-1`,
      `${URI}?offset=1.5`,
      `${URI}?offset=`,
      `${URI}?limit=3`,
      `${URI}?offset=1&offset=2`,
      `${URI}?offset=99999999999999999999`,
      'app://task/TASK-1',
      'https://example.com/DOC-7',
      `${MCP_DOC_RESOURCE_PREFIX}doc-7`,
      `${MCP_DOC_RESOURCE_PREFIX}DOC-0`,
      MCP_DOC_RESOURCE_PREFIX,
      `${MCP_DOC_RESOURCE_PREFIX}DOC-7/extra`,
    ]) {
      const { failure } = await read(app, uri);
      expect(failure?.code, uri).toBe(-32602);
      expect(failure?.data.error.code).toBe('validation');
      expect(failure?.data.error.traceId).toMatch(TRACE_ID);
    }
  });

  it('[mcp:doc-resource] parseDocResourceUri returns the ref and the offset, or null without it', () => {
    expect(parseDocResourceUri(URI)).toEqual({ ref: 'DOC-7', offset: null });
    expect(parseDocResourceUri(`${URI}?offset=12`)).toEqual({ ref: 'DOC-7', offset: 12 });
    expect(() => parseDocResourceUri('app://doc/')).toThrow(InvalidResourceRequest);
  });
});

describe('[mcp:doc-resource] a doc the agent cannot see', () => {
  const notFoundBody = (failure: z.infer<typeof Failure>['error'] | undefined) => ({
    code: failure?.code,
    body: failure?.data.error.code,
    details: failure?.data.error.details,
  });

  it('[mcp:doc-resource] outside the token root, archived, deleted or from another workspace is not_found: -32002 with the ErrorResponse and the trace_id in data', async () => {
    const refused: Partial<Core> = { getDoc: () => Promise.reject(new DomainFailure(notFound('doc'))), ...NO_SCOPE_READS };
    const outside = createTestMcp({ core: { ...refused, ...withAuth() } });
    const gone = createTestMcp({ core: refused });

    for (const { app } of [outside, gone]) {
      const { failure } = await read(app, URI);
      expect(notFoundBody(failure)).toEqual({ code: RESOURCE_NOT_FOUND, body: 'not_found', details: { resource: 'doc' } });
      expect(failure?.data.error.traceId).toMatch(TRACE_ID);
    }
    expect(RESOURCE_NOT_FOUND).toBe(-32002);
  });

  it('[mcp:doc-resource] a doc in a local_only space or in a location that left the hierarchy is the same not_found, even for the workspace token: the core refusal, asked once by ref', async () => {
    const asked: string[] = [];
    const { app } = createTestMcp({ core: { getDoc: (_ctx, ref) => (asked.push(ref), Promise.reject(new DomainFailure(notFound('doc')))), ...NO_SCOPE_READS } });

    const { failure } = await read(app, URI);
    expect(notFoundBody(failure)).toEqual({ code: RESOURCE_NOT_FOUND, body: 'not_found', details: { resource: 'doc' } });
    expect(asked).toEqual(['DOC-7']);
  });

  it('[mcp:doc-resource] inside the places the read works', async () => {
    const { app } = createTestMcp({ core: readableDoc({}, { ...withAuth(), ...NO_SCOPE_READS }) });
    expect(await textOfRead(app, URI)).toContain('DOC-7');
  });

  it('[mcp:doc-resource] an unexpected core error becomes InternalError without the internal message, and the log carries only the type', async () => {
    const { app, logs } = createTestMcp({ core: { getDoc: () => Promise.reject(new Error('internal-password-of-the-database')) } });

    const { failure } = await read(app, URI);

    expect(failure?.code).toBe(-32603);
    expect(JSON.stringify(failure)).not.toContain('internal-password-of-the-database');
    expect(logs.text()).not.toContain('internal-password-of-the-database');
    expect(logs.text()).toContain('unexpected error reading an MCP resource');
  });
});

describe('[mcp:doc-resource] read span', () => {
  let tracing: ReturnType<typeof installTracing> | undefined;

  afterEach(async () => {
    await tracing?.dispose();
    tracing = undefined;
  });

  it('[mcp:doc-resource] mcp_resource.read carries workspace, session none and the feature, and never the URI, the title or the text', async () => {
    tracing = installTracing();
    const { app } = createTestMcp({ core: readableDoc({ title: 'Title-confidential', contentMd: 'Text-confidential' }) });

    await textOfRead(app, URI);
    await read(app, 'app://doc/garbage');

    const spans = tracing.spansNamed('mcp_resource.read');
    expect(spans).toHaveLength(2);
    expect(spans[0]?.attributes).toMatchObject({ [ATTRIBUTES.sessionId]: NO_SESSION, [ATTRIBUTES.workspaceId]: WORKSPACE_ID, [ATTRIBUTES.feature]: 'mcp' });
    expect(spans[1]?.attributes[ATTRIBUTES.errorType]).toBe('validation');
    const dump = JSON.stringify(spans.map((span) => span.attributes));
    for (const secret of ['Title-confidential', 'Text-confidential', 'DOC-7', 'app://', 'garbage']) expect(dump).not.toContain(secret);
  });
});
