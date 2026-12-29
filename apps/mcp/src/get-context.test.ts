import {
  conflict,
  forbidden,
  GetContextToolOutput,
  MCP_TOOL_NAMES,
  notFound,
  TaskRef,
  type AgentRootInput,
  type ContextNeighbor,
  type ContextNode,
  type ExpandContextOutput,
} from '@physalis/contracts';
import { DomainFailure, type Core } from '@physalis/core';
import { describe, expect, it } from 'vitest';
import {
  AGENT_ACTOR_ID,
  DOC_ID,
  FOLDER_ID,
  LIST_IN_SPACE_ID,
  MCP_TOKEN_ID,
  MCP_TOKEN_TEXT,
  NO_SCOPE_READS,
  SPACE_ID,
  WORKSPACE_ID,
  AUTH,
} from '../test-kit/fake-core.ts';
import { callTool, createTestMcp, errorOf, listTools } from '../test-kit/harness.ts';
import { responseTokens } from './budget.ts';
import { toolErrorOf } from './errors.ts';

const TRACE_ID = /^[0-9a-f]{32}$/;
const TASK_NODE_ID = '019a0000-0000-7000-8000-000000007001';

const taskNode = (n: number, overrides: Partial<ContextNode> = {}): ContextNode => ({
  id: `019a0000-0000-7000-8000-0000000070${String(n).padStart(2, '0')}`,
  ref: TaskRef.parse(`TASK-${String(n)}`),
  kind: 'task',
  title: `Task ${String(n)}`,
  excerpt: `Start of the task ${String(n)}`,
  statusGroup: 'active',
  ...overrides,
});
const CENTER = taskNode(1, { id: TASK_NODE_ID });
const DOC_NODE: ContextNode = { id: DOC_ID, ref: 'DOC-7', kind: 'doc', title: 'Launch plan', excerpt: 'Plan', statusGroup: null };

const neighbor = (node: ContextNode, overrides: Partial<ContextNeighbor> = {}): ContextNeighbor => ({
  node,
  depth: 1,
  from: 'TASK-1',
  relation: 'mentions',
  category: 'extracted',
  ...overrides,
});

const expansion = (neighbors: ContextNeighbor[], omitted = 0, center: ContextNode = CENTER): ExpandContextOutput => ({ center, neighbors, omitted });

const withAuth = (): Partial<Core> => ({
  authenticateMcpToken: (token) => Promise.resolve(token === MCP_TOKEN_TEXT ? AUTH : null),
});

const ROOTS: readonly AgentRootInput[] = [{ kind: 'workspace' }, { kind: 'space', id: SPACE_ID }, { kind: 'folder', id: FOLDER_ID }, { kind: 'list', id: LIST_IN_SPACE_ID }];

