import {
  FindTasksOutput,
  forbidden,
  ListDocsOutput,
  localDateIn,
  McpSessionView,
  notFound,
  TaskRef,
  type AgentRootInput,
  type DomainResource,
  type ExpandContextOutput,
  type SearchPage,
} from '@physalis/contracts';
import { DomainFailure, type Core } from '@physalis/core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  AGENT_ACTOR_ID,
  docHit,
  EMPTY_SEARCH,
  FOLDER_ID,
  LIST_IN_FOLDER_ID,
  LIST_IN_SPACE_ID,
  MCP_TOKEN_ID,
  MCP_TOKEN_TEXT,
  OTHER_LIST_ID,
  OTHER_SPACE_ID,
  SPACE_ID,
  taskHit,
  WORKSPACE_ID,
  AUTH,
} from '../test-kit/fake-core.ts';
import { callTool, createTestMcp, errorOf } from '../test-kit/harness.ts';
import { toolErrorOf } from './errors.ts';

const TRACE_ID = /^[0-9a-f]{32}$/;
const Limited = z.object({ limit: z.number() });
const AT = '2026-11-23T12:00:00.000Z';
const NOW = new Date(AT);

const SCOPE_READS = ['getHierarchy', 'getAiPolicies', 'getListPath', 'getListStatuses', 'getTask', 'getDoc', 'listTasks'] as const;

const ROOTS: readonly AgentRootInput[] = [{ kind: 'workspace' }, { kind: 'space', id: SPACE_ID }, { kind: 'folder', id: FOLDER_ID }, { kind: 'list', id: LIST_IN_FOLDER_ID }];

const SESSION_VIEW = McpSessionView.parse({
  workspaceId: WORKSPACE_ID,
  agent: { actorId: AGENT_ACTOR_ID, name: 'Claude Code' },
  connection: { id: MCP_TOKEN_ID, name: 'Claude Code', scopes: ['tasks:write'], places: [{ kind: 'workspace', path: [] }], expiresAt: null },
  person: { actorId: '019a0000-0000-7000-8000-000000001005', name: 'John', timezone: 'UTC' },
  now: AT,
  today: localDateIn(NOW, 'UTC'),
  period: null,
});

const docSummary = (n: number, title = `Doc ${String(n)}`) => ({
  id: `019a0000-0000-7000-8000-0000000b${String(n).padStart(4, '0')}`,
  ref: `DOC-${String(n)}`,
  title,
  location: { kind: 'folder', id: FOLDER_ID },
  excerpt: 'Start of the text',
  wordCount: 3,
  revision: 2,
  updatedAt: AT,
  updatedByActorId: AGENT_ACTOR_ID,
  agentEditors: [],
});

const EXPANSION: ExpandContextOutput = {
  center: { id: '019a0000-0000-7000-8000-000000007001', ref: TaskRef.parse('TASK-1'), kind: 'task', title: 'Center', excerpt: '', statusGroup: 'active' },
  neighbors: [],
  omitted: 0,
};

interface CollectionRead {
  readonly tool: string;
  readonly args: Record<string, unknown>;
  readonly method: 'search' | 'findTasks' | 'listDocs' | 'listHierarchyInScope' | 'expandContext';
  readonly answer: unknown;
  readonly input: Record<string, unknown> | null;
  readonly resource: DomainResource;
}

