import { forbidden, ItemReference, McpReferences, notFound, missingScope, TaskOutput, validation } from '@physalis/contracts';
import { DomainFailure, type Core } from '@physalis/core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AGENT_ACTOR_ID, DOC_ID, docOutput, LIST_IN_FOLDER_ID, MCP_TOKEN_ID, MCP_TOKEN_TEXT, resolvingRefs, TASK, WORKSPACE_ID, AUTH } from '../test-kit/fake-core.ts';
import { callTool, createTestMcp, errorOf, field, listTools, T0 } from '../test-kit/harness.ts';
import { responseTokens } from './budget.ts';

const TRACE_ID = /^[0-9a-f]{32}$/;
const sessionless = { workspaceId: WORKSPACE_ID, actorId: AGENT_ACTOR_ID, tokenId: MCP_TOKEN_ID };
const LINK_ID = '019a0000-0000-7000-8000-000000009201';
const OTHER_TASK_ID = TASK.id.replace(/1$/, '2');
const taskTwo = TaskOutput.parse({ ...TASK, id: OTHER_TASK_ID, ref: 'TASK-2', title: 'Another task' });

const withAuth = (): Partial<Core> => ({
  authenticateMcpToken: (token) => Promise.resolve(token === MCP_TOKEN_TEXT ? AUTH : null),
});
const refuse = (error: DomainFailure) => () => Promise.reject(error);
const reading: Partial<Core> = { resolveTaskRefs: resolvingRefs([TASK, taskTwo]) };

const doc = { kind: 'doc', id: DOC_ID, ref: 'DOC-7', title: 'Launch plan', location: { kind: 'list', id: LIST_IN_FOLDER_ID } } as const;
const taskItem = { kind: 'task', id: TASK.id, ref: 'TASK-1', title: TASK.title, listId: TASK.listId, statusId: TASK.statusId, statusGroup: 'active' } as const;
const linkResponse = { id: TASK.id, ref: 'TASK-1', link: { id: LINK_ID, doc } };
const unlinkResponse = { id: TASK.id, ref: 'TASK-1', linkId: LINK_ID };

const linkArgs = { ref: 'TASK-1', doc: 'DOC-7', idempotencyKey: 'ld-1' };
const unlinkArgs = { ref: 'TASK-1', linkId: LINK_ID, idempotencyKey: 'ud-1' };

function writing(method: 'agentLinkDoc' | 'agentUnlinkDoc', calls: unknown[], response: unknown, overrides: Partial<Core> = {}, replayed = false): Partial<Core> {
  return {
    ...reading,
    [method]: (...args: unknown[]) => {
      calls.push(args);
      return Promise.resolve({ response, replayed });
    },
    ...overrides,
  };
}

