import { forbidden, notFound, missingScope } from '@physalis/contracts';
import { DomainFailure, type Core } from '@physalis/core';
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AGENT_ACTOR_ID,
  DOC_ID,
  FOLDER_ID,
  LIST_IN_FOLDER_ID,
  LIST_IN_SPACE_ID,
  MCP_TOKEN_ID,
  MCP_TOKEN_TEXT,
  SPACE_ID,
  WORKSPACE_ID,
  AUTH,
} from '../test-kit/fake-core.ts';
import { callTool, createTestMcp, errorOf, listTools, T0 } from '../test-kit/harness.ts';
import { installTracing } from '../test-kit/tracing.ts';

const TRACE_ID = /^[0-9a-f]{32}$/;
const sessionless = { workspaceId: WORKSPACE_ID, actorId: AGENT_ACTOR_ID, tokenId: MCP_TOKEN_ID };

const withAuth = (): Partial<Core> => ({
  authenticateMcpToken: (token) => Promise.resolve(token === MCP_TOKEN_TEXT ? AUTH : null),
});
const refuse = (error: DomainFailure) => () => Promise.reject(error);

const TOOLS = {
  rename_space: {
    method: 'agentRenameSpace',
    args: { id: SPACE_ID, name: '  Marketing 2027 ', idempotencyKey: 'r-1' },
    target: SPACE_ID,
    sent: { name: 'Marketing 2027' },
    response: { id: SPACE_ID, name: 'Marketing 2027' },
    structured: { id: SPACE_ID, name: 'Marketing 2027' },
  },
  rename_folder: {
    method: 'agentRenameFolder',
    args: { id: FOLDER_ID, name: 'Releases 2027', idempotencyKey: 'r-2' },
    target: FOLDER_ID,
    sent: { name: 'Releases 2027' },
    response: { id: FOLDER_ID, spaceId: SPACE_ID, name: 'Releases 2027' },
    structured: { id: FOLDER_ID, name: 'Releases 2027' },
  },
  rename_list: {
    method: 'agentRenameList',
    args: { id: LIST_IN_FOLDER_ID, name: 'Scripts 2027', idempotencyKey: 'r-3' },
    target: LIST_IN_FOLDER_ID,
    sent: { name: 'Scripts 2027' },
    response: { id: LIST_IN_FOLDER_ID, spaceId: SPACE_ID, folderId: FOLDER_ID, name: 'Scripts 2027' },
    structured: { id: LIST_IN_FOLDER_ID, name: 'Scripts 2027' },
  },
  rename_doc: {
    method: 'agentRenameDoc',
    args: { doc: 'DOC-7', title: 'Plan 2027', idempotencyKey: 'r-4' },
    target: 'DOC-7',
    sent: { title: 'Plan 2027' },
    response: { id: DOC_ID, ref: 'DOC-7', title: 'Plan 2027', revision: 4 },
    structured: { id: DOC_ID, ref: 'DOC-7', title: 'Plan 2027', revision: 4 },
  },
} as const;

type ToolName = keyof typeof TOOLS;
const RESOURCE = { rename_space: 'space', rename_folder: 'folder', rename_list: 'list', rename_doc: 'doc' } as const;
const NAMES = ['rename_space', 'rename_folder', 'rename_list', 'rename_doc'] as const;

const NO_READS: Partial<Core> = {
  getDoc: refuse(new DomainFailure(forbidden())),
  getHierarchy: refuse(new DomainFailure(forbidden())),
  getAiPolicies: refuse(new DomainFailure(forbidden())),
};

function coreFor(name: ToolName, calls: unknown[], overrides: Partial<Core> = {}, replayed = false): Partial<Core> {
  const write = (...args: unknown[]) => {
    calls.push(args);
    return Promise.resolve({ response: TOOLS[name].response, replayed });
  };
  return { ...NO_READS, [TOOLS[name].method]: write, ...overrides };
}

function outsideRoot(name: ToolName, calls: unknown[]): Partial<Core> {
  return {
    [TOOLS[name].method]: (...args: unknown[]) => {
      calls.push(args);
      return Promise.reject(new DomainFailure(notFound(RESOURCE[name])));
    },
  };
}

