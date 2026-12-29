import {
  ActorId,
  conflict,
  forbidden,
  MCP_TOOL_NAMES,
  notFound,
  missingScope,
  TagId,
  validation,
  type ExecutionContextInput,
  type ListTasksOutput,
  type TaskOutput,
} from '@physalis/contracts';
import { DomainFailure, type Core } from '@physalis/core';
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  AGENT_ACTOR_ID,
  docHit,
  EMPTY_SEARCH,
  pagedSearch,
  type SearchCall,
  taskHit,
  FOLDER_ID,
  HIERARCHY,
  LIST_IN_FOLDER_ID,
  LIST_STATUSES,
  LIST_IN_SPACE_ID,
  LIST_IN_FOLDER_ID as TASK_LIST,
  MCP_TOKEN_ID,
  MCP_TOKEN_TEXT,
  NO_SCOPE_READS,
  OTHER_LIST_ID,
  resolvingRefs,
  SPACE_ID,
  summary,
  TASK,
  WORKSPACE_ID,
  AUTH,
} from '../test-kit/fake-core.ts';
import { callTool, countOf, createTestMcp, errorOf, field, listTools, refsOf, rpc, T0, type ToolResult } from '../test-kit/harness.ts';
import { installTracing } from '../test-kit/tracing.ts';
import { estimateTokens, responseTokens } from './budget.ts';

const jsonOf = (result: ToolResult): string => JSON.stringify(result.structuredContent);

const TRACE_ID = /^[0-9a-f]{32}$/;
const TAG_A = TagId.parse('019a0000-0000-7000-8000-000000004001');
const TAG_B = TagId.parse('019a0000-0000-7000-8000-000000004002');
const LIST_TASKS_DESCRIPTION_SHA256_BEFORE = '0e55b97811f63b508c5d13cf348a6fff4b636870c1059bbd27e42e64beea96dd';
const UPDATE_TASK_DESCRIPTION_SHA256 = 'ca63584165433afc713e1d37f7dd8ced352c91ca84088e5e84f75bdc3b4e02d4';
const READ_TOOLS = [
  'search',
  'get_item',
  'list_tasks',
  'get_context',
  'get_plan',
  'get_session',
  'list_hierarchy',
  'list_actors',
  'list_tags',
  'get_list',
  'list_docs',
  'list_comments',
  'get_task_activity',
  'find_tasks',
  'list_doc_versions',
  'get_doc_version',
  'begin_download',
  'read_attachment',
  'list_references',
];
const withAuth = (): Partial<Core> => ({
  authenticateMcpToken: (token) => Promise.resolve(token === MCP_TOKEN_TEXT ? AUTH : null),
  getHierarchy: () => Promise.resolve(HIERARCHY),
});

describe('tool list', () => {
  it('[mcp:description-with-hash] all the tools, in order, with an English description, input schema and output schema', async () => {
    const { app } = createTestMcp();
    const tools = await listTools(app);

    expect(tools.map((tool) => tool.name)).toEqual([...MCP_TOOL_NAMES]);
    for (const tool of tools) {
      expect(tool.description.length).toBeGreaterThan(80);
      expect(tool.inputSchema.type).toBe('object');
      expect(tool.outputSchema.type).toBe('object');
      const variants = tool.outputSchema.anyOf.slice(0, -1);
      const failure = tool.outputSchema.anyOf.at(-1);
      expect(tool.outputSchema.anyOf).toHaveLength(tool.name === 'get_item' ? 3 : 2);
      for (const success of variants) expect(Object.keys(success.properties)).toContain('trace_id');
      expect(failure?.required).toEqual(['error']);
      const reads = READ_TOOLS.includes(tool.name);
      expect(tool.annotations.readOnlyHint).toBe(reads);
      if (reads) expect(tool.description).toContain('Read: always allowed');
      else expect(tool.description).toMatch(/\b(?:tasks|attachments|docs|structure):(?:write|archive) permission\b/);
    }
  });

  it('each write tool asks for the idempotency key, and no tool asks for a workspace, actor or session', async () => {
    const { app } = createTestMcp();
    for (const tool of await listTools(app)) {
      const properties = Object.keys(tool.inputSchema.properties);
      for (const forbiddenArgument of ['workspaceId', 'actorId', 'sessionId', 'tokenId', 'userId']) expect(properties).not.toContain(forbiddenArgument);
      if (!READ_TOOLS.includes(tool.name) && tool.name !== 'begin_upload') expect(tool.inputSchema.required).toContain('idempotencyKey');
    }
  });

  it('no tool runs a command, queries SQL or requests a URL: only those in the contract, and an unknown one is a protocol error', async () => {
    const { app } = createTestMcp();
    const { result, error } = await rpc(app, 'tools/call', { name: 'run_sql', arguments: { sql: 'select 1' } });
    expect(result).toBeUndefined();
    expect(error?.code).toBe(-32602);
  });
});

describe('span of each tool call', () => {
  let tracing: ReturnType<typeof installTracing> | undefined;

  afterEach(async () => {
    await tracing?.dispose();
    tracing = undefined;
  });

  it('[mcp:description-with-hash] the span carries the tool name and the sha256 of the description the agent saw, with the workspace convention', async () => {
    tracing = installTracing();
    const { app } = createTestMcp();
    const listed = new Map((await listTools(app)).map((tool) => [tool.name, createHash('sha256').update(tool.description, 'utf8').digest('hex')]));

    for (const name of MCP_TOOL_NAMES) await callTool(app, name, {});

    const spans = tracing.spansNamed('mcp_tool.call');
    expect(spans.map((span) => span.attributes['mcp.tool.name'])).toEqual([...MCP_TOOL_NAMES]);
    for (const span of spans) {
      const name = String(span.attributes['mcp.tool.name']);
      expect(span.attributes['mcp.tool.description_sha256']).toBe(listed.get(name));
      expect(span.attributes).toMatchObject({ workspace_id: WORKSPACE_ID, session_id: 'none', feature: 'mcp' });
    }
    expect(new Set(spans.map((span) => span.attributes['mcp.tool.description_sha256'])).size).toBe(MCP_TOOL_NAMES.length);
  });

  it('the span of a tool with a domain error carries the error code; that of an unexpected error also marks a failure', async () => {
    tracing = installTracing();
    const { app } = createTestMcp({
      core: {
        search: () => Promise.reject(new DomainFailure(forbidden())),
        getTask: () => Promise.reject(new Error('it broke')),
      },
    });
    await callTool(app, 'search', { q: 'script' });
    await callTool(app, 'get_item', { ref: 'TASK-1' });

    const [domain, unexpected] = tracing.spansNamed('mcp_tool.call');
    expect(domain?.attributes['error.type']).toBe('forbidden');
    expect(domain?.status.code).toBe(0);
    expect(unexpected?.attributes['error.type']).toBe('internal');
    expect(unexpected?.status.code).toBe(2);
  });

  it('the tool span is the parent of the core spans', async () => {
    tracing = installTracing();
    const { trace } = await import('@opentelemetry/api');
    const { app } = createTestMcp({
      core: {
        search: () => {
          trace.getTracer('core').startSpan('task.search').end();
          return Promise.resolve(EMPTY_SEARCH);
        },
      },
    });
    await callTool(app, 'search', { q: 'script' });

    const [toolSpan] = tracing.spansNamed('mcp_tool.call');
    const [coreSpan] = tracing.spansNamed('task.search');
    expect(coreSpan?.parentSpanContext?.spanId).toBe(toolSpan?.spanContext().spanId);
  });
});