describe('[mcp:link-doc-tool] link_doc', () => {
  it('[mcp:link-doc-tool] it is a write at the end of tools/list, with an English description of the session, the quota, the revision, the doc rules and the key', async () => {
    const tools = await listTools(createTestMcp().app);
    expect(tools.slice(-3).map((tool) => tool.name)).toEqual(['link_doc', 'unlink_doc', 'list_references']);
    const tool = tools.find((candidate) => candidate.name === 'link_doc');
    expect(tool?.annotations.readOnlyHint).toBe(false);
    expect(tool?.inputSchema.required).toEqual(expect.arrayContaining(['ref', 'doc', 'idempotencyKey']));
    expect(tool?.inputSchema.required).not.toContain('expectedRevision');
    for (const fragment of ['permission of your connection', 'tasks:write permission', 'does not raise the task revision', 'already_linked', 'links_limit', 'Local only', 'not_found `doc`', 'idempotency']) {
      expect(tool?.description, fragment).toContain(fragment);
    }
  });

  it('[mcp:link-doc-tool] the task becomes an id by one core read and the doc goes as it came (ref or id), with the key and the clock; the answer carries the link, the doc and the trace', async () => {
    for (const docArg of ['DOC-7', DOC_ID]) {
      const calls: unknown[] = [];
      const resolved: (readonly string[])[] = [];
      const { app } = createTestMcp({ core: writing('agentLinkDoc', calls, linkResponse, { resolveTaskRefs: resolvingRefs([TASK], resolved) }) });

      const result = await callTool(app, 'link_doc', { ...linkArgs, doc: docArg });

      expect(resolved).toEqual([['TASK-1']]);
      const traceId = result.structuredContent?.['trace_id'];
      expect(traceId).toMatch(TRACE_ID);
      expect(result.structuredContent).toEqual({ ...linkResponse, replayed: false, trace_id: traceId });
      expect(calls).toEqual([[{ ...sessionless, traceId }, TASK.id, { doc: docArg }, 'ld-1', T0]]);
      expect(result.content).toEqual([{ type: 'text', text: JSON.stringify({ ...linkResponse, replayed: false, trace_id: traceId }) }]);
    }
  });

  it('[mcp:link-doc-tool] a task by id is accepted in the same field, and a repetition with the same key says replayed', async () => {
    const calls: unknown[] = [];
    const { app } = createTestMcp({ core: writing('agentLinkDoc', calls, linkResponse, {}, true) });
    const result = await callTool(app, 'link_doc', { ...linkArgs, ref: TASK.id });
    expect(result.structuredContent?.['replayed']).toBe(true);
    expect(calls).toHaveLength(1);
  });

  it('[mcp:link-doc-tool] a task or a doc outside the reach is the core not_found as it came, a "Local only" task is forbidden and without balance is a quota conflict; no session is the core refusal', async () => {
    const taskOutside = createTestMcp({ core: writing('agentLinkDoc', [], linkResponse, { ...withAuth(), resolveTaskRefs: refuse(new DomainFailure(notFound('task'))) }) });
    expect(errorOf(await callTool(taskOutside.app, 'link_doc', linkArgs))).toMatchObject({ code: 'not_found', details: { resource: 'task' } });

    const docOutside = createTestMcp({ core: writing('agentLinkDoc', [], linkResponse, { agentLinkDoc: refuse(new DomainFailure(notFound('doc'))) }) });
    const missing = errorOf(await callTool(docOutside.app, 'link_doc', linkArgs));
    expect(missing).toMatchObject({ code: 'not_found', details: { resource: 'doc' } });
    expect(missing.traceId).toMatch(TRACE_ID);
    expect(missing.message).toBe('Not found, or outside your reach: the places of your connection.');

    const localOnly = createTestMcp({ core: writing('agentLinkDoc', [], linkResponse, { agentLinkDoc: refuse(new DomainFailure(forbidden())) }) });
    expect(errorOf(await callTool(localOnly.app, 'link_doc', linkArgs)).code).toBe('forbidden');

    const scope = 'tasks:write' as const;
    const empty = createTestMcp({ core: writing('agentLinkDoc', [], linkResponse, { agentLinkDoc: refuse(new DomainFailure(missingScope(scope))) }) });
    expect(errorOf(await callTool(empty.app, 'link_doc', linkArgs))).toMatchObject({ code: 'forbidden', details: { scope } });
  });

  it('[mcp:link-doc-tool] a ref of the wrong kind or no key is validation, without calling the core', async () => {
    const calls: unknown[] = [];
    const { app } = createTestMcp({ core: writing('agentLinkDoc', calls, linkResponse) });
    const wrong = errorOf(await callTool(app, 'link_doc', { ref: 'DOC-1', doc: 'TASK-1', idempotencyKey: undefined }));
    expect(wrong.code).toBe('validation');
    expect((wrong.details?.issues ?? []).map((issue) => issue.path.join('.'))).toEqual(expect.arrayContaining(['arguments.ref', 'arguments.doc', 'arguments.idempotencyKey']));
    expect(calls).toEqual([]);
  });

  it('[mcp:link-doc-tool] already_linked and links_limit say tasks and docs, with the limits, and the code in the details', async () => {
    const cases = [
      ['already_linked', 'the task and the doc'],
      ['links_limit', '100 docs on a task and 1000 tasks on a doc'],
    ] as const;
    for (const [code, sentence] of cases) {
      const { app } = createTestMcp({ core: writing('agentLinkDoc', [], linkResponse, { agentLinkDoc: refuse(new DomainFailure(validation([{ path: ['docId'], code }]))) }) });
      const error = errorOf(await callTool(app, 'link_doc', linkArgs));
      expect(error.code, code).toBe('validation');
      expect(error.message, code).toContain(sentence);
      expect(error.details?.issues).toEqual([{ path: ['docId'], code }]);
    }
  });
});