describe('[mcp:get-context-limits] the get_context tool', () => {
  it('[mcp:get-context-limits] it is the twelfth tool, a read, and the description says how to ask for less (depth 1 and relations) and that there is no cursor', async () => {
    const { app } = createTestMcp();
    const tools = await listTools(app);
    expect(MCP_TOOL_NAMES[11]).toBe('get_context');
    const tool = tools[11];
    expect(tool?.name).toBe('get_context');
    expect(tool?.annotations.readOnlyHint).toBe(true);
    expect(tool?.description).toContain('There is no cursor');
    expect(tool?.description).toContain('depth 1');
    expect(tool?.description).toContain('relations');
    expect(tool?.description).toContain('Read: always allowed');
    expect(Object.keys(tool?.inputSchema.properties ?? {})).toEqual(['ref', 'depth', 'limit', 'relations']);
    expect(tool?.inputSchema.required).toEqual(['ref']);
  });

  it('[mcp:get-context-limits] validation: no ref, a ref that is neither TASK-n nor DOC-n nor an id, depth above 2, limit above 25 and an unknown relation are validation, without calling the core', async () => {
    const calls: unknown[] = [];
    const { app } = createTestMcp({ core: { expandContext: (...args) => (calls.push(args), Promise.resolve(expansion([]))) } });
    const invalid = [
      {},
      { ref: 'TASK-0' },
      { ref: '019a0000-0000-7000-8000-00000000200' },
      { ref: 'FILE-3' },
      { ref: 'TASK-1', depth: 3 },
      { ref: 'TASK-1', depth: 0 },
      { ref: 'TASK-1', limit: 26 },
      { ref: 'TASK-1', relations: ['parent'] },
      { ref: 'TASK-1', relations: [] },
    ];
    for (const args of invalid) {
      const result = await callTool(app, 'get_context', args);
      expect(result.isError, JSON.stringify(args)).toBe(true);
      expect(errorOf(result).code).toBe('validation');
    }
    expect(calls).toEqual([]);
  });

  it('[mcp:get-context-limits] passes only the token context and the request with the defaults to the core, and responds with center, neighbors, truncated, omitted and the trace_id, in the JSON and in its text', async () => {
    const calls: unknown[][] = [];
    const neighbors = [
      neighbor(taskNode(2, { statusGroup: 'closed' }), { relation: 'blocked_by', category: 'manual' }),
      neighbor(DOC_NODE, { relation: 'mentions' }),
      neighbor(taskNode(3, { excerpt: '' }), { depth: 2, from: 'DOC-7', relation: 'mentioned_by' }),
      neighbor(taskNode(5, { statusGroup: null }), { depth: 2, from: 'DOC-7', relation: 'mentions' }),
    ];
    const { app } = createTestMcp({
      core: {
        expandContext: (...args) => {
          calls.push(args);
          return Promise.resolve(expansion(neighbors, 4));
        },
      },
    });

    const result = await callTool(app, 'get_context', { ref: 'TASK-1' });

    const traceId = result.structuredContent?.['trace_id'];
    expect(traceId).toMatch(TRACE_ID);
    expect(calls).toEqual([
      [{ workspaceId: WORKSPACE_ID, actorId: AGENT_ACTOR_ID, tokenId: MCP_TOKEN_ID, traceId }, { ref: 'TASK-1', depth: 1, limit: 10, relations: ['blocks', 'blocked_by', 'related', 'mentions', 'mentioned_by'] }],
    ]);
    expect(GetContextToolOutput.parse(result.structuredContent)).toEqual({ center: CENTER, neighbors, truncated: false, omitted: 4, trace_id: traceId });
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify({ center: CENTER, neighbors, truncated: false, omitted: 4, trace_id: traceId }) }]);
  });

  it('[mcp:get-context-limits] the requested depth, limit and relations reach the core; with no neighbors, the response says so', async () => {
    const inputs: unknown[] = [];
    const { app } = createTestMcp({ core: { expandContext: (_ctx, input) => (inputs.push(input), Promise.resolve(expansion([], 0, DOC_NODE))) } });
    const result = await callTool(app, 'get_context', { ref: 'DOC-7', depth: 2, limit: 25, relations: ['mentions', 'blocks'] });
    expect(inputs).toEqual([{ ref: 'DOC-7', depth: 2, limit: 25, relations: ['mentions', 'blocks'] }]);
    expect(result.structuredContent).toMatchObject({ center: DOC_NODE, neighbors: [], truncated: false, omitted: 0 });
  });

  it('[mcp:get-context-limits] whatever the token root, the core gets the same (context, request) and nothing else: the token scope is the core\'s to read, and the hierarchy and the AI policies are never read', async () => {
    const calls: unknown[][] = [];
    for (const root of ROOTS) {
      const { app } = createTestMcp({
        core: { ...withAuth(), ...NO_SCOPE_READS, expandContext: (...args) => (calls.push(args), Promise.resolve(expansion([neighbor(DOC_NODE)]))) },
      });
      const result = await callTool(app, 'get_context', { ref: 'TASK-1', depth: 2 });
      expect(result.isError, root.kind).toBeUndefined();
      expect(field(result, 'neighbors')).toEqual([neighbor(DOC_NODE)]);
    }
    expect(calls).toHaveLength(ROOTS.length);
    for (const args of calls) {
      expect(args).toHaveLength(2);
      expect(args[1]).toEqual({ ref: 'TASK-1', depth: 2, limit: 10, relations: ['blocks', 'blocked_by', 'related', 'mentions', 'mentioned_by'] });
    }
  });

  it('[mcp:get-context-limits] the core is asked once per call, even when the size limit cuts the neighbors: the cut is done on what the core returned', async () => {
    let asked = 0;
    const neighbors = Array.from({ length: 20 }, (_unused, index) => neighbor(taskNode(10 + index, { excerpt: 'x'.repeat(230) })));
    const { app } = createTestMcp({ deps: { responseTokenLimit: 400 }, core: { ...NO_SCOPE_READS, expandContext: () => ((asked += 1), Promise.resolve(expansion(neighbors))) } });
    const result = await callTool(app, 'get_context', { ref: 'TASK-1' });
    expect(result.structuredContent).toMatchObject({ truncated: true });
    expect(asked).toBe(1);
  });

  it('[mcp:get-context-limits] the not_found (task for TASK-n, doc for DOC-n) and the forbidden of the core come out as they came, with the trace_id; any other domain error too', async () => {
    for (const ref of ['TASK-1', 'DOC-7']) {
      const resource = ref.startsWith('DOC') ? 'doc' : 'task';
      for (const failure of [new DomainFailure(notFound(resource)), new DomainFailure(forbidden())]) {
        const calls: unknown[][] = [];
        const { app } = createTestMcp({ core: { ...withAuth(), ...NO_SCOPE_READS, expandContext: (...args) => (calls.push(args), Promise.reject(failure)) } });
        const result = await callTool(app, 'get_context', { ref });
        const body = errorOf(result);
        expect(body.traceId).toMatch(TRACE_ID);
        expect(body).toEqual(toolErrorOf(failure, body.traceId).body);
        expect(calls).toHaveLength(1);
      }
    }
    expect(errorOf(await callTool(createTestMcp({ core: { expandContext: () => Promise.reject(new DomainFailure(notFound('task'))) } }).app, 'get_context', { ref: 'TASK-1' })).details).toEqual({ resource: 'task' });
    const { app } = createTestMcp({ core: { expandContext: () => Promise.reject(new DomainFailure(conflict('revision'))) } });
    expect(errorOf(await callTool(app, 'get_context', { ref: 'TASK-1' })).code).toBe('conflict');
  });

  it('[mcp:get-context-limits] the size limit cuts the neighbors from the end, adds to omitted and sets truncated; at least one neighbor always comes out', async () => {
    const neighbors = Array.from({ length: 30 }, (_unused, index) => neighbor(taskNode(10 + index, { excerpt: 'x'.repeat(230) })));
    const make = (limit: number) =>
      createTestMcp({ deps: { responseTokenLimit: limit }, core: { expandContext: () => Promise.resolve(expansion(neighbors, 5)) } }).app;

    const whole = await callTool(make(100_000), 'get_context', { ref: 'TASK-1' });
    expect(field(whole, 'neighbors')).toHaveLength(30);
    expect(whole.structuredContent).toMatchObject({ truncated: false, omitted: 5 });

    const limit = Math.ceil(responseTokens(whole.structuredContent) / 2);
    const cut = await callTool(make(limit), 'get_context', { ref: 'TASK-1' });
    const kept = field(cut, 'neighbors');
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.length).toBeLessThan(30);
    expect(kept.map((item) => item.node.ref)).toEqual(neighbors.slice(0, kept.length).map((item) => item.node.ref));
    expect(cut.structuredContent).toMatchObject({ truncated: true, omitted: 5 + (30 - kept.length) });
    expect(responseTokens(cut.structuredContent)).toBeLessThanOrEqual(limit);
    expect((await listTools(make(limit))).find((tool) => tool.name === 'get_context')?.description).toContain('(truncated true) or omitted is above 0, ask for less, with depth 1 and relations');
    expect(cut.structuredContent).not.toHaveProperty('nextCursor');

    const tiny = await callTool(make(10), 'get_context', { ref: 'TASK-1' });
    expect(field(tiny, 'neighbors')).toHaveLength(1);
    expect(tiny.structuredContent).toMatchObject({ truncated: true, omitted: 5 + 29 });
  });

  it('[mcp:get-context-limits] the singular of the omitted count: one neighbor left out by the core limits, not by the size', async () => {
    const { app } = createTestMcp({ core: { expandContext: () => Promise.resolve(expansion([neighbor(taskNode(2))], 1)) } });
    expect((await callTool(app, 'get_context', { ref: 'TASK-1' })).structuredContent).toMatchObject({ truncated: false, omitted: 1 });
  });
});

function field(result: Awaited<ReturnType<typeof callTool>>, key: 'neighbors'): ContextNeighbor[] {
  return GetContextToolOutput.parse(result.structuredContent)[key];
}