describe('[mcp:error-mapping] domain errors in the tools', () => {
  it.each([
    ['not_found', notFound('task'), 'not_found', { resource: 'task' }],
    ['forbidden', forbidden(), 'forbidden', undefined],
    ['conflict on revision', conflict('revision'), 'conflict', { reason: 'revision' }],
    ['conflict on idempotency', conflict('idempotency'), 'conflict', { reason: 'idempotency' }],
    ['forbidden for a missing permission', missingScope('tasks:write'), 'forbidden', { scope: 'tasks:write' }],
    ['validation', validation([{ path: ['title'], code: 'too_small' }]), 'validation', { issues: [{ path: ['title'], code: 'too_small' }] }],
  ] as const)('[mcp:error-mapping] %s comes out as a result with isError, the structured error, the trace_id and the text equal to its JSON', async (_name, domainError, code, details) => {
    const { app } = createTestMcp({ core: { createTask: () => Promise.reject(new DomainFailure(domainError)) } });

    const result = await callTool(app, 'create_task', { listId: TASK_LIST, title: 'Secret of the client', idempotencyKey: 'k-1' });

    expect(result.isError).toBe(true);
    const error = errorOf(result);
    expect(error.code).toBe(code);
    expect(error.details).toEqual(details);
    expect(error.traceId).toMatch(TRACE_ID);
    expect(result.content).toEqual([{ type: 'text', text: jsonOf(result) }]);
    expect(jsonOf(result)).toContain(`"code":"${code}"`);
    expect(jsonOf(result)).toContain(`"traceId":"${error.traceId}"`);
    expect(JSON.stringify(result)).not.toContain('Secret of the client');
  });

  it('[mcp:error-mapping] the structured error carries the resource, the reason and each invalid field', async () => {
    const { app } = createTestMcp({
      core: {
        getTask: () => Promise.reject(new DomainFailure(notFound('task'))),
        updateTask: () => Promise.reject(new DomainFailure(conflict('revision'))),
        createTask: () => Promise.reject(new DomainFailure(validation([{ path: ['changes', 'title'], code: 'too_big' }, { path: ['listId'], code: 'invalid_value' }]))),
      },
    });
    expect(errorOf(await callTool(app, 'get_item', { ref: 'TASK-9' })).details).toEqual({ resource: 'task' });
    expect(errorOf(await callTool(app, 'update_task', { taskId: TASK.id, expectedRevision: 1, changes: { title: 'x' }, idempotencyKey: 'k-2' })).details).toEqual({ reason: 'revision' });
    const invalid = errorOf(await callTool(app, 'create_task', { listId: TASK_LIST, title: 'x', idempotencyKey: 'k-3' }));
    expect(invalid.details?.issues).toEqual([
      { path: ['changes', 'title'], code: 'too_big' },
      { path: ['listId'], code: 'invalid_value' },
    ]);
  });

  it('[mcp:missing-scope] the text of a missing permission names the scope and where the person adds it', async () => {
    const { app } = createTestMcp({
      core: { createTask: () => Promise.reject(new DomainFailure(missingScope('tasks:write'))) },
    });
    const error = errorOf(await callTool(app, 'create_task', { listId: TASK_LIST, title: 'x', idempotencyKey: 'k-4' }));
    expect(error.details).toEqual({ scope: 'tasks:write' });
    expect(error.message).toBe('Your connection does not have the permission this write needs: tasks:write. The person can add it to the connection in "Tokens do MCP".');
  });

  it('[mcp:error-mapping] an unexpected core error becomes internal, without the message, and the log carries only the type', async () => {
    const { app, logs } = createTestMcp({ core: { getTask: () => Promise.reject(new TypeError('failure with the password database-secret')) } });

    const result = await callTool(app, 'get_item', { ref: 'TASK-1' });

    expect(result.isError).toBe(true);
    expect(errorOf(result)).toMatchObject({ code: 'internal', message: 'Unexpected error. Try again.' });
    expect(JSON.stringify(result)).not.toContain('database-secret');
    expect(logs.text()).toContain('"error_type":"TypeError"');
    expect(logs.text()).toContain('"tool":"get_item"');
    expect(logs.text()).not.toContain('database-secret');
  });

  it('[mcp:error-mapping] invalid arguments become validation with the paths under arguments, without the value', async () => {
    const { app } = createTestMcp();

    const result = await callTool(app, 'create_task', { listId: 'not-a-uuid', title: '', idempotencyKey: 'with space', descriptionMd: 'content of the client' });

    expect(result.isError).toBe(true);
    const error = errorOf(result);
    expect(error.code).toBe('validation');
    const paths = (error.details?.issues ?? []).map((issue) => issue.path.join('.'));
    expect(paths).toEqual(expect.arrayContaining(['arguments.listId', 'arguments.title', 'arguments.idempotencyKey']));
    expect(JSON.stringify(result)).not.toContain('content of the client');
  });

  it('calling a tool without the arguments field is validation, not a protocol error', async () => {
    const { app } = createTestMcp();
    const result = await callTool(app, 'list_tasks');
    expect(errorOf(result).code).toBe('validation');
    expect(errorOf(result).details?.issues).toEqual([{ path: ['arguments', 'listId'], code: 'invalid_type' }]);
  });

  it('a structure outside the output contract never goes out: it becomes internal', async () => {
    const { app, logs } = createTestMcp({
      core: { createTask: () => Promise.resolve({ response: { id: TASK.id, ref: TASK.ref, revision: 0 }, replayed: false }) },
    });
    const result = await callTool(app, 'create_task', { listId: TASK_LIST, title: 'x', idempotencyKey: 'k-4' });
    expect(result.isError).toBe(true);
    expect(errorOf(result).code).toBe('internal');
    expect(logs.text()).toContain('"error_type":"ZodError"');
  });
});

const SEARCH_DESCRIPTION_SHA256_LEXICAL = 'fe31b1e5c5ea85bdae0e3154b9f580422e6dec89be47c30c66f455ff17885563';