const READS: readonly CollectionRead[] = [
  { tool: 'search', args: { q: 'script', listIds: [OTHER_LIST_ID] }, method: 'search', answer: EMPTY_SEARCH, input: { q: 'script', limit: 20, listIds: [OTHER_LIST_ID] }, resource: 'list' },
  {
    tool: 'find_tasks',
    args: { listIds: [OTHER_LIST_ID] },
    method: 'findTasks',
    answer: FindTasksOutput.parse({ items: [], nextCursor: null, total: 0 }),
    input: { listIds: [OTHER_LIST_ID], includeClosed: false, topLevelOnly: false, sort: 'due', limit: 50, today: SESSION_VIEW.today },
    resource: 'list',
  },
  {
    tool: 'list_docs',
    args: { location: { kind: 'space', id: OTHER_SPACE_ID } },
    method: 'listDocs',
    answer: ListDocsOutput.parse({ items: [], nextCursor: null }),
    input: { spaceId: OTHER_SPACE_ID, cursor: undefined, limit: 50 },
    resource: 'space',
  },
  { tool: 'list_hierarchy', args: {}, method: 'listHierarchyInScope', answer: { places: [{ kind: 'workspace', path: [] }], nodes: [] }, input: null, resource: 'space' },
  {
    tool: 'get_context',
    args: { ref: 'TASK-1' },
    method: 'expandContext',
    answer: EXPANSION,
    input: { ref: 'TASK-1', depth: 1, limit: 10, relations: ['blocks', 'blocked_by', 'related', 'mentions', 'mentioned_by'] },
    resource: 'task',
  },
];

function recordingCore(read: CollectionRead, root: AgentRootInput, failure?: DomainFailure) {
  const calls: unknown[][] = [];
  const scopeCalls: string[] = [];
  const scopeReads = Object.fromEntries(
    SCOPE_READS.map((name) => [
      name,
      () => {
        scopeCalls.push(name);
        return Promise.reject(new Error(`MCP must not read the scope: ${name}`));
      },
    ]),
  );
  const answering = (...args: unknown[]) => {
    calls.push(args);
    return failure === undefined ? Promise.resolve(read.answer) : Promise.reject(failure);
  };
  const core: Partial<Core> = {
    ...scopeReads,
    authenticateMcpToken: (token) => Promise.resolve(token === MCP_TOKEN_TEXT ? AUTH : null),
    readAgentSessionView: () => Promise.resolve(SESSION_VIEW),
    [read.method]: answering,
  };
  return { calls, scopeCalls, core };
}

function readOf(tool: string): CollectionRead {
  const read = READS.find((candidate) => candidate.tool === tool);
  if (read === undefined) throw new Error(`not a collection read: ${tool}`);
  return read;
}

async function expectContextAndInputOnly(read: CollectionRead): Promise<void> {
  for (const root of ROOTS) {
    const { calls, scopeCalls, core } = recordingCore(read, root);
    const { app } = createTestMcp({ core });

    const result = await callTool(app, read.tool, read.args);

    expect(result.isError, `${read.tool} ${root.kind}`).toBeUndefined();
    const traceId = result.structuredContent?.['trace_id'];
    expect(traceId).toMatch(TRACE_ID);
    const context = { workspaceId: WORKSPACE_ID, actorId: AGENT_ACTOR_ID, tokenId: MCP_TOKEN_ID, traceId };
    expect(calls).toEqual([read.input === null ? [context] : [context, read.input]]);
    expect(scopeCalls).toEqual([]);
  }
}

async function expectRefusalsAsTheyCame(read: CollectionRead): Promise<void> {
  for (const failure of [new DomainFailure(notFound(read.resource)), new DomainFailure(forbidden())]) {
    const { calls, scopeCalls, core } = recordingCore(read, { kind: 'list', id: LIST_IN_SPACE_ID }, failure);
    const { app } = createTestMcp({ core });

    const result = await callTool(app, read.tool, read.args);

    expect(result.isError).toBe(true);
    const body = errorOf(result);
    expect(body.traceId).toMatch(TRACE_ID);
    expect(body).toEqual(toolErrorOf(failure, body.traceId).body);
    expect(result.structuredContent?.['error']).toEqual(body);
    expect(z.tuple([z.object({ type: z.literal('text'), text: z.string() })]).parse(result.content)[0].text).toContain(`"traceId":"${body.traceId}"`);
    expect(calls).toHaveLength(1);
    expect(scopeCalls).toEqual([]);
  }
}

