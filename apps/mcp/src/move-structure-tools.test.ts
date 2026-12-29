import { AgentMoveFolderResponse, AgentMoveListResponse, conflict, forbidden, MCP_TOOL_NAMES, notFound, missingScope, validation, type AgentRootInput } from '@physalis/contracts';
import { DomainFailure, type Core } from '@physalis/core';
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AGENT_ACTOR_ID, DOC_ID, FOLDER_ID, LIST_IN_FOLDER_ID, MCP_TOKEN_ID, MCP_TOKEN_TEXT, OTHER_SPACE_ID, SPACE_ID, WORKSPACE_ID, AUTH } from '../test-kit/fake-core.ts';
import { callTool, createTestMcp, errorOf, listTools, rpc, T0 } from '../test-kit/harness.ts';
import { installTracing } from '../test-kit/tracing.ts';
import { describeToolError } from './errors.ts';

const TRACE_ID = /^[0-9a-f]{32}$/;
const sessionless = { workspaceId: WORKSPACE_ID, actorId: AGENT_ACTOR_ID, tokenId: MCP_TOKEN_ID };
const SUB_ID = '019a0000-0000-7000-8000-000000001021';
const NEIGHBOR_ID = '019a0000-0000-7000-8000-000000001022';
const OTHER_DOC_ID = '019a0000-0000-7000-8000-000000006002';
const POLICY = { from: 'allowed', to: 'allowed' } as const;

const TOOLS = {
  move_folder: {
    method: 'agentMoveFolder',
    args: { id: FOLDER_ID, spaceId: OTHER_SPACE_ID, parentFolderId: SUB_ID, afterFolderId: NEIGHBOR_ID, idempotencyKey: 'm-1' },
    target: FOLDER_ID,
    sent: { spaceId: OTHER_SPACE_ID, parentFolderId: SUB_ID, afterFolderId: NEIGHBOR_ID },
    response: { id: FOLDER_ID, spaceId: OTHER_SPACE_ID, parentFolderId: SUB_ID, changed: true },
    resource: 'folder',
    required: 'id',
  },
  move_list: {
    method: 'agentMoveList',
    args: { id: LIST_IN_FOLDER_ID, spaceId: SPACE_ID, folderId: null, beforeListId: null, idempotencyKey: 'm-2' },
    target: LIST_IN_FOLDER_ID,
    sent: { spaceId: SPACE_ID, folderId: null, beforeListId: null },
    response: { id: LIST_IN_FOLDER_ID, spaceId: SPACE_ID, folderId: null, changed: true },
    resource: 'list',
    required: 'id',
  },
  move_doc: {
    method: 'agentMoveDoc',
    args: { doc: 'DOC-7', location: { kind: 'folder', id: FOLDER_ID }, beforeDocId: OTHER_DOC_ID, idempotencyKey: 'm-3' },
    target: 'DOC-7',
    sent: { location: { kind: 'folder', id: FOLDER_ID }, beforeDocId: OTHER_DOC_ID },
    response: { id: DOC_ID, ref: 'DOC-7', location: { kind: 'folder', id: FOLDER_ID }, changed: true },
    resource: 'doc',
    required: 'doc',
  },
  reorder_space: {
    method: 'agentReorderSpace',
    args: { id: SPACE_ID, beforeSpaceId: OTHER_SPACE_ID, idempotencyKey: 'm-4' },
    target: SPACE_ID,
    sent: { beforeSpaceId: OTHER_SPACE_ID },
    response: { id: SPACE_ID, changed: true },
    resource: 'space',
    required: 'id',
  },
} as const;
type ToolName = keyof typeof TOOLS;
const NAMES = ['move_folder', 'move_list', 'move_doc', 'reorder_space'] as const;

const NO_READS: Partial<Core> = {
  getDoc: () => Promise.reject(new DomainFailure(forbidden())),
  getHierarchy: () => Promise.reject(new DomainFailure(forbidden())),
  getAiPolicies: () => Promise.reject(new DomainFailure(forbidden())),
};

function coreFor(name: ToolName, calls: unknown[], options: { replayed?: boolean; changed?: boolean; root?: AgentRootInput } = {}): Partial<Core> {
  const write = (...args: unknown[]) => {
    calls.push(args);
    return Promise.resolve({ response: { ...TOOLS[name].response, changed: options.changed ?? true }, replayed: options.replayed ?? false });
  };
  const root = options.root;
  return {
    ...NO_READS,
    [TOOLS[name].method]: write,
    ...(root === undefined ? {} : { authenticateMcpToken: (token: string) => Promise.resolve(token === MCP_TOKEN_TEXT ? AUTH : null) }),
  };
}

const refusing = (name: ToolName, error: DomainFailure, calls: unknown[] = []): Partial<Core> => ({
  ...NO_READS,
  [TOOLS[name].method]: (...args: unknown[]) => {
    calls.push(args);
    return Promise.reject(error);
  },
});