describe('search', () => {
  it('[mcp:hybrid-search] calls the core with only the token context and the request (no scope: the core reads the token one), and returns the page as it came', async () => {
    const calls: SearchCall[] = [];
    const items = [taskHit(1), { ...taskHit(2), title: 'Line\nwith break' }, docHit(3)];
    const contexts: unknown[] = [];
    const search = pagedSearch(items, { layers: ['lexical', 'semantic'] }, calls);
    const { app } = createTestMcp({
      core: {
        search: (...args) => {
          contexts.push(args[0]);
          return search(...args);
        },
      },
    });

    const result = await callTool(app, 'search', { q: ' script ' });

    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({ items, nextCursor: null, degraded: false, layers: ['lexical', 'semantic'] });
    expect(result.structuredContent?.['trace_id']).toMatch(TRACE_ID);
    expect(contexts).toEqual([{ workspaceId: WORKSPACE_ID, actorId: AGENT_ACTOR_ID, tokenId: MCP_TOKEN_ID, traceId: result.structuredContent?.['trace_id'] }]);
    expect(calls).toEqual([{ input: { q: 'script', limit: 20 }, argumentCount: 2 }]);
    expect(field(result, 'items', z.array(z.object({ kind: z.string(), ref: z.string() }))).map(({ kind, ref }) => `${kind} ${ref}`)).toEqual(['task TASK-1', 'task TASK-2', 'doc DOC-3']);
    expect(field(result, 'items', z.array(z.unknown()))[2]).toMatchObject({ ref: 'DOC-3', title: 'Doc 3', location: { kind: 'folder', id: FOLDER_ID } });
    expect(jsonOf(result)).toContain(`"trace_id":"${String(result.structuredContent?.['trace_id'])}"`);
    expect(result.structuredContent?.['degraded']).toBe(false);
  });

  it('[mcp:hybrid-search] passes the validated filters and kinds to the core; an invalid filter is validation without calling the core', async () => {
    const calls: SearchCall[] = [];
    const { app } = createTestMcp({ core: { ...withAuth(), search: pagedSearch([], {}, calls) } });
    const args = { q: 'home', limit: 5, cursor: 'p0', listIds: [LIST_IN_FOLDER_ID], statusGroups: ['active'], updatedFrom: '2026-11-01T00:00:00Z', updatedTo: '2026-11-09T00:00:00Z', kinds: ['task'] };

    await callTool(app, 'search', args);

    expect(calls).toEqual([{ input: args, argumentCount: 2 }]);
    for (const invalid of [{ q: 'a', kinds: ['chat'] }, { q: 'a', statusGroups: ['open'] }, { q: 'a', listIds: ['home'] }, { q: 'a', updatedFrom: '2026-11-10T00:00:00Z', updatedTo: '2026-11-09T00:00:00Z' }]) {
      expect(errorOf(await callTool(app, 'search', invalid)).code).toBe('validation');
    }
    expect(calls).toHaveLength(1);
  });

  it('[mcp:hybrid-search] does not filter after the core: what the core returned comes out whole, even from another list', async () => {
    const mixed = [taskHit(1, OTHER_LIST_ID), taskHit(2), taskHit(3, LIST_IN_SPACE_ID)];
    const { app } = createTestMcp({ core: { ...withAuth(), search: pagedSearch(mixed) } });
    const result = await callTool(app, 'search', { q: 'task' });
    expect(refsOf(result)).toEqual(['TASK-1', 'TASK-2', 'TASK-3']);
  });

  it('[mcp:hybrid-search] with degraded, the response says so and the description explains that the semantic search was unavailable', async () => {
    const { app } = createTestMcp({ core: { search: pagedSearch([taskHit(1)], { degraded: true, layers: ['lexical'] }) } });
    const result = await callTool(app, 'search', { q: 'script' });
    expect(result.structuredContent).toMatchObject({ degraded: true, layers: ['lexical'] });
    const search = (await listTools(app)).find((tool) => tool.name === 'search');
    expect(search?.description).toContain('If degraded is true, semantic search was unavailable and the results came from keywords only');
  });

  it('[mcp:hybrid-search] with no result: an empty list and no cursor', async () => {
    const { app } = createTestMcp({ core: { search: () => Promise.resolve(EMPTY_SEARCH) } });
    const result = await callTool(app, 'search', { q: 'nothing' });
    expect(result.structuredContent).toMatchObject({ items: [], nextCursor: null });
    expect(countOf(result)).toBe(0);
  });

  it('[mcp:hybrid-search] passes the core nextCursor and paginates by it, without repeating or missing', async () => {
    const all = [1, 2, 3, 4, 5].map((n) => taskHit(n));
    const { app } = createTestMcp({ core: { search: pagedSearch(all) } });

    const first = await callTool(app, 'search', { q: 'task', limit: 2 });
    const second = await callTool(app, 'search', { q: 'task', limit: 2, cursor: first.structuredContent?.['nextCursor'] });
    const third = await callTool(app, 'search', { q: 'task', limit: 2, cursor: second.structuredContent?.['nextCursor'] });

    expect(first.structuredContent?.['nextCursor']).toBe('p2');
    expect(refsOf(first)).toEqual(['TASK-1', 'TASK-2']);
    expect(refsOf(second)).toEqual(['TASK-3', 'TASK-4']);
    expect(refsOf(third)).toEqual(['TASK-5']);
    expect(third.structuredContent?.['nextCursor']).toBeNull();
    expect(jsonOf(first)).toContain('"nextCursor":"p2"');
    const search = (await listTools(app)).find((tool) => tool.name === 'search');
    expect(search?.description).toContain('when nextCursor is not null, repeat the call with it as cursor');
  });

  it('[mcp:hybrid-search] maps the core errors: cursor from another query, stale cursor, list outside', async () => {
    for (const error of [validation([{ path: ['cursor'], code: 'cursor_query_mismatch' }]), validation([{ path: ['cursor'], code: 'cursor_stale' }]), notFound('list')]) {
      const { app } = createTestMcp({ core: { search: () => Promise.reject(new DomainFailure(error)) } });
      const result = await callTool(app, 'search', { q: 'a', cursor: 'p1' });
      expect(result.isError).toBe(true);
      expect(errorOf(result).code).toBe(error.kind);
      if (error.kind === 'validation') expect(errorOf(result).details?.issues).toEqual(error.issues);
    }
  });

  it('[mcp:hybrid-search] the response cut redoes the query with the limit that fit, for the right nextCursor, and the continuation brings the rest', async () => {
    const all = Array.from({ length: 40 }, (_, index) => ({ ...taskHit(index + 1), title: `Title ${String(index + 1)} ${'long '.repeat(40)}` }));
    const calls: SearchCall[] = [];
    const { app } = createTestMcp({ deps: { responseTokenLimit: 1500 }, core: { search: pagedSearch(all, {}, calls) } });

    const first = await callTool(app, 'search', { q: 'title', limit: 50 });
    const count = countOf(first);
    expect(count).toBeGreaterThan(0);
    expect(count).toBeLessThan(40);
    expect(calls.map((call) => call.input.limit)).toEqual([50, count]);
    expect(calls.map((call) => call.argumentCount)).toEqual([2, 2]);
    expect(first.structuredContent?.['nextCursor']).toBe(`p${String(count)}`);

    const seen: string[] = [...refsOf(first)];
    let cursor: unknown = first.structuredContent?.['nextCursor'];
    while (cursor !== null && cursor !== undefined) {
      const page = await callTool(app, 'search', { q: 'title', limit: 50, cursor });
      expect(responseTokens(page.structuredContent)).toBeLessThanOrEqual(1500);
      seen.push(...refsOf(page));
      cursor = page.structuredContent?.['nextCursor'];
    }
    expect(seen).toEqual(all.map((item) => item.ref));
  });

  it('[mcp:limited-response] even with a limit smaller than one item, the response advances one item at a time', async () => {
    const all = [taskHit(1), taskHit(2)].map((item) => ({ ...item, title: 'x'.repeat(4000) }));
    const { app } = createTestMcp({ deps: { responseTokenLimit: 200 }, core: { search: pagedSearch(all) } });
    const first = await callTool(app, 'search', { q: 'x' });
    expect(countOf(first)).toBe(1);
    expect(first.structuredContent?.['nextCursor']).toBe('p1');
  });

  it('[mcp:search-with-excerpt] the excerpt comes out in structuredContent and in a one-line quote, with the matching part in bold', async () => {
    const snippet = [
      { text: '…Bring the ', match: false },
      { text: 'spreadsheet', match: true },
      { text: ' of\n\ncosts and - item\n# title ', match: false },
      { text: 'spreadsheet', match: true },
    ];
    const { app } = createTestMcp({ core: { search: pagedSearch([{ ...taskHit(1), snippet }, taskHit(2)]) } });

    const result = await callTool(app, 'search', { q: 'spreadsheet' });

    expect(result.structuredContent).toMatchObject({ items: [{ ref: 'TASK-1', snippet }, { ref: 'TASK-2', snippet: null }] });
    const parts = field(result, 'items', z.array(z.object({ snippet: z.array(z.object({ text: z.string(), match: z.boolean() })).nullable() })))[0]?.snippet ?? [];
    expect(parts.filter((part) => part.match).map((part) => part.text)).toEqual(['spreadsheet', 'spreadsheet']);
    expect(jsonOf(result)).not.toContain('**');
    const search = (await listTools(app)).find((tool) => tool.name === 'search');
    expect(search?.description).toContain('match true marks the parts that match the query');
  });

  it('[mcp:hybrid-search] the versioned description is the hybrid search one: tasks and docs, degraded, app://doc/DOC-n and a new sha256', async () => {
    const { app } = createTestMcp();
    const search = (await listTools(app)).find((tool) => tool.name === 'search');
    const description = search?.description ?? '';
    for (const part of ['Hybrid search', 'tasks and docs', 'degraded', 'app://doc/DOC-3', 'get_item', 'excerpt']) expect(description).toContain(part);
    expect(createHash('sha256').update(description, 'utf8').digest('hex')).not.toBe(SEARCH_DESCRIPTION_SHA256_LEXICAL);
  });

  it('[mcp:search-with-fields] the output schema validates the fields: a date outside the format in the core result does not go out', async () => {
    const { app } = createTestMcp({ core: { search: pagedSearch([{ ...taskHit(1), updatedAt: 'tomorrow' }]) } });
    const result = await callTool(app, 'search', { q: 'script' });
    expect(result.isError).toBe(true);
    expect(errorOf(result).code).toBe('internal');
  });
});