describe('[mcp:rename-tools] the four renames', () => {
  let tracing: ReturnType<typeof installTracing> | undefined;

  afterEach(async () => {
    await tracing?.dispose();
    tracing = undefined;
  });

  it('[mcp:rename-tools] they come before attachment tools in tools/list, as writes, with an English description of the permission, the places, "Local only", same name and idempotency', async () => {
    const tools = await listTools(createTestMcp().app);
    expect(tools.slice(tools.findIndex((tool) => tool.name === 'rename_space'), tools.findIndex((tool) => tool.name === 'rename_space') + 4).map((tool) => tool.name)).toEqual(NAMES);
    for (const tool of tools.slice(tools.findIndex((tool) => tool.name === 'rename_space'), tools.findIndex((tool) => tool.name === 'rename_space') + 4)) {
      expect(tool.annotations.readOnlyHint).toBe(false);
      for (const fragment of [
        'structure:write permission of your connection (rename_doc: docs:write)',
        'inside one of the places of your connection',
        'ancestors does not',
        'Local only',
        'forbidden',
        'archived target is not_found',
        'no history entry',
        'archiving and deleting a space, a folder or a list do not exist for you',
        'propose_plan',
        'idempotency key',
      ]) {
        expect(tool.description).toContain(fragment);
      }
      expect(tool.inputSchema.required).toEqual(expect.arrayContaining(['idempotencyKey', tool.name === 'rename_doc' ? 'doc' : 'id']));
    }
  });

  it.each(NAMES)('[mcp:rename-tools] %s: passes the target as it came (the id, or the doc id or ref), the new name, the key and the clock to the core and responds with the name that was left, replayed false and the trace_id', async (name) => {
    const calls: unknown[] = [];
    const { app } = createTestMcp({ core: coreFor(name, calls) });

    const result = await callTool(app, name, TOOLS[name].args);

    const traceId = result.structuredContent?.['trace_id'];
    expect(traceId).toMatch(TRACE_ID);
    expect(result.structuredContent).toEqual({ ...TOOLS[name].structured, replayed: false, trace_id: traceId });
    expect(calls).toEqual([[{ ...sessionless, traceId }, TOOLS[name].target, TOOLS[name].sent, TOOLS[name].args.idempotencyKey, T0]]);
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify({ ...TOOLS[name].structured, replayed: false, trace_id: traceId }) }]);
  });

  it.each(NAMES)('[mcp:rename-tools] %s: a repetition with the same key says replay, with replayed true and the trace_id', async (name) => {
    const { app } = createTestMcp({ core: coreFor(name, [], {}, true) });
    const result = await callTool(app, name, TOOLS[name].args);
    expect(result.structuredContent?.['replayed']).toBe(true);
    expect(result.structuredContent?.['trace_id']).toMatch(TRACE_ID);
    expect((await listTools(app)).find((tool) => tool.name === name)?.description).toContain('returns the stored response, with no new effect');
  });

  it.each(NAMES)('[mcp:rename-tools] %s: without the key, without the target or with a blank name it is validation, and the core is not even called', async (name) => {
    const calls: unknown[] = [];
    const { app } = createTestMcp({ core: coreFor(name, calls) });
    const withoutKey = Object.fromEntries(Object.entries(TOOLS[name].args).filter(([key]) => key !== 'idempotencyKey'));
    expect(errorOf(await callTool(app, name, withoutKey)).code).toBe('validation');
    const field = name === 'rename_doc' ? 'doc' : 'id';
    expect(errorOf(await callTool(app, name, { ...TOOLS[name].args, [field]: undefined })).code).toBe('validation');
    expect(errorOf(await callTool(app, name, { ...TOOLS[name].args, [name === 'rename_doc' ? 'title' : 'name']: '   ' })).code).toBe('validation');
    expect(calls).toEqual([]);
  });

  it.each(NAMES)('[mcp:rename-tools] %s: a target outside the places of the connection is the not_found the core write gives, as it came, without MCP reading the hierarchy', async (name) => {
    const resource = RESOURCE[name];
    const calls: unknown[] = [];
    const { app } = createTestMcp({ core: coreFor(name, calls, { ...withAuth(), ...outsideRoot(name, calls) }) });
    const error = errorOf(await callTool(app, name, TOOLS[name].args));
    expect(error).toMatchObject({ code: 'not_found', details: { resource } });
    expect(error.traceId).toMatch(TRACE_ID);
    expect(calls).toEqual([[expect.objectContaining(sessionless), TOOLS[name].target, TOOLS[name].sent, TOOLS[name].args.idempotencyKey, T0]]);
  });

  it.each(NAMES)('[mcp:rename-tools] %s: the core is called once and decides; MCP reads nothing before it', async (name) => {
    const calls: unknown[] = [];
    const { app } = createTestMcp({ core: coreFor(name, calls, withAuth()) });
    const result = await callTool(app, name, TOOLS[name].args);
    expect(result.isError).toBeUndefined();
    expect(calls).toHaveLength(1);
  });

  it('[mcp:rename-tools] a list that is not under the folder root, and a doc in the space under a folder root, are the not_found of the core write, passed the id and the doc as they came', async () => {
    const calls: unknown[] = [];
    const list = createTestMcp({ core: coreFor('rename_list', calls, { ...withAuth(), ...outsideRoot('rename_list', calls) }) }).app;
    expect(errorOf(await callTool(list, 'rename_list', { ...TOOLS.rename_list.args, id: LIST_IN_SPACE_ID }))).toMatchObject({ code: 'not_found', details: { resource: 'list' } });
    const doc = createTestMcp({ core: coreFor('rename_doc', calls, { ...withAuth(), ...outsideRoot('rename_doc', calls) }) }).app;
    expect(errorOf(await callTool(doc, 'rename_doc', { ...TOOLS.rename_doc.args, doc: DOC_ID }))).toMatchObject({ code: 'not_found', details: { resource: 'doc' } });
    expect(calls).toEqual([
      [expect.objectContaining(sessionless), LIST_IN_SPACE_ID, TOOLS.rename_list.sent, TOOLS.rename_list.args.idempotencyKey, T0],
      [expect.objectContaining(sessionless), DOC_ID, TOOLS.rename_doc.sent, TOOLS.rename_doc.args.idempotencyKey, T0],
    ]);
  });

  it.each(NAMES)('[mcp:rename-tools] %s: a "Local only" space gets the core forbidden (the target is not hidden), and a missing permission is forbidden with the scope', async (name) => {
    const localOnly = createTestMcp({ core: coreFor(name, [], { [TOOLS[name].method]: refuse(new DomainFailure(forbidden())) }) });
    const refused = errorOf(await callTool(localOnly.app, name, TOOLS[name].args));
    expect(refused.code).toBe('forbidden');
    expect(refused.traceId).toMatch(TRACE_ID);

    const scope = 'structure:write' as const;
    const empty = createTestMcp({ core: coreFor(name, [], { [TOOLS[name].method]: refuse(new DomainFailure(missingScope(scope))) }) });
    expect(errorOf(await callTool(empty.app, name, TOOLS[name].args))).toMatchObject({ code: 'forbidden', details: { scope } });
  });

  it.each(NAMES)('[mcp:rename-tools] %s: a target the core cannot find (archived, nonexistent) is not_found', async (name) => {
    const resource = RESOURCE[name];
    const { app } = createTestMcp({ core: coreFor(name, [], { [TOOLS[name].method]: refuse(new DomainFailure(notFound(RESOURCE[name]))) }) });
    expect(errorOf(await callTool(app, name, TOOLS[name].args))).toMatchObject({ code: 'not_found', details: { resource } });
  });

  it.each(NAMES)('[mcp:rename-tools] %s: the span carries the sha256 of the versioned description', async (name) => {
    tracing = installTracing();
    const { app } = createTestMcp({ core: coreFor(name, []) });
    const tool = (await listTools(app)).find((entry) => entry.name === name);
    if (tool === undefined) throw new Error(`${name} missing`);

    await callTool(app, name, TOOLS[name].args);

    const [span] = tracing.spansNamed('mcp_tool.call');
    expect(span?.attributes['mcp.tool.name']).toBe(name);
    expect(span?.attributes['mcp.tool.description_sha256']).toBe(createHash('sha256').update(tool.description, 'utf8').digest('hex'));
  });
});