describe('[mcp:unlink-doc-tool] unlink_doc', () => {
  it('[mcp:unlink-doc-tool] it is a write with an English description that names the not_found `link` cases and the key; the task becomes an id and the link id goes to the core', async () => {
    const tools = await listTools(createTestMcp().app);
    const tool = tools.find((candidate) => candidate.name === 'unlink_doc');
    expect(tool?.annotations.readOnlyHint).toBe(false);
    expect(tool?.inputSchema.required).toEqual(expect.arrayContaining(['ref', 'linkId', 'idempotencyKey']));
    for (const fragment of ['permission of your connection', 'tasks:write permission', 'not_found `link`', 'unlink_tasks', 'mention', 'idempotency']) {
      expect(tool?.description, fragment).toContain(fragment);
    }

    const calls: unknown[] = [];
    const { app } = createTestMcp({ core: writing('agentUnlinkDoc', calls, unlinkResponse) });
    const result = await callTool(app, 'unlink_doc', unlinkArgs);
    const traceId = result.structuredContent?.['trace_id'];
    expect(result.structuredContent).toEqual({ ...unlinkResponse, replayed: false, trace_id: traceId });
    expect(calls).toEqual([[{ ...sessionless, traceId }, TASK.id, { linkId: LINK_ID }, 'ud-1', T0]]);
  });

  it('[mcp:unlink-doc-tool] a link that is not a link to a doc of the task, or whose doc is out of reach, is the core not_found `link`; a repetition says replayed', async () => {
    const missing = createTestMcp({ core: writing('agentUnlinkDoc', [], unlinkResponse, { agentUnlinkDoc: refuse(new DomainFailure(notFound('link'))) }) });
    const error = errorOf(await callTool(missing.app, 'unlink_doc', unlinkArgs));
    expect(error).toMatchObject({ code: 'not_found', details: { resource: 'link' } });
    expect(error.traceId).toMatch(TRACE_ID);

    const replayed = createTestMcp({ core: writing('agentUnlinkDoc', [], unlinkResponse, {}, true) });
    expect((await callTool(replayed.app, 'unlink_doc', unlinkArgs)).structuredContent?.['replayed']).toBe(true);
  });

  it('[mcp:unlink-doc-tool] the task outside the places, a missing permission and a "Local only" task are the core refusals as they came; a doc ref in the task field is validation', async () => {
    const outside = createTestMcp({ core: writing('agentUnlinkDoc', [], unlinkResponse, { resolveTaskRefs: refuse(new DomainFailure(notFound('task'))) }) });
    expect(errorOf(await callTool(outside.app, 'unlink_doc', unlinkArgs))).toMatchObject({ code: 'not_found', details: { resource: 'task' } });
    const localOnly = createTestMcp({ core: writing('agentUnlinkDoc', [], unlinkResponse, { agentUnlinkDoc: refuse(new DomainFailure(forbidden())) }) });
    expect(errorOf(await callTool(localOnly.app, 'unlink_doc', unlinkArgs)).code).toBe('forbidden');
    const scope = 'tasks:write' as const;
    const empty = createTestMcp({ core: writing('agentUnlinkDoc', [], unlinkResponse, { agentUnlinkDoc: refuse(new DomainFailure(missingScope(scope))) }) });
    expect(errorOf(await callTool(empty.app, 'unlink_doc', unlinkArgs)).details).toEqual({ scope });

    const calls: unknown[] = [];
    const { app } = createTestMcp({ core: writing('agentUnlinkDoc', calls, unlinkResponse) });
    expect(errorOf(await callTool(app, 'unlink_doc', { ...unlinkArgs, ref: 'DOC-1' })).code).toBe('validation');
    expect(calls).toEqual([]);
  });
});

function referencesCore(total: number, size = 400): Pick<Core, 'listItemReferences'> {
  const all = Array.from({ length: total }, (_, index) =>
    ItemReference.parse({
      item: { ...doc, id: `019a0000-0000-7000-8000-${String(7000 + index).padStart(12, '0')}`, ref: `DOC-${String(index + 1)}`, title: `Doc ${'t'.repeat(size)}`.slice(0, size) },
      origins: index % 2 === 0 ? ['linked', 'mentions'] : ['mentioned_by'],
      linkId: index % 2 === 0 ? LINK_ID : null,
    }),
  );
  return {
    listItemReferences: (_ctx, locator, input) => {
      const start = input.cursor === undefined ? 0 : Number(input.cursor.replace('core-', ''));
      const rows = all.slice(start, start + (input.limit ?? 50));
      const end = start + rows.length;
      return Promise.resolve({ itemId: locator.startsWith('DOC') ? DOC_ID : TASK.id, items: rows, total: all.length, nextCursor: end < all.length ? `core-${String(end)}` : null });
    },
  };
}