describe('[mcp:agent-move-tools] the four structure moves by the agent', () => {
  let tracing: ReturnType<typeof installTracing> | undefined;

  afterEach(async () => {
    await tracing?.dispose();
    tracing = undefined;
  });

  it('[mcp:agent-move-tools] the four close tools/list, as writes, with an English description of the structure:write permission, the places, "Local only", neighbors, changed and idempotency; each has its own sha256, which goes in the span', async () => {
    tracing = installTracing();
    const { app } = createTestMcp({ core: coreFor('move_folder', []) });
    const tools = await listTools(app);
    expect(tools.map((tool) => tool.name)).toEqual([...MCP_TOOL_NAMES]);
    expect(tools.slice(tools.findIndex((tool) => tool.name === 'move_folder'), tools.findIndex((tool) => tool.name === 'move_folder') + 4).map((tool) => tool.name)).toEqual(NAMES);
    const shas = new Set<string>();
    for (const tool of tools.slice(tools.findIndex((tool) => tool.name === 'move_folder'), tools.findIndex((tool) => tool.name === 'move_folder') + 4)) {
      expect(tool.annotations.readOnlyHint).toBe(false);
      expect(tool.inputSchema.required).toEqual(expect.arrayContaining(['idempotencyKey', tool.name === 'move_doc' ? 'doc' : 'id']));
      for (const fragment of [
        'structure:write permission of your connection',
        'inside the places of your connection',
        'Local only',
        'forbidden',
        'not_found',
        'conflict order',
        'changed false, no history entry',
        'also to another space',
        'idempotency key',
      ]) {
        if (fragment === 'also to another space' && tool.name === 'reorder_space') continue;
        expect(tool.description, `${tool.name}: ${fragment}`).toContain(fragment);
      }
      shas.add(createHash('sha256').update(tool.description, 'utf8').digest('hex'));
    }
    expect(shas.size).toBe(4);
    expect(tools.find((tool) => tool.name === 'move_doc')?.description).toContain('list_docs with order manual');
    expect(tools.find((tool) => tool.name === 'move_folder')?.description).toContain('folder_cycle');
    expect(tools.find((tool) => tool.name === 'reorder_space')?.description).toContain('it needs the whole workspace as a place of your connection');
    expect(tools.find((tool) => tool.name === 'list_docs')?.description).toContain('order manual');

    await callTool(app, 'move_folder', TOOLS.move_folder.args);
    const span = tracing.spans().find((candidate) => candidate.name === 'mcp_tool.call');
    expect(span?.attributes['mcp.tool.description_sha256']).toBe(createHash('sha256').update(tools.find((tool) => tool.name === 'move_folder')?.description ?? '', 'utf8').digest('hex'));
  });

  it('[mcp:agent-move-tools] the instructions name the four tools under the structure:write permission, and no longer say moving does not exist for the agent', async () => {
    const { app } = createTestMcp();
    const initialized = await rpc(app, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    const instructions = z.string().parse(initialized.result?.['instructions']);
    for (const name of NAMES) expect(instructions).toContain(name);
    expect(instructions).toContain('structure:write (create_space, create_folder, create_list, rename_space, rename_folder, rename_list, move_folder, move_list, move_doc, reorder_space)');
    expect(instructions).not.toContain('and moving docs, do not exist for you');
    expect(instructions).toContain('moving tasks, do not exist for you');
  });

  it.each(NAMES)('[mcp:agent-move-tools] %s: passes the node and the request as they came, the key and the clock to the core and responds with the place, changed, replayed false and the trace_id', async (name) => {
    const calls: unknown[] = [];
    const { app } = createTestMcp({ core: coreFor(name, calls) });
    const result = await callTool(app, name, TOOLS[name].args);
    const traceId = result.structuredContent?.['trace_id'];
    expect(traceId).toMatch(TRACE_ID);
    expect(result.structuredContent).toEqual({ ...TOOLS[name].response, replayed: false, trace_id: traceId });
    expect(calls).toEqual([[{ ...sessionless, traceId }, TOOLS[name].target, TOOLS[name].sent, TOOLS[name].args.idempotencyKey, T0]]);
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify({ ...TOOLS[name].response, replayed: false, trace_id: traceId }) }]);
  });

  it.each(NAMES)('[mcp:agent-move-tools] %s: the same place says nothing changed (changed false), and a repetition with the same key says replay', async (name) => {
    const same = await callTool(createTestMcp({ core: coreFor(name, [], { changed: false }) }).app, name, TOOLS[name].args);
    expect(same.structuredContent).toEqual({ ...TOOLS[name].response, changed: false, replayed: false, trace_id: same.structuredContent?.['trace_id'] });
    const description = (await listTools(createTestMcp().app)).find((tool) => tool.name === name)?.description;
    expect(description).toContain('changed false, no history entry');
    const again = await callTool(createTestMcp({ core: coreFor(name, [], { replayed: true }) }).app, name, TOOLS[name].args);
    expect(again.structuredContent?.['replayed']).toBe(true);
    expect(description).toContain('returns the stored response, with no new effect');
  });

  it.each(NAMES)('[mcp:agent-move-tools] %s: without the key or without the node it is validation, and the core is not even called; a policy change never reaches the core', async (name) => {
    const calls: unknown[] = [];
    const { app } = createTestMcp({ core: coreFor(name, calls) });
    const withoutKey = Object.fromEntries(Object.entries(TOOLS[name].args).filter(([key]) => key !== 'idempotencyKey'));
    expect(errorOf(await callTool(app, name, withoutKey)).code).toBe('validation');
    expect(errorOf(await callTool(app, name, { ...TOOLS[name].args, [TOOLS[name].required]: undefined })).code).toBe('validation');
    expect(calls).toEqual([]);
    expect((await callTool(app, name, { ...TOOLS[name].args, aiPolicyChange: POLICY })).isError).toBeUndefined();
    expect(calls).toEqual([[expect.objectContaining(sessionless), TOOLS[name].target, TOOLS[name].sent, TOOLS[name].args.idempotencyKey, T0]]);
  });

  it('[mcp:agent-move-tools] the response names the other kind of place: a folder at the first level, a list inside a folder', async () => {
    const top = createTestMcp({ core: { ...NO_READS, agentMoveFolder: () => Promise.resolve({ response: AgentMoveFolderResponse.parse({ id: FOLDER_ID, spaceId: SPACE_ID, parentFolderId: null, changed: true }), replayed: false }) } });
    expect((await callTool(top.app, 'move_folder', { ...TOOLS.move_folder.args, parentFolderId: null })).structuredContent).toMatchObject({ id: FOLDER_ID, spaceId: SPACE_ID, parentFolderId: null, changed: true });
    const inside = createTestMcp({ core: { ...NO_READS, agentMoveList: () => Promise.resolve({ response: AgentMoveListResponse.parse({ id: LIST_IN_FOLDER_ID, spaceId: SPACE_ID, folderId: FOLDER_ID, changed: true }), replayed: false }) } });
    expect((await callTool(inside.app, 'move_list', { ...TOOLS.move_list.args, folderId: FOLDER_ID })).structuredContent).toMatchObject({ id: LIST_IN_FOLDER_ID, spaceId: SPACE_ID, folderId: FOLDER_ID, changed: true });
  });

  it('[mcp:agent-move-tools] a destination that is not an object, or a doc location of another kind, is validation before the core', async () => {
    const calls: unknown[] = [];
    const { app } = createTestMcp({ core: coreFor('move_doc', calls) });
    expect(errorOf(await callTool(app, 'move_doc', { ...TOOLS.move_doc.args, location: { kind: 'workspace' } })).code).toBe('validation');
    expect(errorOf(await callTool(app, 'move_folder', { ...TOOLS.move_folder.args, spaceId: 'home' })).code).toBe('validation');
    expect(calls).toEqual([]);
  });

  it.each(NAMES)('[mcp:agent-move-tools] %s: the core is called once and its refusal comes back as it came (not_found outside the places, forbidden in "Local only" or without the permission), without MCP reading anything', async (name) => {
    for (const root of [{ kind: 'workspace' }, { kind: 'space', id: SPACE_ID }, { kind: 'folder', id: FOLDER_ID }] satisfies AgentRootInput[]) {
      const calls: unknown[] = [];
      const result = await callTool(createTestMcp({ core: coreFor(name, calls, { root }) }).app, name, TOOLS[name].args);
      expect(result.isError).toBeUndefined();
      expect(calls).toHaveLength(1);
    }
    const outside: unknown[] = [];
    expect(errorOf(await callTool(createTestMcp({ core: refusing(name, new DomainFailure(notFound(TOOLS[name].resource)), outside) }).app, name, TOOLS[name].args))).toMatchObject({
      code: 'not_found',
      details: { resource: TOOLS[name].resource },
    });
    expect(outside).toHaveLength(1);
    expect(errorOf(await callTool(createTestMcp({ core: refusing(name, new DomainFailure(forbidden())) }).app, name, TOOLS[name].args)).code).toBe('forbidden');
    const scope = 'structure:write' as const;
    expect(errorOf(await callTool(createTestMcp({ core: refusing(name, new DomainFailure(missingScope(scope))) }).app, name, TOOLS[name].args))).toMatchObject({
      code: 'forbidden',
      details: { scope },
    });
    expect(errorOf(await callTool(createTestMcp({ core: refusing(name, new DomainFailure(conflict('order'))) }).app, name, TOOLS[name].args)).details).toEqual({ reason: 'order' });
  });

  it('[mcp:agent-move-tools] the folder that would go inside itself or past 4 levels carries a hint of what to do, besides the code', async () => {
    for (const [code, hint] of [
      ['folder_cycle', 'inside itself or inside one of its subfolders'],
      ['folder_too_deep', 'limit of 4 folder levels'],
    ] as const) {
      const error = new DomainFailure(validation([{ path: ['parentFolderId'], code }]));
      const described = describeToolError(error.error);
      expect(described.message).toContain(hint);
      const result = errorOf(await callTool(createTestMcp({ core: refusing('move_folder', error) }).app, 'move_folder', TOOLS.move_folder.args));
      expect(result).toMatchObject({ code: 'validation', details: { issues: [{ path: ['parentFolderId'], code }] } });
      expect(result.message).toContain(hint);
    }
  });
});
