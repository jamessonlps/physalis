import { forbidden, ListDocsInStateOutput, MCP_TOOL_NAMES, notFound, missingScope, validation } from '@physalis/contracts';
import { DomainFailure, type Core } from '@physalis/core';
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { AGENT_ACTOR_ID, DOC_ID, FOLDER_ID, MCP_TOKEN_ID, WORKSPACE_ID } from '../test-kit/fake-core.ts';
import { callTool, createTestMcp, errorOf, listTools, T0 } from '../test-kit/harness.ts';
import { installTracing } from '../test-kit/tracing.ts';

const TRACE_ID = /^[0-9a-f]{32}$/;
const sessionless = { workspaceId: WORKSPACE_ID, actorId: AGENT_ACTOR_ID, tokenId: MCP_TOKEN_ID };
const AT = '2026-11-27T12:00:00.000Z';

const TOOLS = {
  archive_doc: { method: 'agentArchiveDoc', state: 'archived' },
  delete_doc: { method: 'agentDeleteDoc', state: 'trash' },
  restore_doc: { method: 'agentRestoreDoc', state: 'active' },
  restore_doc_from_trash: { method: 'agentRestoreDocFromTrash', state: 'archived' },
} as const;
type ToolName = keyof typeof TOOLS;
const NAMES = ['archive_doc', 'delete_doc', 'restore_doc', 'restore_doc_from_trash'] as const;
const ARGS = { ref: 'DOC-7', idempotencyKey: 'd-1' };

function coreFor(name: ToolName, calls: unknown[], replayed = false): Partial<Core> {
  const write = (...args: unknown[]) => {
    calls.push(args);
    return Promise.resolve({ response: { id: DOC_ID, ref: 'DOC-7', revision: 3, state: TOOLS[name].state }, replayed });
  };
  return { [TOOLS[name].method]: write };
}

function refusing(name: ToolName, error: DomainFailure): Partial<Core> {
  return { [TOOLS[name].method]: () => Promise.reject(error) };
}

const inState = (state: 'archived' | 'trash') =>
  ListDocsInStateOutput.parse({
    items: [
      {
        id: DOC_ID,
        ref: 'DOC-7',
        title: 'Plan',
        location: { kind: 'folder', id: FOLDER_ID },
        excerpt: 'Start',
        wordCount: 1,
        revision: 3,
        updatedAt: AT,
        updatedByActorId: null,
        agentEditors: [],
        archivedAt: state === 'archived' ? AT : null,
        deletedAt: state === 'trash' ? AT : null,
        daysLeft: state === 'trash' ? 29 : null,
      },
    ],
    nextCursor: null,
  });