describe('get_item', () => {
  const core = (overrides: Partial<Core> = {}): Partial<Core> => ({
    getTask: () => Promise.resolve(TASK),
    listSubtasks: () => Promise.resolve({ items: [] }),
    listTaskTags: () => Promise.resolve({ items: [] }),
    ...overrides,
  });

  it('reads the task by ref or by id, with metadata, revision and the Markdown description', async () => {
    const asked: string[] = [];
    const { app } = createTestMcp({ core: core({ getTask: (_ctx, locator) => { asked.push(locator); return Promise.resolve(TASK); } }) });

    const byRef = await callTool(app, 'get_item', { ref: 'TASK-1' });
    const byId = await callTool(app, 'get_item', { id: TASK.id });

    expect(asked).toEqual(['TASK-1', TASK.id]);
    expect(byRef.structuredContent).toMatchObject({
      item: {
        id: TASK.id,
        ref: 'TASK-1',
        title: TASK.title,
        revision: 3,
        priority: 'high',
        dueDate: '2026-11-20',
        estimateMinutes: 30,
        descriptionMd: TASK.descriptionMd,
        descriptionOffset: 0,
        descriptionLength: Array.from(TASK.descriptionMd).length,
      },
      subtasks: { total: 0, closed: 0 },
      subtaskLinks: [],
      nextCursor: null,
    });
    expect(byRef.structuredContent?.['item']).toMatchObject({ ref: 'TASK-1', title: 'Review the launch action', revision: 3 });
    expect(field(byRef, 'item', z.object({ descriptionMd: z.string() })).descriptionMd).toContain('Check **the script** with the team.');
    expect(byRef.structuredContent?.['subtaskLinks']).toEqual([]);
    expect({ ...byId.structuredContent, trace_id: undefined }).toEqual({ ...byRef.structuredContent, trace_id: undefined });
  });

  it('requires ref or id, only one of the two', async () => {
    const { app } = createTestMcp({ core: core() });
    for (const args of [{}, { ref: 'TASK-1', id: TASK.id }]) {
      const result = await callTool(app, 'get_item', args);
      expect(errorOf(result).details?.issues).toEqual([{ path: ['arguments', 'ref'], code: 'custom' }]);
    }
  });

  it('lists the subtasks as links (the first 50) with the total and how many are closed, and the parent task by id', async () => {
    const children = Array.from({ length: 52 }, (_, index) =>
      summary(index + 10, { parentTaskId: TASK.id, statusGroup: index === 0 || index === 51 ? 'closed' : 'not_started' }),
    );
    const { app } = createTestMcp({ core: core({ getTask: () => Promise.resolve({ ...TASK, parentTaskId: summary(1).id }), listSubtasks: () => Promise.resolve({ items: children }) }) });

    const result = await callTool(app, 'get_item', { ref: 'TASK-1' });

    expect(result.structuredContent?.['subtasks']).toEqual({ total: 52, closed: 2 });
    expect(countOf(result, 'subtaskLinks')).toBe(50);
    expect(field(result, 'subtaskLinks', z.array(z.unknown()))[0]).toMatchObject({ ref: 'TASK-10', title: 'Task 10', statusGroup: 'closed' });
    expect(result.structuredContent?.['item']).toMatchObject({ parentTaskId: summary(1).id });
    expect(jsonOf(result)).toContain('"subtasks":{"total":52,"closed":2}');
    expect(jsonOf(result)).toContain(`"parentTaskId":"${summary(1).id}"`);
  });

  it('[mcp:subtasks-same-format] list_tasks and get_item of the same task return the subtasks as the same { total, closed }', async () => {
    const parent = summary(1, { subtasks: { total: 3, closed: 1 } });
    const children = [
      summary(10, { parentTaskId: parent.id, statusGroup: 'closed' }),
      summary(11, { parentTaskId: parent.id, statusGroup: 'active' }),
      summary(12, { parentTaskId: parent.id, statusGroup: 'not_started' }),
    ];
    const { app } = createTestMcp({
      core: {
        getTask: () => Promise.resolve({ ...TASK, id: parent.id }),
        listSubtasks: () => Promise.resolve({ items: children }),
        listTaskTags: () => Promise.resolve({ items: [] }),
        listTasks: () => Promise.resolve({ items: [parent], nextCursor: null, total: 1 }),
      },
    });

    const listed = await callTool(app, 'list_tasks', { listId: TASK_LIST });
    const read = await callTool(app, 'get_item', { ref: 'TASK-1' });

    const fromList = field(listed, 'items', z.array(z.object({ subtasks: z.unknown() })))[0]?.subtasks;
    expect(fromList).toEqual({ total: 3, closed: 1 });
    expect(read.structuredContent?.['subtasks']).toEqual(fromList);
    expect(read.structuredContent).not.toHaveProperty('subtasksTotal');
    expect(jsonOf(listed)).toContain('"subtasks":{"total":3,"closed":1}');
    expect(jsonOf(read)).toContain('"subtasks":{"total":3,"closed":1}');
    expect(countOf(read, 'subtaskLinks')).toBe(3);
  });

  it('a task with no description returns an empty description and no cursor', async () => {
    const { app } = createTestMcp({ core: core({ getTask: () => Promise.resolve({ ...TASK, descriptionMd: '' }) }) });
    const result = await callTool(app, 'get_item', { ref: 'TASK-1' });
    expect(result.structuredContent?.['item']).toMatchObject({ descriptionMd: '', descriptionLength: 0 });
    expect(result.structuredContent?.['nextCursor']).toBeNull();
  });

  it('an archived task is not_found, like one from another workspace or a deleted one (which the core already refuses)', async () => {
    const archived: TaskOutput = { ...TASK, archivedAt: '2026-11-07T13:00:00.000Z' };
    const { app } = createTestMcp({ core: core({ getTask: () => Promise.resolve(archived) }) });
    const result = await callTool(app, 'get_item', { ref: 'TASK-1' });
    expect(errorOf(result)).toMatchObject({ code: 'not_found', details: { resource: 'task' } });

    const missing = createTestMcp({ core: core({ getTask: () => Promise.reject(new DomainFailure(notFound('task'))) }) });
    expect(errorOf(await callTool(missing.app, 'get_item', { ref: 'TASK-1' })).code).toBe('not_found');
  });

  it('with a root on the token, a task outside it is not_found and inside it is read', async () => {
    const inside = createTestMcp({ core: core({ ...withAuth(), ...NO_SCOPE_READS }) });
    expect((await callTool(inside.app, 'get_item', { ref: 'TASK-1' })).isError).toBeUndefined();

    const outside = createTestMcp({ core: core({ ...withAuth(), ...NO_SCOPE_READS, getTask: () => Promise.reject(new DomainFailure(notFound('task'))) }) });
    expect(errorOf(await callTool(outside.app, 'get_item', { ref: 'TASK-1' }))).toMatchObject({ code: 'not_found', details: { resource: 'task' } });
  });

  it('[mcp:get-item-tags] get_item carries the tags (id, name and color) in the order they were applied, in the structured response and in a line of text', async () => {
    const tags = [
      { id: TAG_B, name: 'ui', color: 'pink' as const },
      { id: TAG_A, name: 'backend', color: 'blue' as const },
    ];
    const asked: string[] = [];
    const { app } = createTestMcp({ core: core({ listTaskTags: (_ctx, locator) => { asked.push(locator); return Promise.resolve({ items: tags }); } }) });

    const result = await callTool(app, 'get_item', { ref: 'TASK-1' });

    expect(result.structuredContent?.['tags']).toEqual(tags);
    expect(field(result, 'tags', z.array(z.object({ name: z.string() }))).map((tag) => tag.name)).toEqual(['ui', 'backend']);
    expect(asked).toEqual([TASK.id]);
    const without = await callTool(createTestMcp({ core: core() }).app, 'get_item', { ref: 'TASK-1' });
    expect(without.structuredContent?.['tags']).toEqual([]);
    expect(jsonOf(without)).toContain('"tags":[]');
  });

  it('[mcp:get-item-tags] outside the token root the task is not_found and the tags are not even read; an archived task does not reach them either', async () => {
    let reads = 0;
    const countingTags = () => {
      reads += 1;
      return Promise.resolve({ items: [] });
    };
    const outside = createTestMcp({
      core: core({ ...withAuth(), ...NO_SCOPE_READS, getTask: () => Promise.reject(new DomainFailure(notFound('task'))), listTaskTags: countingTags }),
    });
    const archived = createTestMcp({ core: core({ getTask: () => Promise.resolve({ ...TASK, archivedAt: '2026-11-07T13:00:00.000Z' }), listTaskTags: countingTags }) });
    const inside = createTestMcp({ core: core({ ...withAuth(), listTaskTags: countingTags }) });

    expect(errorOf(await callTool(outside.app, 'get_item', { ref: 'TASK-1' }))).toMatchObject({ code: 'not_found', details: { resource: 'task' } });
    expect(errorOf(await callTool(archived.app, 'get_item', { ref: 'TASK-1' })).code).toBe('not_found');
    expect(reads).toBe(0);
    expect((await callTool(inside.app, 'get_item', { ref: 'TASK-1' })).isError).toBeUndefined();
    expect(reads).toBe(1);
  });

  it('[mcp:get-item-tags] the get_item description mentions the tags', async () => {
    const { app } = createTestMcp();
    const tool = (await listTools(app)).find((candidate) => candidate.name === 'get_item');
    expect(tool?.description).toContain('tags');
    expect(Object.keys(tool?.outputSchema.anyOf[0]?.properties ?? {})).toContain('tags');
  });

  it('[mcp:limited-response] a description above the limit comes cut with a cursor, and the continuation rebuilds it whole (emoji included)', async () => {
    const description = Array.from({ length: 3000 }, (_, index) => (index % 7 === 0 ? '🚀' : 'café ')).join('');
    const { app } = createTestMcp({ deps: { responseTokenLimit: 1000 }, core: core({ getTask: () => Promise.resolve({ ...TASK, descriptionMd: description }) }) });

    let rebuilt = '';
    let cursor: unknown;
    let pages = 0;
    do {
      const result = await callTool(app, 'get_item', { ref: 'TASK-1', ...(cursor === undefined ? {} : { cursor }) });
      expect(responseTokens(result.structuredContent)).toBeLessThanOrEqual(1000);
      const item = field(result, 'item', z.object({ descriptionMd: z.string(), descriptionOffset: z.number(), descriptionLength: z.number() }));
      expect(item.descriptionOffset).toBe(Array.from(rebuilt).length);
      expect(item.descriptionLength).toBe(Array.from(description).length);
      rebuilt += item.descriptionMd;
      cursor = result.structuredContent?.['nextCursor'] ?? undefined;
      pages += 1;
    } while (cursor !== undefined && cursor !== null);

    expect(pages).toBeGreaterThan(2);
    expect(rebuilt).toBe(description);
    expect(estimateTokens(description.length)).toBeGreaterThan(1000);
  });

  it('the description cursor of an old revision is validation cursor_stale, and that of another task is cursor_query_mismatch', async () => {
    const description = 'word '.repeat(2000);
    let current: TaskOutput = { ...TASK, descriptionMd: description };
    const { app } = createTestMcp({ deps: { responseTokenLimit: 800 }, core: core({ getTask: () => Promise.resolve(current) }) });
    const first = await callTool(app, 'get_item', { ref: 'TASK-1' });
    const cursor = first.structuredContent?.['nextCursor'];

    current = { ...current, revision: 4 };
    expect(errorOf(await callTool(app, 'get_item', { ref: 'TASK-1', cursor })).details?.issues).toEqual([{ path: ['cursor'], code: 'cursor_stale' }]);

    current = { ...current, id: summary(7).id };
    expect(errorOf(await callTool(app, 'get_item', { ref: 'TASK-1', cursor })).details?.issues).toEqual([{ path: ['cursor'], code: 'cursor_query_mismatch' }]);
  });
});