describe('[mcp:list-references-tool] list_references', () => {
  it('[mcp:list-references-tool] it is a read with no key, in English, that explains the origins, nextCursor and the token scope', async () => {
    const tools = await listTools(createTestMcp().app);
    const tool = tools.find((candidate) => candidate.name === 'list_references');
    expect(tool?.annotations.readOnlyHint).toBe(true);
    expect(tool?.inputSchema.required).toEqual(['ref']);
    for (const fragment of ['linked', 'mentions', 'mentioned_by', 'nextCursor', 'Read: always allowed', 'Local only', 'never makes a page short', 'does not count in total']) {
      expect(tool?.description, fragment).toContain(fragment);
    }
  });

  it('[mcp:list-references-tool] passes the ref as it came, the kind, the cursor and the limit to the core, and answers with the center, the page, the total and the trace', async () => {
    const calls: unknown[] = [];
    const { app } = createTestMcp({
      core: { listItemReferences: (_ctx, locator, input) => (calls.push([locator, input]), Promise.resolve({ itemId: DOC_ID, items: [ItemReference.parse({ item: taskItem, origins: ['mentioned_by'], linkId: null })], total: 3, nextCursor: 'core-1' })) },
    });

    const result = await callTool(app, 'list_references', { ref: 'DOC-7', kind: 'task', cursor: 'core-0', limit: 1 });

    expect(calls).toEqual([['DOC-7', { kind: 'task', cursor: 'core-0', limit: 1 }]]);
    expect(result.structuredContent).toMatchObject({ itemId: DOC_ID, total: 3, nextCursor: 'core-1', items: [{ item: { ref: 'TASK-1' }, origins: ['mentioned_by'], linkId: null }] });
    expect(result.structuredContent?.['trace_id']).toMatch(TRACE_ID);

    await callTool(app, 'list_references', { ref: DOC_ID });
    expect(calls.at(-1)).toEqual([DOC_ID, { limit: 50 }]);
  });

  it('[mcp:list-references-tool] pages that fit the response limit follow nextCursor to the end, and the junction of the pages is the whole, with no repeat or skip', async () => {
    const { app } = createTestMcp({ deps: { responseTokenLimit: 1500 }, core: referencesCore(30) });
    const refs: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const result = await callTool(app, 'list_references', { ref: 'DOC-7', limit: 30, ...(cursor === undefined ? {} : { cursor }) });
      const items = field(result, 'items', z.array(ItemReference));
      expect(items.length).toBeGreaterThan(0);
      expect(responseTokens(result.structuredContent)).toBeLessThanOrEqual(1500);
      expect(field(result, 'total', z.number())).toBe(30);
      refs.push(...items.map((reference) => reference.item.ref));
      cursor = field(result, 'nextCursor', z.string().nullable()) ?? undefined;
      pages += 1;
    } while (cursor !== undefined && pages < 40);
    expect(pages).toBeGreaterThan(1);
    expect(refs).toEqual(Array.from({ length: 30 }, (_, index) => `DOC-${String(index + 1)}`));
  });

  it('[mcp:list-references-tool] a center outside the reach, archived, deleted or missing is the core not_found with the resource it gave, and without a token it is 401', async () => {
    const missing = createTestMcp({ core: { listItemReferences: refuse(new DomainFailure(notFound('doc'))) } });
    expect(errorOf(await callTool(missing.app, 'list_references', { ref: 'DOC-9' }))).toMatchObject({ code: 'not_found', details: { resource: 'doc' } });
    const byId = createTestMcp({ core: { listItemReferences: refuse(new DomainFailure(notFound('task'))) } });
    expect(errorOf(await callTool(byId.app, 'list_references', { ref: DOC_ID }))).toMatchObject({ code: 'not_found', details: { resource: 'task' } });

    const invalid = errorOf(await callTool(createTestMcp().app, 'list_references', { ref: 'FILE-1' }));
    expect(invalid.code).toBe('validation');
    const limit = errorOf(await callTool(createTestMcp().app, 'list_references', { ref: 'DOC-1', limit: 101 }));
    expect(limit.code).toBe('validation');

    const { app } = createTestMcp();
    const response = await app.request('http://127.0.0.1:3001/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_references', arguments: { ref: 'DOC-1' } } }),
    });
    expect(response.status).toBe(401);
  });
});