describe('[mcp:doc-lifecycle-tools] the doc lifecycle by the agent', () => {
  let tracing: ReturnType<typeof installTracing> | undefined;

  afterEach(async () => {
    await tracing?.dispose();
    tracing = undefined;
  });

  it('[mcp:doc-lifecycle-tools] the four tools close tools/list, as writes, with an English description of the permission, the places, "Local only", "Archived", "Trash" and idempotency, and none deletes for good', async () => {
    tracing = installTracing();
    const { app } = createTestMcp({ core: coreFor('archive_doc', []) });
    const tools = await listTools(app);
    expect(tools.map((tool) => tool.name)).toEqual([...MCP_TOOL_NAMES]);
    expect(tools.slice(tools.findIndex((tool) => tool.name === 'archive_doc'), tools.findIndex((tool) => tool.name === 'archive_doc') + 4).map((tool) => tool.name)).toEqual(NAMES);
    expect(tools.some((tool) => /purge|permanent/.test(tool.name))).toBe(false);
    for (const tool of tools.slice(tools.findIndex((tool) => tool.name === 'archive_doc'), tools.findIndex((tool) => tool.name === 'archive_doc') + 4)) {
      expect(tool.annotations.readOnlyHint).toBe(false);
      expect(tool.inputSchema.required).toEqual(expect.arrayContaining(['ref', 'idempotencyKey']));
      for (const fragment of ['permission of your connection', 'inside one of the places of your connection', 'Local only', 'forbidden', 'Archived', 'Trash', 'only the person does that', 'idempotency key']) {
        expect(tool.description).toContain(fragment);
      }
      expect(tool.description).toContain('docs:archive permission');
    }
    await callTool(app, 'archive_doc', ARGS);
    const archive = tools.find((tool) => tool.name === 'archive_doc');
    const span = tracing.spans().find((candidate) => candidate.name === 'mcp_tool.call');
    expect(span?.attributes['mcp.tool.description_sha256']).toBe(createHash('sha256').update(archive?.description ?? '', 'utf8').digest('hex'));
  });

  it.each(NAMES)('[mcp:doc-lifecycle-tools] %s: passes the ref, the key and the clock to the core and responds with the new state, replayed false and the trace_id', async (name) => {
    const calls: unknown[] = [];
    const { app } = createTestMcp({ core: coreFor(name, calls) });
    const result = await callTool(app, name, ARGS);
    const traceId = result.structuredContent?.['trace_id'];
    expect(traceId).toMatch(TRACE_ID);
    expect(result.structuredContent).toEqual({ id: DOC_ID, ref: 'DOC-7', revision: 3, state: TOOLS[name].state, replayed: false, trace_id: traceId });
    expect(calls).toEqual([[{ ...sessionless, traceId }, 'DOC-7', 'd-1', T0]]);
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify({ id: DOC_ID, ref: 'DOC-7', revision: 3, state: TOOLS[name].state, replayed: false, trace_id: traceId }) }]);
  });

  it.each(NAMES)('[mcp:doc-lifecycle-tools] %s: a repetition says replay; without the key or with a ref that is not DOC-n it is validation and the core is not called', async (name) => {
    const replay = createTestMcp({ core: coreFor(name, [], true) });
    const result = await callTool(replay.app, name, ARGS);
    expect(result.structuredContent?.['replayed']).toBe(true);
    expect((await listTools(replay.app)).find((tool) => tool.name === name)?.description).toContain('returns the stored response, with no new effect');
    const calls: unknown[] = [];
    const { app } = createTestMcp({ core: coreFor(name, calls) });
    expect(errorOf(await callTool(app, name, { ref: 'DOC-7' })).code).toBe('validation');
    expect(errorOf(await callTool(app, name, { ...ARGS, ref: 'TASK-7' })).code).toBe('validation');
    expect(calls).toEqual([]);
  });

  it.each(NAMES)('[mcp:doc-lifecycle-tools] %s: the core refusals come back as they came, with the trace_id (outside the places, a missing permission, the person rules)', async (name) => {
    const scope = 'docs:archive' as const;
    const refusals: [DomainFailure, Record<string, unknown>][] = [
      [new DomainFailure(notFound('doc')), { code: 'not_found', details: { resource: 'doc' } }],
      [new DomainFailure(forbidden()), { code: 'forbidden' }],
      [new DomainFailure(missingScope(scope)), { code: 'forbidden', details: { scope } }],
      [new DomainFailure(validation([{ path: ['doc'], code: 'location_archived' }])), { code: 'validation' }],
    ];
    for (const [refusal, expected] of refusals) {
      const { app } = createTestMcp({ core: refusing(name, refusal) });
      const error = errorOf(await callTool(app, name, ARGS));
      expect(error).toMatchObject(expected);
      expect(error.traceId).toMatch(TRACE_ID);
    }
  });

  it('[mcp:doc-lifecycle-tools] list_docs with state archived or trash asks listDocsInState and shows when it was archived, or the trash and the days left; active keeps listDocs', async () => {
    for (const state of ['archived', 'trash'] as const) {
      const calls: unknown[][] = [];
      const { app } = createTestMcp({
        core: {
          listDocs: () => Promise.reject(new Error('listDocs is only for the active docs')),
          listDocsInState: (...args) => {
            calls.push(args);
            return Promise.resolve(inState(state));
          },
        },
      });
      const result = await callTool(app, 'list_docs', { state, location: { kind: 'folder', id: FOLDER_ID } });
      expect(calls).toEqual([[expect.objectContaining(sessionless), { folderId: FOLDER_ID, cursor: undefined, limit: 50 }, state, 'recent']]);
      const base = { id: DOC_ID, ref: 'DOC-7', title: 'Plan', location: { kind: 'folder', id: FOLDER_ID }, updatedAt: AT, resource: 'app://doc/DOC-7' };
      expect(result.structuredContent?.['items']).toEqual([state === 'archived' ? { ...base, archivedAt: AT } : { ...base, deletedAt: AT, daysLeft: 29 }]);
      expect(result.structuredContent?.['nextCursor']).toBeNull();
    }
    const description = (await listTools(createTestMcp().app)).find((tool) => tool.name === 'list_docs')?.description ?? '';
    expect(description).toContain('archived (in "Archived", with archivedAt: restore_doc brings one back)');
    expect(description).toContain('trash (in the "Trash", with deletedAt and daysLeft before the permanent deletion: restore_doc_from_trash brings one back)');
    const empty = { items: [], nextCursor: null };
    const none = createTestMcp({ core: { listDocsInState: () => Promise.resolve(empty) } });
    expect((await callTool(none.app, 'list_docs', { state: 'archived' })).structuredContent).toMatchObject({ items: [], nextCursor: null });
    expect((await callTool(none.app, 'list_docs', { state: 'trash' })).structuredContent).toMatchObject({ items: [], nextCursor: null });
    expect(errorOf(await callTool(none.app, 'list_docs', { state: 'deleted' })).code).toBe('validation');
  });

  it('[mcp:doc-lifecycle-tools] an archived or trashed doc without the dates leaves them out of the response (it does not know them), and an active one carries the resource to read', async () => {
    const page = inState('archived');
    const undated = { ...page, items: page.items.map((doc) => ({ ...doc, archivedAt: null, deletedAt: null, daysLeft: null })) };
    const { app } = createTestMcp({ core: { listDocsInState: () => Promise.resolve(undated), listDocs: () => Promise.resolve(undated) } });
    const base = { id: DOC_ID, ref: 'DOC-7', title: 'Plan', location: { kind: 'folder', id: FOLDER_ID }, updatedAt: AT, resource: 'app://doc/DOC-7' };
    expect((await callTool(app, 'list_docs', { state: 'archived' })).structuredContent?.['items']).toEqual([base]);
    expect((await callTool(app, 'list_docs', { state: 'trash' })).structuredContent?.['items']).toEqual([base]);
    expect((await callTool(app, 'list_docs')).structuredContent?.['items']).toEqual([base]);
  });
});