describe('list_tasks', () => {
  const page = (items: ReturnType<typeof summary>[], nextCursor: string | null = null, total = items.length): ListTasksOutput => ({ items, nextCursor, total });

  it('asks the core for the list with the filters and the order and returns the page with the total and the cursor', async () => {
    const calls: unknown[] = [];
    const { app } = createTestMcp({
      core: {
        listTasks: (ctx: ExecutionContextInput, input) => {
          calls.push([ctx.workspaceId, input]);
          return Promise.resolve(page([summary(1, { priority: 'high', dueDate: '2026-11-20', subtasks: { total: 3, closed: 1 } }), summary(2)], 'cursor-do-core', 9));
        },
      },
    });

    const result = await callTool(app, 'list_tasks', { listId: TASK_LIST, sort: 'due', filters: { priorities: ['high'], showClosed: true }, limit: 2 });

    expect(calls).toEqual([[WORKSPACE_ID, { listId: TASK_LIST, sort: 'due', filters: { priorities: ['high'], showClosed: true }, limit: 2 }]]);
    expect(result.structuredContent).toMatchObject({ nextCursor: 'cursor-do-core', total: 9 });
    expect(countOf(result)).toBe(2);
    expect(field(result, 'items', z.array(z.unknown()))).toMatchObject([
      { ref: 'TASK-1', title: 'Task 1', statusGroup: 'not_started', priority: 'high', dueDate: '2026-11-20', revision: 1, subtasks: { total: 3, closed: 1 } },
      { ref: 'TASK-2', priority: null, dueDate: null },
    ]);
    expect(jsonOf(result)).toContain('"nextCursor":"cursor-do-core"');
  });

  it('[mcp:list-tasks-blockers] list_tasks returns blockedBy and blocking on each task; the description does not change and both channels (structuredContent and its JSON text) carry them', async () => {
    const withBlocks = page([summary(1, { blockedBy: 2, blocking: 1 }), summary(2)]);
    const without = page([summary(1), summary(2)]);
    const { app } = createTestMcp({ core: { listTasks: () => Promise.resolve(withBlocks) } });
    const plain = createTestMcp({ core: { listTasks: () => Promise.resolve(without) } });

    const result = await callTool(app, 'list_tasks', { listId: TASK_LIST });
    const baseline = await callTool(plain.app, 'list_tasks', { listId: TASK_LIST });

    const blocks = z.object({ items: z.array(z.object({ blockedBy: z.int(), blocking: z.int() })) }).parse(result.structuredContent).items;
    expect(blocks).toEqual([
      { blockedBy: 2, blocking: 1 },
      { blockedBy: 0, blocking: 0 },
    ]);
    expect(result.content).toEqual([{ type: 'text', text: jsonOf(result) }]);
    expect(jsonOf(result)).toContain('"blockedBy":2,"blocking":1');
    expect(jsonOf(baseline)).toContain('"blockedBy":0,"blocking":0');
    const tool = (await listTools(app)).find((candidate) => candidate.name === 'list_tasks');
    expect(tool?.description).not.toContain('blockedBy');
    expect(tool?.description).not.toContain('blocking');
  });

  it('[mcp:list-tasks-filter] filters.filter and today reach the core as they came, the description mentions them and the list follows the contract one', async () => {
    const calls: unknown[] = [];
    const filter = {
      kind: 'group',
      id: 'root',
      combinator: 'and',
      children: [
        { kind: 'condition', id: 'a', field: 'priority', operator: 'in', value: ['urgent', 'none'] },
        { kind: 'group', id: 'b', combinator: 'or', children: [{ kind: 'condition', id: 'c', field: 'due', operator: 'overdue', value: null }] },
      ],
    };
    const { app } = createTestMcp({
      core: {
        listTasks: (_ctx, input) => {
          calls.push(input);
          return Promise.resolve(page([summary(1)]));
        },
      },
    });

    const result = await callTool(app, 'list_tasks', { listId: TASK_LIST, today: '2026-11-18', filters: { priorities: [null], filter } });

    expect(result.isError).toBeUndefined();
    expect(calls).toEqual([{ listId: TASK_LIST, today: '2026-11-18', filters: { priorities: ['none'], showClosed: false, filter }, sort: 'manual', limit: 50 }]);
    const tools = await listTools(app);
    expect(tools).toHaveLength(MCP_TOOL_NAMES.length);
    const tool = tools.find((candidate) => candidate.name === 'list_tasks');
    for (const text of ['filters.filter', 'today', 'overdue', 'none', 'combinator', 'field:<id of the custom field>', 'the same filter']) expect(tool?.description).toContain(text);
    const input = JSON.stringify(tool?.inputSchema);
    expect(input).toContain('"filter"');
    expect(input).toContain('FilterGroup');
    expect(input).toContain('"today"');
    expect(tool?.inputSchema.type).toBe('object');
  });

  it('[mcp:list-tasks-filter] a filter outside the contract is validation with the argument path, without calling the core', async () => {
    const calls: unknown[] = [];
    const { app } = createTestMcp({ core: { listTasks: (_ctx, input) => (calls.push(input), Promise.resolve(page([]))) } });

    const result = await callTool(app, 'list_tasks', {
      listId: TASK_LIST,
      filters: { filter: { kind: 'group', id: 'root', combinator: 'xor', children: [] } },
    });

    expect(errorOf(result)).toMatchObject({ code: 'validation' });
    expect(JSON.stringify(result.structuredContent)).toContain('filter');
    expect(calls).toEqual([]);
  });

  it('[mcp:list-tasks-tag] the tagIds filter reaches the core as it came and each task carries the tags, in the structured response and in its JSON text', async () => {
    const calls: unknown[] = [];
    const tagged = [{ id: TAG_A, name: 'backend', color: 'blue' as const }, { id: TAG_B, name: 'ui', color: 'pink' as const }];
    const { app } = createTestMcp({
      core: {
        listTasks: (_ctx, input) => {
          calls.push(input.filters);
          return Promise.resolve(page([summary(1, { tags: tagged }), summary(2)]));
        },
      },
    });

    const result = await callTool(app, 'list_tasks', { listId: TASK_LIST, filters: { tagIds: [TAG_A, TAG_B] } });

    expect(calls).toEqual([{ tagIds: [TAG_A, TAG_B], showClosed: false }]);
    const tags = z.object({ items: z.array(z.object({ tags: z.array(z.unknown()) })) }).parse(result.structuredContent).items.map((item) => item.tags);
    expect(tags).toEqual([tagged, []]);
    expect(jsonOf(result)).toContain(`"tags":${JSON.stringify(tagged)}`);
    expect(jsonOf(result)).toContain('"tags":[]');
  });

  it('[mcp:list-tasks-checklist] list_tasks carries checklist on each task, in the structured response and in its JSON text, and the tool description mentions it', async () => {
    const { app } = createTestMcp({
      core: { listTasks: () => Promise.resolve(page([summary(1, { checklist: { total: 5, closed: 2 } }), summary(2), summary(3, { subtasks: { total: 3, closed: 1 }, checklist: { total: 1, closed: 1 } })])) },
    });

    const result = await callTool(app, 'list_tasks', { listId: TASK_LIST });

    const progress = z.object({ items: z.array(z.object({ checklist: z.object({ total: z.number(), closed: z.number() }) })) }).parse(result.structuredContent).items.map((item) => item.checklist);
    expect(progress).toEqual([{ total: 5, closed: 2 }, { total: 0, closed: 0 }, { total: 1, closed: 1 }]);
    expect(jsonOf(result)).toContain('"checklist":{"total":5,"closed":2}');
    expect(jsonOf(result)).toContain('"checklist":{"total":0,"closed":0}');
    expect(jsonOf(result)).toContain('"subtasks":{"total":3,"closed":1},"tags":[],"checklist":{"total":1,"closed":1}');
    const tool = (await listTools(app)).find((candidate) => candidate.name === 'list_tasks');
    expect(tool?.description).toContain('checklist { total, closed }');
  });

  it('[mcp:list-tasks-fields] list_tasks returns fields by id on each task; the description does not change and both channels (structuredContent and its JSON text) carry them', async () => {
    const levelField = '019a0000-0000-7000-8000-000000009001';
    const effortField = '019a0000-0000-7000-8000-000000009002';
    const option = '019a0000-0000-7000-8000-000000009101';
    const withFields = page([summary(1, { fields: { [levelField]: option, [effortField]: 8 } }), summary(2)]);
    const without = page([summary(1), summary(2)]);
    const { app } = createTestMcp({ core: { listTasks: () => Promise.resolve(withFields) } });
    const plain = createTestMcp({ core: { listTasks: () => Promise.resolve(without) } });

    const result = await callTool(app, 'list_tasks', { listId: TASK_LIST });
    const baseline = await callTool(plain.app, 'list_tasks', { listId: TASK_LIST });

    const fields = z.object({ items: z.array(z.object({ fields: z.record(z.string(), z.union([z.string(), z.number()])) })) }).parse(result.structuredContent).items.map((item) => item.fields);
    expect(fields).toEqual([{ [levelField]: option, [effortField]: 8 }, {}]);
    expect(result.content).toEqual([{ type: 'text', text: jsonOf(result) }]);
    expect(jsonOf(result)).toContain(`"fields":{"${levelField}":"${option}","${effortField}":8}`);
    expect(jsonOf(baseline)).toContain('"fields":{}');
    const tool = (await listTools(app)).find((candidate) => candidate.name === 'list_tasks');
    expect(tool?.description).not.toContain('fields');
  });

  it('[mcp:list-tasks-tag] an invalid tag id is validation with the path, without calling the core, and the tool description mentions the filter and the tags', async () => {
    const asked: unknown[] = [];
    const { app } = createTestMcp({ core: { listTasks: (_ctx, input) => { asked.push(input); return Promise.resolve(page([])); } } });

    const result = await callTool(app, 'list_tasks', { listId: TASK_LIST, filters: { tagIds: ['not-an-id'] } });

    expect(errorOf(result)).toMatchObject({ code: 'validation', details: { issues: [{ path: ['arguments', 'filters', 'tagIds', '0'], code: 'invalid_format' }] } });
    expect(asked).toEqual([]);
    const tool = (await listTools(app)).find((candidate) => candidate.name === 'list_tasks');
    expect(tool?.description).toContain('filters.tagIds');
    expect(JSON.stringify(tool?.inputSchema.properties['filters'])).toContain('tagIds');
  });

  it('each task on the page carries updatedByActorId (who changed it last: the agent, a person or null), and so does the search result', async () => {
    const person = ActorId.parse('019a0000-0000-7000-8000-000000000099');
    const { app } = createTestMcp({
      core: {
        listTasks: () => Promise.resolve(page([summary(1), summary(2, { updatedByActorId: person }), summary(3, { updatedByActorId: null })])),
        search: pagedSearch([taskHit(1), { ...taskHit(2), updatedByActorId: person }, { ...taskHit(3), updatedByActorId: null }]),
      },
    });

    const list = await callTool(app, 'list_tasks', { listId: TASK_LIST });
    const search = await callTool(app, 'search', { q: 'script' });

    const authors = (result: { structuredContent?: Record<string, unknown> | undefined }) =>
      z.object({ items: z.array(z.object({ updatedByActorId: z.string().nullable() })) }).parse(result.structuredContent).items.map((item) => item.updatedByActorId);
    expect(authors(list)).toEqual([AGENT_ACTOR_ID, person, null]);
    expect(authors(search)).toEqual([AGENT_ACTOR_ID, person, null]);
  });

  it('[mcp:filter-no-priority] null in the priority filter asks the core for tasks with no priority (none), alone or together with the others', async () => {
    const calls: unknown[] = [];
    const { app } = createTestMcp({
      core: {
        listTasks: (_ctx, input) => {
          calls.push(input.filters?.priorities);
          return Promise.resolve(page([summary(1)]));
        },
      },
    });

    expect((await callTool(app, 'list_tasks', { listId: TASK_LIST, filters: { priorities: [null] } })).isError).toBeUndefined();
    expect((await callTool(app, 'list_tasks', { listId: TASK_LIST, filters: { priorities: ['urgent', null] } })).isError).toBeUndefined();
    expect((await callTool(app, 'list_tasks', { listId: TASK_LIST, filters: { showClosed: true } })).isError).toBeUndefined();

    expect(calls).toEqual([['none'], ['urgent', 'none'], undefined]);
  });

  it('[mcp:filter-no-priority] none in the priority filter is validation with the path, without calling the core', async () => {
    const asked: unknown[] = [];
    const { app } = createTestMcp({
      core: {
        listTasks: (_ctx, input) => {
          asked.push(input);
          return Promise.resolve(page([]));
        },
      },
    });

    const result = await callTool(app, 'list_tasks', { listId: TASK_LIST, filters: { priorities: ['high', 'none'] } });

    expect(result.isError).toBe(true);
    expect(errorOf(result)).toMatchObject({ code: 'validation', details: { issues: [{ path: ['arguments', 'filters', 'priorities', '1'], code: 'invalid_value' }] } });
    expect(asked).toEqual([]);
  });

  it('[mcp:filter-no-priority] the announced schema accepts null in the priority and the tool description says how to ask for the ones with no priority', async () => {
    const { app } = createTestMcp();
    const tool = (await listTools(app)).find((candidate) => candidate.name === 'list_tasks');
    const filters = JSON.stringify(tool?.inputSchema.properties['filters']);
    expect(filters).toContain('"null"');
    expect(filters).toContain('"urgent"');
    expect(filters).not.toContain('none');
    expect(tool?.description).toContain('null for a task with no priority');
  });

  it('[mcp:list-tasks-list-statuses] the output carries the list statuses, in order, with id, name and group, in structuredContent and in its JSON text', async () => {
    const { app } = createTestMcp({ core: { listTasks: () => Promise.resolve(page([summary(1)])) } });

    const result = await callTool(app, 'list_tasks', { listId: TASK_LIST });

    expect(result.structuredContent?.['statuses']).toEqual(LIST_STATUSES.map(({ id, name, group }) => ({ id, name, group })));
    const text = jsonOf(result);
    const positions = LIST_STATUSES.map((status) => text.indexOf(JSON.stringify({ id: status.id, name: status.name, group: status.group })));
    expect(positions.every((position) => position > 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });

  it('[mcp:list-tasks-list-statuses] the statuses also come on the empty page and on the next page, and count toward the size limit', async () => {
    const empty = createTestMcp({ core: { listTasks: () => Promise.resolve(page([], null, 0)) } });
    expect(field(await callTool(empty.app, 'list_tasks', { listId: TASK_LIST }), 'statuses', z.array(z.object({ id: z.string() }))).map((status) => status.id)).toEqual(
      LIST_STATUSES.map((status) => status.id),
    );

    const items = Array.from({ length: 10 }, (_, index) => summary(index + 1, {}, 300));
    const limited = createTestMcp({
      deps: { responseTokenLimit: 1200 },
      core: { listTasks: (_ctx, input) => Promise.resolve(page(items.slice(0, input.limit ?? 10), 'cursor', 10)) },
    });
    const result = await callTool(limited.app, 'list_tasks', { listId: TASK_LIST });
    expect(countOf(result)).toBeLessThan(10);
    expect(result.structuredContent?.['statuses']).toHaveLength(LIST_STATUSES.length);
    expect(responseTokens(result.structuredContent)).toBeLessThanOrEqual(1200);
  });

  it('[mcp:list-tasks-list-statuses] a list the core does not have is not_found', async () => {
    const { app } = createTestMcp({ core: { listTasks: () => Promise.resolve(page([])), getListStatuses: () => Promise.reject(new DomainFailure(notFound('list'))) } });
    expect(errorOf(await callTool(app, 'list_tasks', { listId: TASK_LIST }))).toMatchObject({ code: 'not_found', details: { resource: 'list' } });
  });

  it('[mcp:list-tasks-description] the description sha256 changed and the description mentions the list statuses and showClosed', async () => {
    const { app } = createTestMcp();
    const tool = (await listTools(app)).find((candidate) => candidate.name === 'list_tasks');
    const sha = createHash('sha256').update(tool?.description ?? '', 'utf8').digest('hex');

    expect(sha).toBe('076fae160f832c2842228069211770d4f2e4c06d056ae70754a39f002db9d64f');
    expect(sha).not.toBe(LIST_TASKS_DESCRIPTION_SHA256_BEFORE);
    expect(tool?.description).toContain('The list statuses');
    expect(tool?.description).toContain('statusId');
    expect(tool?.description).toContain('filters.showClosed: true shows the completed ones');
  });

  it('an empty page states the total and carries no cursor', async () => {
    const { app } = createTestMcp({ core: { listTasks: () => Promise.resolve(page([], null, 0)) } });
    const result = await callTool(app, 'list_tasks', { listId: TASK_LIST });
    expect(result.structuredContent).toMatchObject({ items: [], nextCursor: null, total: 0 });
    expect(countOf(result)).toBe(0);
  });

  it('the core error (cursor from another query, list from another workspace) comes out as an error result', async () => {
    const { app } = createTestMcp({ core: { listTasks: () => Promise.reject(new DomainFailure(notFound('list'))) } });
    expect(errorOf(await callTool(app, 'list_tasks', { listId: TASK_LIST }))).toMatchObject({ code: 'not_found', details: { resource: 'list' } });
  });

  it('[mcp:no-whole-hierarchy] with getHierarchy throwing, list_tasks reads the statuses and the space or folder root through the small reads', async () => {
    const reachedBy = (lists: readonly string[]): Core['listTasks'] => (_ctx, input) =>
      lists.includes(input.listId) ? Promise.resolve(page([summary(1)])) : Promise.reject(new DomainFailure(notFound('list')));
    const space = createTestMcp({ core: { ...withAuth(), ...NO_SCOPE_READS, listTasks: reachedBy([LIST_IN_SPACE_ID, LIST_IN_FOLDER_ID]) } });
    const folder = createTestMcp({ core: { ...withAuth(), ...NO_SCOPE_READS, listTasks: reachedBy([LIST_IN_FOLDER_ID]) } });

    const inSpace = await callTool(space.app, 'list_tasks', { listId: LIST_IN_SPACE_ID });
    const fromFolder = await callTool(space.app, 'list_tasks', { listId: LIST_IN_FOLDER_ID });
    const outside = await callTool(space.app, 'list_tasks', { listId: OTHER_LIST_ID });
    const insideFolder = await callTool(folder.app, 'list_tasks', { listId: LIST_IN_FOLDER_ID });
    const outsideFolder = await callTool(folder.app, 'list_tasks', { listId: LIST_IN_SPACE_ID });

    expect(inSpace.isError).toBeUndefined();
    expect(inSpace.structuredContent?.['statuses']).toEqual([]);
    expect(fromFolder.structuredContent?.['statuses']).toEqual(LIST_STATUSES.map(({ id, name, group }) => ({ id, name, group })));
    expect(insideFolder.isError).toBeUndefined();
    for (const refused of [outside, outsideFolder]) expect(errorOf(refused)).toMatchObject({ code: 'not_found', details: { resource: 'list' } });
  });

  it('with a root on the token, a list outside it is the core not_found (asked once, without reading its statuses), and a list inside it is read', async () => {
    const asked: string[] = [];
    const statuses: string[] = [];
    const listTasks: Core['listTasks'] = (_ctx, input) => {
      asked.push(input.listId);
      return input.listId === OTHER_LIST_ID ? Promise.reject(new DomainFailure(notFound('list'))) : Promise.resolve(page([summary(1)]));
    };
    const getListStatuses: Core['getListStatuses'] = (_ctx, listId) => (statuses.push(listId), Promise.resolve([]));
    const { app } = createTestMcp({ core: { ...withAuth(), ...NO_SCOPE_READS, listTasks, getListStatuses } });

    expect(errorOf(await callTool(app, 'list_tasks', { listId: OTHER_LIST_ID }))).toMatchObject({ code: 'not_found', details: { resource: 'list' } });
    expect(asked).toEqual([OTHER_LIST_ID]);
    expect(statuses).toEqual([]);
    expect((await callTool(app, 'list_tasks', { listId: LIST_IN_SPACE_ID })).isError).toBeUndefined();
    expect((await callTool(app, 'list_tasks', { listId: LIST_IN_FOLDER_ID })).isError).toBeUndefined();
    expect(asked).toEqual([OTHER_LIST_ID, LIST_IN_SPACE_ID, LIST_IN_FOLDER_ID]);
    expect(statuses).toEqual([LIST_IN_SPACE_ID, LIST_IN_FOLDER_ID]);
  });

  it('[mcp:limited-response] above the size limit it cuts the page and asks the core for the page of the size that fits, with its cursor', async () => {
    const items = Array.from({ length: 30 }, (_, index) => summary(index + 1, {}, 300));
    const calls: number[] = [];
    const { app } = createTestMcp({
      deps: { responseTokenLimit: 1500 },
      core: {
        listTasks: (_ctx, input) => {
          calls.push(input.limit ?? -1);
          const limit = input.limit ?? 50;
          return Promise.resolve(limit >= 30 ? page(items, null, 80) : page(items.slice(0, limit), `cursor-after-${String(limit)}`, 80));
        },
      },
    });

    const result = await callTool(app, 'list_tasks', { listId: TASK_LIST, limit: 30 });

    const shown = countOf(result);
    expect(calls).toEqual([30, shown]);
    expect(shown).toBeGreaterThan(0);
    expect(shown).toBeLessThan(30);
    expect(result.structuredContent?.['nextCursor']).toBe(`cursor-after-${String(shown)}`);
    expect(result.structuredContent?.['total']).toBe(80);
    expect(responseTokens(result.structuredContent)).toBeLessThanOrEqual(1500);
  });

  it('[mcp:limited-response] a page that fits whole comes from a single query, with the core cursor', async () => {
    const calls: number[] = [];
    const { app } = createTestMcp({
      core: {
        listTasks: (_ctx, input) => {
          calls.push(input.limit ?? -1);
          return Promise.resolve(page([summary(1), summary(2)], 'cursor-do-core'));
        },
      },
    });
    const result = await callTool(app, 'list_tasks', { listId: TASK_LIST });
    expect(calls).toEqual([50]);
    expect(result.structuredContent?.['nextCursor']).toBe('cursor-do-core');
  });
});

describe('writes', () => {
  const sessionless = { workspaceId: WORKSPACE_ID, actorId: AGENT_ACTOR_ID, tokenId: MCP_TOKEN_ID };
  const spaceId = '019a0000-0000-7000-8000-000000004001';
  const folderId = '019a0000-0000-7000-8000-000000004002';
  const listId = '019a0000-0000-7000-8000-000000004003';

  it.each([
    ['create_space', 'createSpace', { name: 'Marketing' }, { id: spaceId }],
    ['create_folder', 'createFolder', { spaceId: SPACE_ID, name: 'Releases' }, { id: folderId }],
    ['create_list', 'createList', { spaceId: SPACE_ID, folderId: FOLDER_ID, name: 'Scripts' }, { id: listId }],
  ] as const)('%s passes the request and the key to the core with the token context and the clock time, and returns the id', async (tool, method, input, response) => {
    const calls: unknown[] = [];
    const { app } = createTestMcp({
      core: {
        [method]: (ctx: unknown, body: unknown, key: unknown, now: unknown) => {
          calls.push([ctx, body, key, now]);
          return Promise.resolve({ response, replayed: false });
        },
      },
    });

    const result = await callTool(app, tool, { ...input, idempotencyKey: 'key-1' });

    expect(result.isError).toBeUndefined();
    const traceId = result.structuredContent?.['trace_id'];
    expect(result.structuredContent).toEqual({ ...response, replayed: false, trace_id: traceId });
    expect(calls).toEqual([[{ ...sessionless, traceId }, input, 'key-1', T0]]);
    expect(jsonOf(result)).toBe(JSON.stringify({ id: response.id, replayed: false, trace_id: traceId }));
  });

  it.each([
    ['create_task', 'createTask', { listId: TASK_LIST, title: 'Record the video' }, '"ref":"TASK-7","revision":1'],
  ] as const)('%s passes the request and the key to the core and returns id, ref and revision', async (tool, method, input, text) => {
    const calls: unknown[] = [];
    const { app } = createTestMcp({
      core: {
        [method]: (ctx: unknown, body: unknown, key: unknown) => {
          calls.push([ctx, body, key]);
          return Promise.resolve({ response: { id: TASK.id, ref: 'TASK-7', revision: 1 }, replayed: false });
        },
      },
    });

    const result = await callTool(app, tool, { ...input, idempotencyKey: 'key-2' });

    const traceId = result.structuredContent?.['trace_id'];
    expect(result.structuredContent).toEqual({ id: TASK.id, ref: 'TASK-7', revision: 1, replayed: false, trace_id: traceId });
    expect(calls).toEqual([[{ ...sessionless, traceId }, input, 'key-2']]);
    expect(jsonOf(result)).toContain(text);
  });

  it.each([
    [null, '"ref":"TASK-7","revision":2,"spawnedRef":null'],
    ['TASK-8', '"ref":"TASK-7","revision":2,"spawnedRef":"TASK-8"'],
  ] as const)('[mcp:update-task-occurrence] update_task returns spawnedRef %s in the structure and in the text', async (spawnedRef, text) => {
    const calls: unknown[] = [];
    const input = { taskId: TASK.id, expectedRevision: 1, changes: { statusId: TASK.statusId } };
    const { app } = createTestMcp({
      core: {
        updateTask: (ctx, body, key) => {
          calls.push([ctx, body, key]);
          return Promise.resolve({ response: { id: TASK.id, ref: 'TASK-7', revision: 2, spawnedRef }, replayed: false });
        },
      },
    });

    const result = await callTool(app, 'update_task', { ...input, idempotencyKey: 'key-2' });

    const traceId = result.structuredContent?.['trace_id'];
    expect(result.structuredContent).toEqual({ id: TASK.id, ref: 'TASK-7', revision: 2, spawnedRef, replayed: false, trace_id: traceId });
    expect(calls).toEqual([[{ ...sessionless, traceId }, input, 'key-2']]);
    expect(jsonOf(result)).toContain(text);
    if (spawnedRef === null) expect(jsonOf(result)).not.toContain('TASK-8');
  });

  it('[mcp:update-task-occurrence] the update_task description does not change with spawnedRef (its sha256 goes in the span)', async () => {
    const { app } = createTestMcp();
    const update = (await listTools(app)).find((tool) => tool.name === 'update_task');
    expect(createHash('sha256').update(String(update?.description), 'utf8').digest('hex')).toBe(UPDATE_TASK_DESCRIPTION_SHA256);
  });

  it('the repeated core response (replayed) says there was no new effect', async () => {
    const { app } = createTestMcp({
      core: { createTask: () => Promise.resolve({ response: { id: TASK.id, ref: 'TASK-7', revision: 1 }, replayed: true }) },
    });
    const result = await callTool(app, 'create_task', { listId: TASK_LIST, title: 'x', idempotencyKey: 'key-3' });
    expect(result.structuredContent?.['replayed']).toBe(true);
    expect(jsonOf(result)).toContain('"replayed":true');
    const create = (await listTools(app)).find((tool) => tool.name === 'create_task');
    expect(create?.description).toContain('returns the stored response, with no new effect');
  });

  it('workspace, actor and session passed as arguments are discarded: the context is the token one', async () => {
    const seen: unknown[] = [];
    const { app } = createTestMcp({
      core: {
        createTask: (ctx, input) => {
          seen.push([ctx, input]);
          return Promise.resolve({ response: { id: TASK.id, ref: 'TASK-7', revision: 1 }, replayed: false });
        },
      },
    });

    await callTool(app, 'create_task', {
      listId: TASK_LIST,
      title: 'x',
      idempotencyKey: 'key-4',
      workspaceId: '019a0000-0000-7000-8000-00000000dead',
      actorId: '019a0000-0000-7000-8000-00000000beef',
      sessionId: 'session-of-other',
      tokenId: '019a0000-0000-7000-8000-00000000cafe',
    });

    expect(seen).toEqual([[expect.objectContaining(sessionless), { listId: TASK_LIST, title: 'x' }]]);
  });

  it('update_task only accepts the fields on the list: a field outside it (moving lists) is validation', async () => {
    const { app } = createTestMcp();
    const result = await callTool(app, 'update_task', {
      taskId: TASK.id,
      expectedRevision: 1,
      changes: { listId: OTHER_LIST_ID, title: 'x' },
      idempotencyKey: 'key-5',
    });
    expect(errorOf(result).details?.issues).toEqual([{ path: ['arguments', 'changes'], code: 'unrecognized_keys' }]);
  });
});

describe('update_task and the token root', () => {
  const input = { taskId: TASK.id, expectedRevision: 1, changes: { priority: 'high' } };
  const writing = (calls: unknown[]): Partial<Core> => ({
    getTask: () => Promise.reject(new Error('should not read the task')),
    getHierarchy: () => Promise.reject(new Error('should not read the lists of the root')),
    updateTask: (...args) => {
      calls.push(args);
      return Promise.resolve({ response: { id: TASK.id, ref: 'TASK-1', revision: 2, spawnedRef: null }, replayed: false });
    },
  });

  it('a task outside the token root is the not_found of one that does not exist, as the core write gives it, without MCP reading the task', async () => {
    const calls: unknown[] = [];
    const { app } = createTestMcp({
      core: {
        ...writing(calls),
        ...withAuth(),
        updateTask: (...args) => {
          calls.push(args);
          return Promise.reject(new DomainFailure(notFound('task')));
        },
      },
    });

    const result = await callTool(app, 'update_task', { ...input, idempotencyKey: 'root-1' });

    expect(errorOf(result)).toMatchObject({ code: 'not_found', details: { resource: 'task' } });
    expect(calls).toHaveLength(1);
  });

  it('a whole-workspace token does not read the task beforehand: one in a "Local only" space gets the core forbidden refusal', async () => {
    const { app } = createTestMcp({
      core: {
        getTask: () => Promise.reject(new Error('should not read the task')),
        updateTask: () => Promise.reject(new DomainFailure(forbidden())),
      },
    });

    expect(errorOf(await callTool(app, 'update_task', { ...input, idempotencyKey: 'root-4' }))).toMatchObject({ code: 'forbidden' });
  });

  it('a task that does not exist, with a list root, is the not_found of the core write, the same error as one outside the root', async () => {
    const { app } = createTestMcp({
      core: { ...writing([]), ...withAuth(), updateTask: () => Promise.reject(new DomainFailure(notFound('task'))) },
    });

    const error = errorOf(await callTool(app, 'update_task', { ...input, idempotencyKey: 'root-2' }));
    expect(error).toMatchObject({ code: 'not_found', details: { resource: 'task' } });
    expect(error.traceId).toMatch(TRACE_ID);
  });

  it('inside the root, the write reaches the core', async () => {
    const calls: unknown[] = [];
    const { app } = createTestMcp({ core: { ...writing(calls), ...withAuth() } });

    const result = await callTool(app, 'update_task', { ...input, idempotencyKey: 'root-3' });

    expect(result.structuredContent).toMatchObject({ id: TASK.id, revision: 2, replayed: false });
    expect(calls).toHaveLength(1);
  });
});

describe('[mcp:add-comment-at-root] add_comment', () => {
  const COMMENT_ID = '019a0000-0000-7000-8000-000000005001';
  const BODY = 'Checked the **storyboard** with the team.';
  const sessionless = { workspaceId: WORKSPACE_ID, actorId: AGENT_ACTOR_ID, tokenId: MCP_TOKEN_ID };
  let tracing: ReturnType<typeof installTracing> | undefined;

  afterEach(async () => {
    await tracing?.dispose();
    tracing = undefined;
  });

  it('[mcp:add-comment-at-root] a task outside the token root is the not_found the core gives for it, with the task passed to the core as it came (no read before)', async () => {
    const calls: unknown[] = [];
    const { app } = createTestMcp({
      core: {
        ...withAuth(),
        addAgentComment: (...args) => {
          calls.push(args);
          return Promise.reject(new DomainFailure(notFound('task')));
        },
      },
    });

    const result = await callTool(app, 'add_comment', { taskId: TASK.ref, bodyMd: BODY, idempotencyKey: 'comment-1' });

    expect(errorOf(result)).toMatchObject({ code: 'not_found', details: { resource: 'task' } });
    expect(calls).toEqual([[expect.anything(), TASK.ref, { bodyMd: BODY }, 'comment-1', T0]]);
  });

  it('[mcp:add-comment-at-root] a whole-workspace token reaches any task without reading the hierarchy, the AI policy or the task', async () => {
    const { app } = createTestMcp({
      core: {
        resolveTaskRefs: resolvingRefs([TASK]),
        getTask: () => Promise.reject(new Error('should not read the task')),
        getHierarchy: () => Promise.reject(new Error('should not read the hierarchy')),
        getAiPolicies: () => Promise.reject(new Error('should not read the AI policy')),
        addAgentComment: () =>
          Promise.resolve({
            response: {
              id: z.uuid().brand<'CommentId'>().parse(COMMENT_ID),
              taskId: TASK.id,
              author: { id: AGENT_ACTOR_ID, kind: 'agent', name: 'Agent' },
              session: null,
              bodyMd: BODY,
              createdAt: '2026-11-15T12:00:00.000Z',
              editedAt: null,
            },
            replayed: false,
          }),
      },
    });

    const result = await callTool(app, 'add_comment', { taskId: TASK.id, bodyMd: BODY, idempotencyKey: 'comment-3' });

    expect(result.structuredContent).toMatchObject({ id: COMMENT_ID, taskId: TASK.id, replayed: false });
  });

  it('[mcp:add-comment-at-root] inside the root, resolves the task once for its ref, passes the task, the text, the key and the clock to the core and responds with id, task, replayed and trace_id', async () => {
    tracing = installTracing();
    const calls: unknown[] = [];
    const resolved: (readonly string[])[] = [];
    const { app } = createTestMcp({
      core: {
        ...withAuth(),
        resolveTaskRefs: resolvingRefs([TASK], resolved),
        addAgentComment: (ctx, taskId, input, key, now) => {
          calls.push([ctx, taskId, input, key, now]);
          return Promise.resolve({
            response: {
              id: z.uuid().brand<'CommentId'>().parse(COMMENT_ID),
              taskId: TASK.id,
              author: { id: AGENT_ACTOR_ID, kind: 'agent', name: 'Agent' },
              session: null,
              bodyMd: BODY,
              createdAt: '2026-11-15T12:00:00.000Z',
              editedAt: null,
            },
            replayed: true,
          });
        },
      },
    });

    const result = await callTool(app, 'add_comment', { taskId: TASK.id, bodyMd: BODY, idempotencyKey: 'comment-2' });

    const traceId = result.structuredContent?.['trace_id'];
    expect(traceId).toMatch(TRACE_ID);
    expect(result.structuredContent).toEqual({ id: COMMENT_ID, taskId: TASK.id, taskRef: 'TASK-1', replayed: true, trace_id: traceId });
    expect(calls).toEqual([[{ ...sessionless, traceId }, TASK.id, { bodyMd: BODY }, 'comment-2', T0]]);
    expect(resolved).toEqual([[TASK.id]]);
    expect(jsonOf(result)).toBe(JSON.stringify({ id: COMMENT_ID, taskId: TASK.id, taskRef: 'TASK-1', replayed: true, trace_id: traceId }));
    expect(jsonOf(result)).not.toContain('storyboard');
    const tool = (await listTools(app)).find((entry) => entry.name === 'add_comment');
    if (tool === undefined) throw new Error('add_comment missing');
    for (const fragment of ['permission of your connection', 'idempotency', 'Only the person edits or deletes', 'does not change the task revision']) {
      expect(tool.description).toContain(fragment);
    }
    const [span] = tracing.spansNamed('mcp_tool.call');
    expect(span?.attributes['mcp.tool.description_sha256']).toBe(createHash('sha256').update(tool.description, 'utf8').digest('hex'));
    expect(JSON.stringify(span?.attributes)).not.toContain('storyboard');
  });
});

describe('[mcp:facts-from-text-as-fields] add_comment taskRef', () => {
  const COMMENT_ID = '019a0000-0000-7000-8000-00000000c0de';
  it('[mcp:facts-from-text-as-fields] taskRef is the ref of the task the comment was written on, read after the write, also when the task came by ref', async () => {
    const order: string[] = [];
    const resolved: (readonly string[])[] = [];
    const resolve = resolvingRefs([TASK], resolved);
    const { app } = createTestMcp({
      core: {
        ...withAuth(),
        resolveTaskRefs: (...args) => {
          order.push('resolve');
          return resolve(...args);
        },
        addAgentComment: (_ctx, taskId) => {
          order.push(`write:${taskId}`);
          return Promise.resolve({
            response: {
              id: z.uuid().brand<'CommentId'>().parse(COMMENT_ID),
              taskId: TASK.id,
              author: { id: AGENT_ACTOR_ID, kind: 'agent', name: 'Agent' },
              session: null,
              bodyMd: 'Oi',
              createdAt: '2026-11-15T12:00:00.000Z',
              editedAt: null,
            },
            replayed: false,
          });
        },
      },
    });

    const result = await callTool(app, 'add_comment', { taskId: 'TASK-1', bodyMd: 'Oi', idempotencyKey: 'comment-ref' });

    expect(result.structuredContent).toMatchObject({ id: COMMENT_ID, taskId: TASK.id, taskRef: 'TASK-1', replayed: false });
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify(result.structuredContent) }]);
    expect(order).toEqual(['write:TASK-1', 'resolve']);
    expect(resolved).toEqual([[TASK.id]]);
  });
});