describe('[mcp:collections-scope-in-core] the collection and graph reads leave the token scope to the core', () => {
  it('[mcp:collections-scope-in-core] search calls search with exactly (context, input), whatever the token root, and no scope read', () => expectContextAndInputOnly(readOf('search')));
  it('[mcp:collections-scope-in-core] search gives back the core not_found and forbidden as they came, with the trace_id, asking the core once', () => expectRefusalsAsTheyCame(readOf('search')));
  it('[mcp:collections-scope-in-core] find_tasks calls findTasks with exactly (context, input), whatever the token root, and no scope read', () => expectContextAndInputOnly(readOf('find_tasks')));
  it('[mcp:collections-scope-in-core] find_tasks gives back the core not_found and forbidden as they came, with the trace_id, asking the core once', () => expectRefusalsAsTheyCame(readOf('find_tasks')));
  it('[mcp:collections-scope-in-core] list_docs calls listDocs with exactly (context, input), whatever the token root, and no scope read', () => expectContextAndInputOnly(readOf('list_docs')));
  it('[mcp:collections-scope-in-core] list_docs gives back the core not_found and forbidden as they came, with the trace_id, asking the core once', () => expectRefusalsAsTheyCame(readOf('list_docs')));
  it('[mcp:collections-scope-in-core] list_hierarchy calls listHierarchyInScope with exactly (context), whatever the token root, and no scope read', () => expectContextAndInputOnly(readOf('list_hierarchy')));
  it('[mcp:collections-scope-in-core] list_hierarchy gives back the core not_found and forbidden as they came, with the trace_id, asking the core once', () => expectRefusalsAsTheyCame(readOf('list_hierarchy')));
  it('[mcp:collections-scope-in-core] get_context calls expandContext with exactly (context, input), whatever the token root, and no scope read', () => expectContextAndInputOnly(readOf('get_context')));
  it('[mcp:collections-scope-in-core] get_context gives back the core not_found and forbidden as they came, with the trace_id, asking the core once', () => expectRefusalsAsTheyCame(readOf('get_context')));

  it('[mcp:collections-scope-in-core] the cut by size asks the core again with the limit that fits, still with only (context, input), in search and list_docs (find_tasks: [mcp:find-tasks-tool])', async () => {
    const long = 'long '.repeat(60);
    const hits = Array.from({ length: 30 }, (_, index) => ({ ...taskHit(index + 1), title: `Task ${String(index + 1)} ${long}` }));
    const pages: Record<'search' | 'listDocs', (limit: number) => unknown> = {
      search: (limit): SearchPage => ({ ...EMPTY_SEARCH, items: hits.slice(0, limit), nextCursor: limit < hits.length ? `p${String(limit)}` : null }),
      listDocs: (limit) =>
        ListDocsOutput.parse({ items: Array.from({ length: Math.min(limit, 30) }, (_, index) => docSummary(index + 1, `Doc ${String(index + 1)} ${long}`)), nextCursor: limit < 30 ? 'c' : null }),
    };
    for (const [tool, method, args] of [
      ['search', 'search', { q: 'task', limit: 30 }],
      ['list_docs', 'listDocs', { limit: 30 }],
    ] as const) {
      const calls: unknown[][] = [];
      const answer = (...callArgs: unknown[]) => {
        calls.push(callArgs);
        return Promise.resolve(pages[method](Limited.parse(callArgs[1]).limit));
      };
      const { app } = createTestMcp({ deps: { responseTokenLimit: 1500 }, core: { [method]: answer } });

      const result = await callTool(app, tool, args);

      expect(result.isError, tool).toBeUndefined();
      expect(calls.length, tool).toBe(2);
      for (const call of calls) expect(call, tool).toHaveLength(2);
      const [first, second] = calls.map((call) => Limited.parse(call[1]).limit);
      expect(first, tool).toBe(30);
      expect(second, tool).toBeGreaterThan(0);
      expect(second, tool).toBeLessThan(30);
    }
  });

  it('[mcp:no-whole-hierarchy] list_hierarchy asks the core once for the tree of the token, with no scope and without reading the whole hierarchy, whatever the root', async () => {
    for (const root of ROOTS) {
      const read = readOf('list_hierarchy');
      const { calls, scopeCalls, core } = recordingCore({ ...read, answer: { places: [{ kind: 'space', id: SPACE_ID, path: ['Marketing'] }], nodes: [{ kind: 'space', id: SPACE_ID, name: 'Marketing' }] } }, root);
      const result = await callTool(createTestMcp({ core }).app, 'list_hierarchy');
      expect(result.structuredContent).toMatchObject({ places: [{ kind: 'space', id: SPACE_ID, path: ['Marketing'] }], items: [{ kind: 'space', id: SPACE_ID, name: 'Marketing' }] });
      expect(calls).toHaveLength(1);
      expect(calls[0]).toHaveLength(1);
      expect(scopeCalls).toEqual([]);
    }
  });

  it('[mcp:local-only-space-hidden-scope] a list or a location in a "Local only" space is the core\'s to hide: find_tasks and list_docs give back its not_found, and MCP reads no AI policy', async () => {
    for (const read of READS.filter((candidate) => candidate.tool === 'find_tasks' || candidate.tool === 'list_docs')) {
      const { calls, scopeCalls, core } = recordingCore(read, { kind: 'workspace' }, new DomainFailure(notFound(read.resource)));
      const body = errorOf(await callTool(createTestMcp({ core }).app, read.tool, read.args));
      expect(body).toMatchObject({ code: 'not_found', details: { resource: read.resource } });
      expect(calls).toHaveLength(1);
      expect(scopeCalls).toEqual([]);
    }
  });

  it('[mcp:docs-tools] list_docs passes each location as it came (space, folder or list) and no scope, and lists what the core gave back', async () => {
    const asked: unknown[][] = [];
    const { app } = createTestMcp({
      core: {
        authenticateMcpToken: (token) => Promise.resolve(token === MCP_TOKEN_TEXT ? AUTH : null),
        listDocs: (...args) => (asked.push(args), Promise.resolve(ListDocsOutput.parse({ items: [docSummary(1)], nextCursor: null }))),
      },
    });
    const locations = [
      { location: { kind: 'space', id: SPACE_ID }, filter: { spaceId: SPACE_ID } },
      { location: { kind: 'folder', id: FOLDER_ID }, filter: { folderId: FOLDER_ID } },
      { location: { kind: 'list', id: LIST_IN_FOLDER_ID }, filter: { listId: LIST_IN_FOLDER_ID } },
    ];
    for (const { location } of locations) {
      const result = await callTool(app, 'list_docs', { location });
      expect(result.structuredContent?.['items']).toMatchObject([{ ref: 'DOC-1', resource: 'app://doc/DOC-1' }]);
    }
    expect(asked.map((args) => args.length)).toEqual([2, 2, 2]);
    expect(asked.map((args) => args[1])).toEqual(locations.map(({ filter }) => ({ ...filter, cursor: undefined, limit: 50 })));
  });

  it('[mcp:rename-tools] get_context of a doc in a "Local only" space, or out of the token root, is the core not_found doc as it came, without MCP reading the AI policy', async () => {
    const read = readOf('get_context');
    for (const root of [{ kind: 'workspace' }, { kind: 'space', id: SPACE_ID }] as const) {
      const { calls, scopeCalls, core } = recordingCore({ ...read, args: { ref: 'DOC-7' } }, root, new DomainFailure(notFound('doc')));
      const body = errorOf(await callTool(createTestMcp({ core }).app, 'get_context', { ref: 'DOC-7' }));
      expect(body).toEqual(toolErrorOf(new DomainFailure(notFound('doc')), body.traceId).body);
      expect(calls).toEqual([[expect.objectContaining({ tokenId: MCP_TOKEN_ID }), expect.objectContaining({ ref: 'DOC-7' })]]);
      expect(scopeCalls).toEqual([]);
    }
  });

  it('[mcp:collections-scope-in-core] search hands the core what it returned, unfiltered: a doc and a task of another list come out as they came', async () => {
    const items = [taskHit(1, OTHER_LIST_ID), docHit(2)];
    const { app } = createTestMcp({ core: { search: () => Promise.resolve({ ...EMPTY_SEARCH, items }) } });
    const result = await callTool(app, 'search', { q: 'task' });
    expect(result.structuredContent?.['items']).toEqual(items);
  });
});