describe('[mcp:get-item-references] get_item with the docs of a task and the references of a doc', () => {
  const reference = (index: number) =>
    ItemReference.parse({ item: { ...doc, id: `019a0000-0000-7000-8000-${String(7100 + index).padStart(12, '0')}`, ref: `DOC-${String(index + 1)}` }, origins: ['linked'], linkId: LINK_ID });
  const taskCore = (total: number, shown: number): Partial<Core> => ({
    getTask: () => Promise.resolve(TASK),
    listSubtasks: () => Promise.resolve({ items: [] }),
    listTaskTags: () => Promise.resolve({ items: [] }),
    listTaskDocs: (_ctx, _task, input) => Promise.resolve({ itemId: TASK.id, items: Array.from({ length: shown }, (_, index) => reference(index)).slice(0, input.limit), total, nextCursor: null }),
  });

  it('[mcp:get-item-references] the task carries docs with the first 20 references, origins and link id, and a total that counts all of them', async () => {
    const { app } = createTestMcp({ core: taskCore(35, 20) });

    const result = await callTool(app, 'get_item', { ref: 'TASK-1' });

    const docs = McpReferences.parse(result.structuredContent?.['docs']);
    expect(docs.total).toBe(35);
    expect(docs.items).toHaveLength(20);
    expect(docs.items[0]).toEqual(reference(0));
    expect(JSON.stringify(result.structuredContent)).toContain(`"linkId":"${LINK_ID}"`);
  });

  it('[mcp:get-item-references] asks the core for at most the ceiling (20) with the id of the task, and a task without a reference says empty', async () => {
    const asked: unknown[] = [];
    const { app } = createTestMcp({
      core: { ...taskCore(0, 0), listTaskDocs: (_ctx, task, input) => (asked.push([task, input]), Promise.resolve({ itemId: TASK.id, items: [], total: 0, nextCursor: null })) },
    });
    const result = await callTool(app, 'get_item', { ref: 'TASK-1' });
    expect(asked).toEqual([[TASK.id, { limit: 20 }]]);
    expect(result.structuredContent?.['docs']).toEqual({ total: 0, items: [] });
  });

  it('[mcp:get-item-references] the doc carries references (tasks and docs) with the total, asked by the id of the doc', async () => {
    const asked: unknown[] = [];
    const mixed = [ItemReference.parse({ item: taskItem, origins: ['linked', 'mentioned_by'], linkId: LINK_ID }), reference(3)];
    const { app } = createTestMcp({
      core: {
        getDoc: () => Promise.resolve(docOutput()),
        listDocReferences: (_ctx, docId, input) => (asked.push([docId, input]), Promise.resolve({ itemId: DOC_ID, items: mixed, total: 22, nextCursor: 'core-2' })),
      },
    });

    const result = await callTool(app, 'get_item', { ref: 'DOC-7' });

    expect(asked).toEqual([[DOC_ID, { limit: 20 }]]);
    const item = z.object({ references: McpReferences }).parse(result.structuredContent?.['doc']);
    expect(item.references).toEqual({ total: 22, items: mixed });
    expect(JSON.stringify(result.structuredContent)).not.toContain('nextCursor');
  });

  it('[mcp:get-item-references] get_item by an id that is a doc reads the references too, and its description sends the rest to list_references', async () => {
    const { app } = createTestMcp({
      core: {
        getTask: refuse(new DomainFailure(notFound('task'))),
        getDoc: () => Promise.resolve(docOutput()),
        listDocReferences: () => Promise.resolve({ itemId: DOC_ID, items: [reference(0)], total: 1, nextCursor: null }),
      },
    });
    const result = await callTool(app, 'get_item', { ref: DOC_ID });
    expect(z.object({ references: McpReferences }).parse(result.structuredContent?.['doc']).references.total).toBe(1);

    const tool = (await listTools(app)).find((candidate) => candidate.name === 'get_item');
    expect(tool?.description).toContain('list_references');
    expect(tool?.description).toContain('docs (the docs the task references');
  });
});
