import {
  FolderId,
  ListActorsToolOutput,
  ListCommentsOutput,
  ListDocsOutput,
  ListFieldsOutput,
  ListHierarchyToolOutput,
  ListId,
  ListTagsOutput,
  ListTaskActivityOutput,
  notFound,
  SpaceId,
  TaskOutput,
  type ListDocsInput,
} from '@physalis/contracts';
import { DomainFailure, type Core } from '@physalis/core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  AGENT_ACTOR_ID,
  docOutput,
  FOLDER_ID,
  LIST_IN_FOLDER_ID,
  LIST_IN_SPACE_ID,
  LIST_STATUSES,
  MCP_TOKEN_ID,
  MCP_TOKEN_TEXT,
  NO_SCOPE_READS,
  OTHER_LIST_ID,
  SPACE_ID,
  TASK,
  WORKSPACE_ID,
  AUTH,
} from '../test-kit/fake-core.ts';
import { callTool, createTestMcp, errorOf, field, listTools, type ToolResult } from '../test-kit/harness.ts';
import { responseTokens } from './budget.ts';

const TRACE_ID = /^[0-9a-f]{32}$/;
const AT = '2026-11-23T12:00:00.000Z';
const uuid = (n: number, prefix = '019a0000-0000-7000-8000-00000000') => `${prefix}${String(n).padStart(4, '0')}`;

const withAuth = (extra: Partial<Core> = {}): Partial<Core> => ({
  authenticateMcpToken: (token) => Promise.resolve(token === MCP_TOKEN_TEXT ? AUTH : null),
  ...extra,
});

const jsonOf = (result: ToolResult): string => JSON.stringify(result.structuredContent);

function expectTrace(result: ToolResult): string {
  const traceId = z.string().regex(TRACE_ID).parse(result.structuredContent?.['trace_id']);
  expect(jsonOf(result).endsWith(`"trace_id":"${traceId}"}`)).toBe(true);
  return traceId;
}

async function descriptionOf(app: ReturnType<typeof createTestMcp>['app'], name: string): Promise<string> {
  return (await listTools(app)).find((tool) => tool.name === name)?.description ?? '';
}

const hierarchyNodes = (count: number, padding = 0) =>
  Array.from({ length: count }, (_, index) => ({ kind: 'list' as const, id: uuid(index + 1, '019a0000-0000-7000-8000-0000000a'), name: `List ${String(index + 1)}${'x'.repeat(padding)}`, spaceId: SPACE_ID, folderId: null }));

describe('[mcp:navigation-tools] list_hierarchy', () => {
  it('[mcp:navigation-tools] returns the nodes in the order the core gave, in structuredContent and in its JSON text, asking the core with only the token context (the core reads the token root and hides "Local only")', async () => {
    const calls: unknown[][] = [];
    const nodes = [
      { kind: 'space' as const, id: SPACE_ID, name: 'Marketing' },
      { kind: 'folder' as const, id: FOLDER_ID, name: 'Releases', spaceId: SPACE_ID, parentFolderId: null },
      { kind: 'list' as const, id: LIST_IN_FOLDER_ID, name: 'Scripts', spaceId: SPACE_ID, folderId: FOLDER_ID },
      { kind: 'list' as const, id: LIST_IN_SPACE_ID, name: 'Ideas', spaceId: SPACE_ID, folderId: null },
    ];
    const { app } = createTestMcp({
      core: withAuth({
        ...NO_SCOPE_READS,
        listHierarchyInScope: (...args) => {
          calls.push(args);
          return Promise.resolve({ places: [{ kind: 'space', id: SpaceId.parse(SPACE_ID), path: ['Marketing'] }], nodes: ListHierarchyToolOutput.shape.items.parse(nodes) });
        },
      }),
    });

    const result = await callTool(app, 'list_hierarchy');

    expect(calls).toEqual([[{ workspaceId: WORKSPACE_ID, actorId: AGENT_ACTOR_ID, tokenId: MCP_TOKEN_ID, traceId: result.structuredContent?.['trace_id'] }]]);
    expect(result.structuredContent).toMatchObject({ places: [{ kind: 'space', id: SPACE_ID, path: ['Marketing'] }], items: nodes, nextCursor: null });
    const text = jsonOf(result);
    for (const node of nodes) expect(text).toContain(JSON.stringify(node));
    expect(text.indexOf('"name":"Marketing"')).toBeLessThan(text.indexOf('Scripts'));
    expect(text.indexOf('Scripts')).toBeLessThan(text.indexOf('Ideas'));
    expectTrace(result);
  });

  it('[mcp:navigation-tools] a place on a folder carries the path of names (Space › Folder), several places come in order and a workspace place says so; an empty tree has no items', async () => {
    const places = [
      { kind: 'folder' as const, id: FolderId.parse(FOLDER_ID), path: ['Marketing', 'Releases'] },
      { kind: 'list' as const, id: ListId.parse(OTHER_LIST_ID), path: ['Personal', 'Home'] },
    ];
    const folderPlace = createTestMcp({ core: withAuth({ listHierarchyInScope: () => Promise.resolve({ places, nodes: [] }) }) });
    const ofFolder = await callTool(folderPlace.app, 'list_hierarchy');
    expect(ofFolder.structuredContent).toMatchObject({ places, items: [] });

    const wide = createTestMcp({ core: { listHierarchyInScope: () => Promise.resolve({ places: [{ kind: 'workspace' as const, path: [] }], nodes: [] }) } });
    expect((await callTool(wide.app, 'list_hierarchy')).structuredContent).toMatchObject({ places: [{ kind: 'workspace', path: [] }], items: [] });
  });

  it('[mcp:navigation-tools] a place with an empty path (its space is "Local only") says only the shape of the place, never the whole workspace', async () => {
    const { app } = createTestMcp({
      core: withAuth({ listHierarchyInScope: () => Promise.resolve({ places: [{ kind: 'list' as const, id: ListId.parse(LIST_IN_FOLDER_ID), path: [] }], nodes: [] }) }),
    });

    const result = await callTool(app, 'list_hierarchy');

    expect(result.structuredContent).toMatchObject({ places: [{ kind: 'list', id: LIST_IN_FOLDER_ID, path: [] }], items: [] });
    expect(field(result, 'places', z.array(z.object({ kind: z.string() })))[0]?.kind).not.toBe('workspace');
  });

  it('[mcp:navigation-tools] cuts at the size limit and follows nextCursor: every node comes once, in order, and each page fits the limit', async () => {
    const nodes = ListHierarchyToolOutput.shape.items.parse(hierarchyNodes(40, 120));
    const limit = 1500;
    const { app } = createTestMcp({ deps: { responseTokenLimit: limit }, core: { listHierarchyInScope: () => Promise.resolve({ places: [{ kind: 'workspace' as const, path: [] }], nodes }) } });

    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const result = await callTool(app, 'list_hierarchy', cursor === undefined ? {} : { cursor });
      expect(result.isError).not.toBe(true);
      expect(responseTokens(result.structuredContent)).toBeLessThanOrEqual(limit);
      seen.push(...field(result, 'items', z.array(z.object({ id: z.string() }))).map((node) => node.id));
      const next = field(result, 'nextCursor', z.string().nullable());
      expect(jsonOf(result).includes('"nextCursor":null')).toBe(next === null);
      cursor = next ?? undefined;
      pages += 1;
    } while (cursor !== undefined);

    expect(pages).toBeGreaterThan(1);
    expect(seen).toEqual(nodes.map((node) => node.id));
  });

  it('[mcp:navigation-tools] a list that changed between two pages is cursor_stale, and the cursor of another tool or text that is not a cursor is refused', async () => {
    const before = ListHierarchyToolOutput.shape.items.parse(hierarchyNodes(30, 120));
    let current = before;
    const { app } = createTestMcp({
      deps: { responseTokenLimit: 1200 },
      core: {
        listHierarchyInScope: () => Promise.resolve({ places: [{ kind: 'workspace' as const, path: [] }], nodes: current }),
        listMcpActors: () => Promise.resolve([]),
      },
    });
    const first = await callTool(app, 'list_hierarchy');
    const cursor = field(first, 'nextCursor', z.string());

    expect((await callTool(app, 'list_hierarchy', { cursor })).isError).not.toBe(true);
    current = before.slice(1);
    expect(errorOf(await callTool(app, 'list_hierarchy', { cursor }))).toMatchObject({ code: 'validation', details: { issues: [{ path: ['cursor'], code: 'cursor_stale' }] } });
    expect(errorOf(await callTool(app, 'list_actors', { cursor }))).toMatchObject({ code: 'validation', details: { issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }] } });
    expect(errorOf(await callTool(app, 'list_hierarchy', { cursor: 'not-a-cursor' }))).toMatchObject({ details: { issues: [{ path: ['cursor'], code: 'invalid_cursor' }] } });
  });
});

describe('[mcp:navigation-tools] list_actors and list_tags', () => {
  it('[mcp:navigation-tools] list_actors returns id, name and kind (person, agent, system) in the order of the core, says the id goes in assigneeActorId and does not use the token root', async () => {
    const actors = ListActorsToolOutput.shape.items.parse([
      { id: uuid(1), name: 'John', kind: 'person' },
      { id: uuid(2), name: 'Claude Code', kind: 'agent' },
      { id: uuid(3), name: 'Brain', kind: 'system' },
    ]);
    const { app } = createTestMcp({ core: withAuth({ listMcpActors: () => Promise.resolve(actors) }) });

    const result = await callTool(app, 'list_actors');

    expect(result.structuredContent).toMatchObject({ items: actors, nextCursor: null });
    expect(await descriptionOf(app, 'list_actors')).toContain('goes in assigneeActorId');
    expect(jsonOf(result)).toContain(JSON.stringify(actors));
    expectTrace(result);
  });

  it('[mcp:navigation-tools] list_tags returns id, name and color by name (not by creation) and drops the usage count', async () => {
    const usage = ListTagsOutput.parse({
      items: [
        { id: uuid(1), name: 'urgent', color: 'red', taskCount: 4 },
        { id: uuid(2), name: 'Backend', color: 'blue', taskCount: 0 },
        { id: uuid(3), name: 'api', color: 'green', taskCount: 9 },
      ],
    });
    const { app } = createTestMcp({ core: { listTags: () => Promise.resolve(usage) } });

    const result = await callTool(app, 'list_tags');

    expect(result.structuredContent?.['items']).toEqual([
      { id: uuid(3), name: 'api', color: 'green' },
      { id: uuid(2), name: 'Backend', color: 'blue' },
      { id: uuid(1), name: 'urgent', color: 'red' },
    ]);
    expect(await descriptionOf(app, 'list_tags')).toContain('set_task_tags takes the tag name (add and remove), and list_tasks filters by the tag id');
    expect(jsonOf(result)).toContain(JSON.stringify({ id: uuid(3), name: 'api', color: 'green' }));
    expect(jsonOf(result)).not.toContain('taskCount');
    expectTrace(result);
  });

  it('[mcp:navigation-tools] tags with the same name in another case are told apart by the id, and an empty list has no items', async () => {
    const usage = ListTagsOutput.parse({
      items: [
        { id: uuid(9), name: 'Api', color: 'red', taskCount: 0 },
        { id: uuid(4), name: 'api', color: 'blue', taskCount: 0 },
      ],
    });
    const { app } = createTestMcp({ core: { listTags: () => Promise.resolve(usage) } });
    expect(field(await callTool(app, 'list_tags'), 'items', z.array(z.object({ id: z.string() }))).map((tag) => tag.id)).toEqual([uuid(4), uuid(9)]);

    const empty = createTestMcp({ core: { listTags: () => Promise.resolve({ items: [] }), listMcpActors: () => Promise.resolve([]) } });
    expect((await callTool(empty.app, 'list_tags')).structuredContent).toMatchObject({ items: [], nextCursor: null });
    expect((await callTool(empty.app, 'list_actors')).structuredContent).toMatchObject({ items: [], nextCursor: null });
  });

  it('[mcp:navigation-tools] both cut at the size limit and continue with the cursor, without repeating or skipping one', async () => {
    const tags = ListTagsOutput.parse({
      items: Array.from({ length: 60 }, (_, index) => ({ id: uuid(index + 1), name: `tag-${String(index + 1).padStart(3, '0')}${'x'.repeat(80)}`, color: 'gray', taskCount: 0 })),
    });
    const { app } = createTestMcp({ deps: { responseTokenLimit: 1000 }, core: { listTags: () => Promise.resolve(tags) } });

    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const result = await callTool(app, 'list_tags', cursor === undefined ? {} : { cursor });
      expect(responseTokens(result.structuredContent)).toBeLessThanOrEqual(1000);
      seen.push(...field(result, 'items', z.array(z.object({ id: z.string() }))).map((tag) => tag.id));
      cursor = field(result, 'nextCursor', z.string().nullable()) ?? undefined;
    } while (cursor !== undefined);

    expect(seen).toEqual(tags.items.map((tag) => tag.id));
  });
});

const dropdownInput = { id: uuid(500), name: 'Effort', type: 'dropdown' as const, options: [{ id: uuid(501), label: 'Highest', color: 'red' }], listIds: [LIST_IN_FOLDER_ID], taskCount: 3 };
const textFieldInput = { id: uuid(502), name: 'Observation', type: 'text' as const, options: [], listIds: [LIST_IN_SPACE_ID], taskCount: 0 };

const fields = ListFieldsOutput.parse({ items: [dropdownInput, textFieldInput] });
const [dropdown] = fields.items;

const listPath = {
  list: { id: LIST_IN_FOLDER_ID, name: 'Scripts' },
  space: { id: SPACE_ID, name: 'Marketing' },
  folders: [{ id: FOLDER_ID, name: 'Releases' }],
};

const brandedPath = (path: { list: { id: string; name: string }; space: { id: string; name: string }; folders: readonly { id: string; name: string }[] }) => ({
  list: { id: ListId.parse(path.list.id), name: path.list.name },
  space: { id: SpaceId.parse(path.space.id), name: path.space.name },
  folders: path.folders.map((folder) => ({ id: FolderId.parse(folder.id), name: folder.name })),
});

const listCore = (extra: Partial<Core> = {}): Partial<Core> => ({
  getListPath: () => Promise.resolve(brandedPath(listPath)),
  listFields: () => Promise.resolve(fields),
  ...extra,
});

describe('[mcp:navigation-tools] get_list', () => {
  it('[mcp:navigation-tools] returns the list, its path, the statuses in the list_tasks format and only the fields active in that list, with the options', async () => {
    const { app } = createTestMcp({ core: listCore() });

    const result = await callTool(app, 'get_list', { listId: LIST_IN_FOLDER_ID });

    expect(result.structuredContent).toMatchObject({
      list: { id: LIST_IN_FOLDER_ID, name: 'Scripts' },
      path: { space: { id: SPACE_ID, name: 'Marketing' }, folders: [{ id: FOLDER_ID, name: 'Releases' }] },
      statuses: LIST_STATUSES.map(({ id, name, group }) => ({ id, name, group })),
      fields: [{ id: dropdown?.id, name: 'Effort', type: 'dropdown', options: [{ id: uuid(501), label: 'Highest' }] }],
    });
    const text = jsonOf(result);
    expect(text).toContain(`"list":{"id":"${LIST_IN_FOLDER_ID}","name":"Scripts"}`);
    expect(text).toContain(`"folders":[{"id":"${FOLDER_ID}","name":"Releases"}]`);
    expect(text).toContain(`{"id":"${LIST_STATUSES[0].id}","name":"To do","group":"not_started"}`);
    expect(text).toContain(`"options":[{"id":"${uuid(501)}","label":"Highest"}]`);
    expect(text).not.toContain('Observation');
    expectTrace(result);
  });

  it('[mcp:navigation-tools] a list at the top of the space has no folder, and one with no active field has no fields', async () => {
    const { app } = createTestMcp({
      core: listCore({
        getListPath: () => Promise.resolve(brandedPath({ ...listPath, list: { id: LIST_IN_SPACE_ID, name: 'Ideas' }, folders: [] })),
        listFields: () => Promise.resolve({ items: fields.items.slice(0, 1) }),
      }),
    });

    const result = await callTool(app, 'get_list', { listId: LIST_IN_SPACE_ID });

    expect(result.structuredContent).toMatchObject({ path: { folders: [] }, fields: [] });
    expect(jsonOf(result)).toContain('"folders":[]');
    expect(jsonOf(result)).toContain('"fields":[]');
  });

  it('[mcp:navigation-tools] a list outside the token root, or in a "Local only" space, is the core not_found: the path is asked once, and neither the statuses nor the fields nor the lists of the root are read', async () => {
    const asked: string[] = [];
    const refusing = listCore({
      ...NO_SCOPE_READS,
      getListPath: (_ctx, listId) => (asked.push(listId), Promise.reject(new DomainFailure(notFound('list')))),
      getListStatuses: () => Promise.reject(new Error('the statuses are not read')),
      listFields: () => Promise.reject(new Error('the fields are not read')),
    });
    const rooted = createTestMcp({ core: withAuth(refusing) });
    expect(errorOf(await callTool(rooted.app, 'get_list', { listId: LIST_IN_FOLDER_ID }))).toMatchObject({ code: 'not_found', details: { resource: 'list' } });

    const localOnly = createTestMcp({ core: refusing });
    expect(errorOf(await callTool(localOnly.app, 'get_list', { listId: LIST_IN_FOLDER_ID }))).toMatchObject({ code: 'not_found', details: { resource: 'list' } });
    expect(asked).toEqual([LIST_IN_FOLDER_ID, LIST_IN_FOLDER_ID]);
  });

  it('[mcp:navigation-tools] a list the core does not have (archived or deleted) is not_found, like the one outside the root', async () => {
    const { app } = createTestMcp({ core: listCore({ getListPath: () => Promise.reject(new DomainFailure(notFound('list'))) }) });
    expect(errorOf(await callTool(app, 'get_list', { listId: OTHER_LIST_ID }))).toMatchObject({ code: 'not_found', details: { resource: 'list' } });
  });
});

const docs = (count: number, padding = 0) =>
  ListDocsOutput.parse({
    items: Array.from({ length: count }, (_, index) => ({
      id: uuid(index + 1, '019a0000-0000-7000-8000-0000000b'),
      ref: `DOC-${String(index + 1)}`,
      title: `Doc ${String(index + 1)}${'x'.repeat(padding)}`,
      location: { kind: 'folder', id: FOLDER_ID },
      excerpt: 'Start of the text',
      wordCount: 3,
      revision: 2,
      updatedAt: AT,
      updatedByActorId: AGENT_ACTOR_ID,
      agentEditors: [],
    })),
    nextCursor: null,
  });

describe('[mcp:navigation-tools] list_docs', () => {
  it('[mcp:navigation-tools] returns id, ref, title, location, updatedAt and the resource, without the excerpt, asking the core with only the token context and the input (the core reads the token root and hides "Local only")', async () => {
    const calls: unknown[][] = [];
    const { app } = createTestMcp({
      core: withAuth({
        ...NO_SCOPE_READS,
        listDocs: (...args) => {
          calls.push(args);
          return Promise.resolve(docs(2));
        },
      }),
    });

    const result = await callTool(app, 'list_docs');

    expect(calls).toEqual([[{ workspaceId: WORKSPACE_ID, actorId: AGENT_ACTOR_ID, tokenId: MCP_TOKEN_ID, traceId: result.structuredContent?.['trace_id'] }, { cursor: undefined, limit: 50 }]]);
    expect(result.structuredContent?.['items']).toEqual([
      { id: uuid(1, '019a0000-0000-7000-8000-0000000b'), ref: 'DOC-1', title: 'Doc 1', location: { kind: 'folder', id: FOLDER_ID }, updatedAt: AT, resource: 'app://doc/DOC-1' },
      { id: uuid(2, '019a0000-0000-7000-8000-0000000b'), ref: 'DOC-2', title: 'Doc 2', location: { kind: 'folder', id: FOLDER_ID }, updatedAt: AT, resource: 'app://doc/DOC-2' },
    ]);
    const text = jsonOf(result);
    expect(text).toContain(`"ref":"DOC-1","title":"Doc 1","location":{"kind":"folder","id":"${FOLDER_ID}"},"updatedAt":"${AT}","resource":"app://doc/DOC-1"`);
    expect(text).not.toContain('Start of the text');
    expectTrace(result);
  });

  it.each([
    ['space', { spaceId: SPACE_ID }],
    ['folder', { folderId: FOLDER_ID }],
    ['list', { listId: LIST_IN_FOLDER_ID }],
  ] as const)('[mcp:navigation-tools] a %s location goes to the core as that filter, with the cursor and the limit', async (kind, filter) => {
    const calls: ListDocsInput[] = [];
    const ids = { space: SPACE_ID, folder: FOLDER_ID, list: LIST_IN_FOLDER_ID };
    const { app } = createTestMcp({ core: { listDocs: (_ctx, input) => (calls.push(input), Promise.resolve(docs(1))) } });

    await callTool(app, 'list_docs', { location: { kind, id: ids[kind] }, cursor: 'abc', limit: 7 });

    expect(calls).toEqual([{ ...filter, cursor: 'abc', limit: 7 }]);
  });

  it('[mcp:navigation-tools] a location outside the token root is the not_found the core gives, and an empty page says there are no docs', async () => {
    const refusing = createTestMcp({ core: { listDocs: () => Promise.reject(new DomainFailure(notFound('list'))) } });
    expect(errorOf(await callTool(refusing.app, 'list_docs', { location: { kind: 'list', id: OTHER_LIST_ID } }))).toMatchObject({ code: 'not_found', details: { resource: 'list' } });

    const empty = createTestMcp({ core: { listDocs: () => Promise.resolve(docs(0)) } });
    expect((await callTool(empty.app, 'list_docs')).structuredContent).toMatchObject({ items: [], nextCursor: null });
  });

  it('[mcp:navigation-tools] cuts at the size limit asking the core again for a page of the size that fits, and carries the core nextCursor', async () => {
    const all = docs(30, 200);
    const requested: number[] = [];
    const { app } = createTestMcp({
      deps: { responseTokenLimit: 1500 },
      core: {
        listDocs: (_ctx, input) => {
          const limit = input.limit ?? 50;
          requested.push(limit);
          return Promise.resolve({ items: all.items.slice(0, limit), nextCursor: limit < all.items.length ? `core-cursor-${String(limit)}` : null });
        },
      },
    });

    const result = await callTool(app, 'list_docs', { limit: 30 });

    const count = field(result, 'items', z.array(z.unknown())).length;
    expect(count).toBeLessThan(30);
    expect(count).toBeGreaterThan(0);
    expect(requested).toEqual([30, count]);
    expect(field(result, 'nextCursor', z.string())).toBe(`core-cursor-${String(count)}`);
    expect(responseTokens(result.structuredContent)).toBeLessThanOrEqual(1500);
  });
});

const comments = (bodies: readonly string[]) =>
  ListCommentsOutput.parse({
    items: bodies.map((bodyMd, index) => ({
      id: uuid(index + 1, '019a0000-0000-7000-8000-0000000c'),
      taskId: TASK.id,
      author: { id: AGENT_ACTOR_ID, kind: 'agent', name: 'Claude Code' },
      session: null,
      bodyMd,
      createdAt: AT,
      editedAt: index === 1 ? '2026-11-23T13:00:00.000Z' : null,
    })),
    nextCursor: null,
  });

describe('[mcp:navigation-tools] list_comments', () => {
  it('[mcp:navigation-tools] returns every comment with the whole text (beyond the 500 characters of get_item), author and edit, from the oldest to the newest, and asks the core by the task id', async () => {
    const long = `${'Long line. '.repeat(120)}\nSecond line.`;
    const calls: { taskId: string; input: unknown }[] = [];
    const { app } = createTestMcp({
      core: {
        getTask: () => Promise.resolve(TASK),
        listComments: (_ctx, taskId, input) => (calls.push({ taskId, input }), Promise.resolve(comments([long, 'Short']))),
      },
    });

    const result = await callTool(app, 'list_comments', { ref: 'TASK-1' });

    expect(calls).toEqual([{ taskId: TASK.id, input: { cursor: undefined, limit: 50 } }]);
    const items = field(result, 'items', z.array(z.object({ bodyMd: z.string(), truncated: z.boolean(), editedAt: z.string().nullable(), author: z.object({ name: z.string(), kind: z.string() }) })));
    expect(items.map((item) => item.bodyMd)).toEqual([long, 'Short']);
    expect(items.map((item) => item.truncated)).toEqual([false, false]);
    expect(items.map((item) => item.editedAt)).toEqual([null, '2026-11-23T13:00:00.000Z']);
    expect(items[0]?.author).toEqual({ name: 'Claude Code', kind: 'agent' });
    expect(await descriptionOf(app, 'list_comments')).toContain('from the oldest to the newest');
    expect(jsonOf(result)).toContain(JSON.stringify(long));
    expect(jsonOf(result)).toContain('"editedAt":"2026-11-23T13:00:00.000Z"');
    expectTrace(result);
  });

  it('[mcp:navigation-tools] a task outside the token root, archived or in a "Local only" space is not_found, and the core is not asked for its comments', async () => {
    let asked = 0;
    const counting: Partial<Core> = { ...NO_SCOPE_READS, getTask: () => Promise.resolve(TASK), listComments: () => (asked += 1, Promise.resolve(comments([]))) };
    const refused: Partial<Core> = { ...counting, getTask: () => Promise.reject(new DomainFailure(notFound('task'))) };

    const outside = createTestMcp({ core: withAuth(refused) });
    expect(errorOf(await callTool(outside.app, 'list_comments', { ref: 'TASK-1' }))).toMatchObject({ code: 'not_found', details: { resource: 'task' } });

    const archived = createTestMcp({ core: { ...counting, getTask: () => Promise.resolve({ ...TASK, archivedAt: AT }) } });
    expect(errorOf(await callTool(archived.app, 'list_comments', { ref: 'TASK-1' }))).toMatchObject({ code: 'not_found', details: { resource: 'task' } });

    const localOnly = createTestMcp({ core: refused });
    expect(errorOf(await callTool(localOnly.app, 'list_comments', { ref: 'TASK-1' }))).toMatchObject({ code: 'not_found', details: { resource: 'task' } });

    const missing = createTestMcp({ core: { getTask: () => Promise.reject(new DomainFailure(notFound('task'))) } });
    expect(errorOf(await callTool(missing.app, 'list_comments', { ref: 'TASK-9' }))).toMatchObject({ code: 'not_found', details: { resource: 'task' } });
    expect(asked).toBe(0);
  });

  it('[mcp:navigation-tools] what does not fit goes to the next page: the core is asked again for the page that fits, and nextCursor is the core one', async () => {
    const bodies = Array.from({ length: 10 }, (_, index) => `Comment ${String(index + 1)} ${'word '.repeat(150)}`);
    const requested: number[] = [];
    const { app } = createTestMcp({
      deps: { responseTokenLimit: 1500 },
      core: {
        getTask: () => Promise.resolve(TASK),
        listComments: (_ctx, _taskId, input) => {
          const limit = input.limit ?? 50;
          requested.push(limit);
          return Promise.resolve({ items: comments(bodies).items.slice(0, limit), nextCursor: limit < bodies.length ? `after-${String(limit)}` : null });
        },
      },
    });

    const result = await callTool(app, 'list_comments', { ref: 'TASK-1', limit: 10 });

    const count = field(result, 'items', z.array(z.unknown())).length;
    expect(count).toBeGreaterThan(0);
    expect(count).toBeLessThan(10);
    expect(requested).toEqual([10, count]);
    expect(field(result, 'items', z.array(z.object({ truncated: z.boolean() }))).every((item) => !item.truncated)).toBe(true);
    expect(field(result, 'nextCursor', z.string())).toBe(`after-${String(count)}`);
    expect(responseTokens(result.structuredContent)).toBeLessThanOrEqual(1500);
  });

  it('[mcp:navigation-tools] one comment that alone goes over the limit comes cut with truncated true, fits the limit, and the cursor continues after it', async () => {
    const huge = 'x'.repeat(20_000);
    const requested: number[] = [];
    const { app } = createTestMcp({
      deps: { responseTokenLimit: 800 },
      core: {
        getTask: () => Promise.resolve(TASK),
        listComments: (_ctx, _taskId, input) => {
          requested.push(input.limit ?? 50);
          return Promise.resolve({ items: comments([huge, 'After']).items.slice(0, input.limit ?? 50), nextCursor: (input.limit ?? 50) < 2 ? 'after-first' : null });
        },
      },
    });

    const result = await callTool(app, 'list_comments', { ref: 'TASK-1', limit: 2 });

    const [first, ...rest] = field(result, 'items', z.array(z.object({ bodyMd: z.string(), truncated: z.boolean() })));
    expect(rest).toEqual([]);
    expect(first?.truncated).toBe(true);
    expect(first?.bodyMd.length).toBeGreaterThan(0);
    expect(first?.bodyMd.length).toBeLessThan(huge.length);
    expect(huge.startsWith(first?.bodyMd ?? '?')).toBe(true);
    expect(responseTokens(result.structuredContent)).toBeLessThanOrEqual(800);
    expect(field(result, 'nextCursor', z.string())).toBe('after-first');
    expect(requested).toEqual([2, 1]);
    expect(jsonOf(result)).toContain('"truncated":true');
    expect(await descriptionOf(app, 'list_comments')).toContain('A single comment bigger than the size limit comes cut, with truncated true');
  });

  it('[mcp:navigation-tools] a task with no comments has no items', async () => {
    const { app } = createTestMcp({ core: { getTask: () => Promise.resolve(TASK), listComments: () => Promise.resolve(comments([])) } });
    expect((await callTool(app, 'list_comments', { ref: 'TASK-1' })).structuredContent).toMatchObject({ items: [], nextCursor: null });
  });
});

const activity = (count: number, padding = 0) =>
  ListTaskActivityOutput.parse({
    items: Array.from({ length: count }, (_, index) => ({
      id: uuid(index + 1, '019a0000-0000-7000-8000-0000000d'),
      operation: index === 0 ? 'update_task' : 'add_tag',
      revision: count - index,
      createdAt: `2026-11-23T12:${String(59 - index).padStart(2, '0')}:00.000Z`,
      actor: { id: AGENT_ACTOR_ID, kind: 'agent', name: 'Claude Code' },
      session: index === 0 ? { id: uuid(77), name: 'Organize' } : null,
      changes: index === 0 ? [{ field: 'priority', from: null, to: `high${'x'.repeat(padding)}` }] : [],
      detail: index === 0 ? null : { kind: 'tag', tagId: uuid(88), name: 'backend' },
    })),
    nextCursor: null,
  });

describe('[mcp:navigation-tools] get_task_activity', () => {
  it('[mcp:navigation-tools] returns structured entries (when, actor, operation, changes, detail, session) in the order of the core, with no ready-made sentence', async () => {
    const calls: { taskId: string; input: unknown }[] = [];
    const { app } = createTestMcp({
      core: {
        getTask: () => Promise.resolve(TASK),
        listTaskActivity: (_ctx, taskId, input) => (calls.push({ taskId, input }), Promise.resolve(activity(2))),
      },
    });

    const result = await callTool(app, 'get_task_activity', { ref: 'TASK-1' });

    expect(calls).toEqual([{ taskId: TASK.id, input: { cursor: undefined, limit: 50 } }]);
    expect(result.structuredContent?.['items']).toEqual([
      {
        at: '2026-11-23T12:59:00.000Z',
        actor: { id: AGENT_ACTOR_ID, kind: 'agent', name: 'Claude Code' },
        operation: 'update_task',
        changes: [{ field: 'priority', from: null, to: 'high', fromLength: null, toLength: 4 }],
        detail: null,
        truncated: false,
        sessionId: uuid(77),
      },
      {
        at: '2026-11-23T12:58:00.000Z',
        actor: { id: AGENT_ACTOR_ID, kind: 'agent', name: 'Claude Code' },
        operation: 'add_tag',
        changes: [],
        detail: { kind: 'tag', tagId: uuid(88), name: 'backend' },
        truncated: false,
        sessionId: null,
      },
    ]);
    const text = jsonOf(result);
    expect(text).toContain(`"operation":"update_task","changes":[{"field":"priority","from":null,"to":"high","fromLength":null,"toLength":4}]`);
    expect(text).toContain(`"sessionId":"${uuid(77)}"`);
    expect(text).toContain(`"detail":{"kind":"tag","tagId":"${uuid(88)}","name":"backend"}`);
    expectTrace(result);
  });

  it('[mcp:navigation-tools] every kind of detail is written out: checklist, field, recurrence, occurrence, link and attachment', async () => {
    const detailed = ListTaskActivityOutput.parse({
      items: [
        { kind: 'checklist', checklistId: uuid(1), title: 'Before launching', text: 'Review it', previousTitle: null, previousText: null, done: null },
        { kind: 'field', fieldId: uuid(2), name: 'Effort', type: 'dropdown', from: 'Lowest', to: 'Highest' },
        { kind: 'checklist', checklistId: uuid(5), title: 'No item', text: null, previousTitle: null, previousText: null, done: null },
        { kind: 'recurrence', recurrence: null },
        { kind: 'recurrence', recurrence: { rule: { kind: 'daily' }, from: 'due' } },
        { kind: 'occurrence', ref: 'TASK-9', dueDate: '2026-12-01' },
        { kind: 'link', linkId: uuid(3), relation: 'blocks', otherKind: 'task', ref: 'TASK-4' },
        { kind: 'attachment', attachmentId: uuid(4), name: 'script.pdf' },
      ].map((detail, index) => ({
        id: uuid(index + 1, '019a0000-0000-7000-8000-0000000d'),
        operation: 'set_field_value',
        revision: null,
        createdAt: AT,
        actor: { id: AGENT_ACTOR_ID, kind: 'user', name: 'John' },
        session: null,
        changes: [],
        detail,
      })),
      nextCursor: null,
    });
    const { app } = createTestMcp({ core: { getTask: () => Promise.resolve(TASK), listTaskActivity: () => Promise.resolve(detailed) } });

    const result = await callTool(app, 'get_task_activity', { ref: 'TASK-1' });

    expect(field(result, 'items', z.array(z.object({ detail: z.unknown() }))).map((item) => item.detail)).toMatchObject([
      { kind: 'checklist', checklistId: uuid(1), title: 'Before launching', text: 'Review it' },
      { kind: 'field', fieldId: uuid(2), name: 'Effort', type: 'dropdown', from: 'Lowest', to: 'Highest' },
      { kind: 'checklist', checklistId: uuid(5), title: 'No item', text: null },
      { kind: 'recurrence', recurrence: null },
      { kind: 'recurrence', recurrence: { rule: { kind: 'daily' }, from: 'due' } },
      { kind: 'occurrence', ref: 'TASK-9', dueDate: '2026-12-01' },
      { kind: 'link', relation: 'blocks', ref: 'TASK-4' },
      { kind: 'attachment', name: 'script.pdf' },
    ]);
  });

  it('[mcp:navigation-tools] a task outside the token root, archived or in a "Local only" space is not_found, and an empty history has no items', async () => {
    let asked = 0;
    const counting: Partial<Core> = { ...NO_SCOPE_READS, getTask: () => Promise.resolve(TASK), listTaskActivity: () => (asked += 1, Promise.resolve(activity(0))) };
    const refused: Partial<Core> = { ...counting, getTask: () => Promise.reject(new DomainFailure(notFound('task'))) };

    const outside = createTestMcp({ core: withAuth(refused) });
    expect(errorOf(await callTool(outside.app, 'get_task_activity', { ref: 'TASK-1' }))).toMatchObject({ code: 'not_found', details: { resource: 'task' } });
    const localOnly = createTestMcp({ core: refused });
    expect(errorOf(await callTool(localOnly.app, 'get_task_activity', { ref: 'TASK-1' }))).toMatchObject({ code: 'not_found', details: { resource: 'task' } });
    const archived = createTestMcp({ core: { ...counting, getTask: () => Promise.resolve({ ...TASK, archivedAt: AT }) } });
    expect(errorOf(await callTool(archived.app, 'get_task_activity', { ref: 'TASK-1' }))).toMatchObject({ code: 'not_found', details: { resource: 'task' } });
    expect(asked).toBe(0);

    const empty = createTestMcp({ core: counting });
    expect((await callTool(empty.app, 'get_task_activity', { ref: 'TASK-1' })).structuredContent).toMatchObject({ items: [], nextCursor: null });
  });

  it('[mcp:navigation-tools] cuts at the size limit asking the core again for the page that fits, and carries the core nextCursor', async () => {
    const all = activity(40, 300);
    const requested: number[] = [];
    const { app } = createTestMcp({
      deps: { responseTokenLimit: 1500 },
      core: {
        getTask: () => Promise.resolve(TASK),
        listTaskActivity: (_ctx, _taskId, input) => {
          const limit = input.limit ?? 50;
          requested.push(limit);
          return Promise.resolve({ items: all.items.slice(0, limit), nextCursor: limit < all.items.length ? `history-${String(limit)}` : null });
        },
      },
    });

    const result = await callTool(app, 'get_task_activity', { ref: 'TASK-1', limit: 40 });

    const count = field(result, 'items', z.array(z.unknown())).length;
    expect(count).toBeGreaterThan(0);
    expect(count).toBeLessThan(40);
    expect(requested).toEqual([40, count]);
    expect(field(result, 'nextCursor', z.string())).toBe(`history-${String(count)}`);
    expect(responseTokens(result.structuredContent)).toBeLessThanOrEqual(1500);
  });
});

const oneEntry = (changes: unknown[], detail: unknown = null) =>
  ListTaskActivityOutput.parse({
    items: [
      {
        id: uuid(1, '019a0000-0000-7000-8000-0000000d'),
        operation: 'update_task',
        revision: 2,
        createdAt: AT,
        actor: { id: AGENT_ACTOR_ID, kind: 'agent', name: 'Claude Code' },
        session: null,
        changes,
        detail,
      },
    ],
    nextCursor: null,
  });

describe('[mcp:navigation-tools] get_task_activity: a value that is long never goes over the size limit', () => {
  const swap = oneEntry([{ field: 'descriptionMd', from: 'a'.repeat(40_000), to: 'b'.repeat(40_000) }]);
  const withHistory = (history: ReturnType<typeof oneEntry>, limit: number) =>
    createTestMcp({ deps: { responseTokenLimit: limit }, core: { getTask: () => Promise.resolve(TASK), listTaskActivity: () => Promise.resolve(history) } });

  it('[mcp:navigation-tools] a description swapped for another comes cut at 500 code points, with truncated true and the original length of each text', async () => {
    const result = await callTool(withHistory(swap, 8000).app, 'get_task_activity', { ref: 'TASK-1' });

    const [entry] = field(result, 'items', z.array(z.object({ truncated: z.boolean(), changes: z.array(z.object({ field: z.string(), from: z.string(), to: z.string(), fromLength: z.number(), toLength: z.number() })) })));
    expect(entry?.truncated).toBe(true);
    expect(entry?.changes[0]).toEqual({ field: 'descriptionMd', from: 'a'.repeat(500), to: 'b'.repeat(500), fromLength: 40_000, toLength: 40_000 });
    expect(responseTokens(result.structuredContent)).toBeLessThanOrEqual(8000);
    expect(jsonOf(result)).not.toContain('a'.repeat(501));
  });

  it('[mcp:navigation-tools] a short value is not cut, and a number has no length', async () => {
    const result = await callTool(withHistory(oneEntry([{ field: 'title', from: 'Before', to: 'After' }, { field: 'estimateMinutes', from: 30, to: null }]), 8000).app, 'get_task_activity', { ref: 'TASK-1' });

    expect(result.structuredContent?.['items']).toMatchObject([
      {
        truncated: false,
        changes: [
          { field: 'title', from: 'Before', to: 'After', fromLength: 6, toLength: 5 },
          { field: 'estimateMinutes', from: 30, to: null, fromLength: null, toLength: null },
        ],
      },
    ]);
  });

  it('[mcp:navigation-tools] with a limit tighter than the cut itself the values shrink more, and the response still fits', async () => {
    const result = await callTool(withHistory(swap, 300).app, 'get_task_activity', { ref: 'TASK-1' });

    expect(responseTokens(result.structuredContent)).toBeLessThanOrEqual(300);
    const [entry] = field(result, 'items', z.array(z.object({ truncated: z.boolean(), changes: z.array(z.object({ from: z.string(), fromLength: z.number() })) })));
    expect(entry?.truncated).toBe(true);
    expect(entry?.changes[0]?.from.length).toBeLessThan(500);
    expect(entry?.changes[0]?.fromLength).toBe(40_000);
  });

  it('[mcp:navigation-tools] the text of a field or checklist detail is cut too', async () => {
    const huge = 'z'.repeat(30_000);
    const field_ = { kind: 'field', fieldId: uuid(2), name: 'Notes', type: 'text', from: huge, to: huge };
    const checklist = { kind: 'checklist', checklistId: uuid(3), title: huge, text: huge, previousTitle: huge, previousText: huge, done: null };

    for (const detail of [field_, checklist]) {
      const result = await callTool(withHistory(oneEntry([], detail), 4000).app, 'get_task_activity', { ref: 'TASK-1' });
      expect(responseTokens(result.structuredContent)).toBeLessThanOrEqual(4000);
      expect(result.structuredContent?.['items']).toMatchObject([{ truncated: true }]);
      expect(jsonOf(result)).not.toContain('z'.repeat(501));
    }
  });

  it('[mcp:navigation-tools] when the entry is cut the next page still continues after it', async () => {
    const history = { ...swap, nextCursor: 'after-first' };
    const requested: number[] = [];
    const { app } = createTestMcp({
      deps: { responseTokenLimit: 300 },
      core: { getTask: () => Promise.resolve(TASK), listTaskActivity: (_ctx, _id, input) => (requested.push(input.limit ?? 50), Promise.resolve(history)) },
    });

    const result = await callTool(app, 'get_task_activity', { ref: 'TASK-1', limit: 5 });

    expect(field(result, 'nextCursor', z.string())).toBe('after-first');
    expect(requested).toEqual([5, 1]);
  });
});

describe('[mcp:navigation-tools] get_task_activity: a link to a task out of reach does not show its ref', () => {
  const OTHER_TASK = (n: number, listId: string) => TaskOutput.parse({ ...TASK, id: uuid(n, '019a0000-0000-7000-8000-0000000e'), ref: `TASK-${String(n)}`, listId });
  const tasks = new Map([
    ['TASK-1', TASK],
    ['TASK-2', OTHER_TASK(2, LIST_IN_FOLDER_ID)],
    ['TASK-3', OTHER_TASK(3, LIST_IN_SPACE_ID)],
  ]);
  const getTask: Core['getTask'] = (_ctx, idOrRef) => {
    const found = tasks.get(idOrRef);
    return found === undefined ? Promise.reject(new DomainFailure(notFound('task'))) : Promise.resolve(found);
  };
  const links = oneEntry([], null).items[0];
  const link = (ref: string, relation = 'blocked_by') => ({ kind: 'link', linkId: uuid(9), relation, otherKind: 'task', ref });
  const history = ListTaskActivityOutput.parse({
    items: [link('TASK-2'), link('TASK-3', 'related'), link('TASK-99', 'blocks')].map((detail, index) => ({
      ...links,
      id: uuid(index + 1, '019a0000-0000-7000-8000-0000000d'),
      operation: 'add_link',
      detail,
    })),
    nextCursor: null,
  });

  it('[mcp:navigation-tools] the link to a task in a "Local only" list, outside the root or that does not exist comes with ref null; the visible one keeps its ref', async () => {
    const scoped: Core['getTask'] = (ctx, idOrRef) => (idOrRef === 'TASK-3' ? Promise.reject(new DomainFailure(notFound('task'))) : getTask(ctx, idOrRef));
    const localOnly = createTestMcp({ core: { ...NO_SCOPE_READS, getTask: scoped, listTaskActivity: () => Promise.resolve(history) } });
    const rooted = createTestMcp({ core: withAuth({ ...NO_SCOPE_READS, getTask: scoped, listTaskActivity: () => Promise.resolve(history) }) });

    for (const { app } of [localOnly, rooted]) {
      const result = await callTool(app, 'get_task_activity', { ref: 'TASK-1' });

      expect(result.structuredContent?.['items']).toMatchObject([
        { detail: { kind: 'link', relation: 'blocked_by', ref: 'TASK-2' } },
        { detail: { kind: 'link', relation: 'related', ref: null } },
        { detail: { kind: 'link', relation: 'blocks', ref: null } },
      ]);
      const exposed = jsonOf(result);
      expect(exposed).not.toContain('TASK-3');
      expect(exposed).not.toContain('TASK-99');
      expect(exposed).not.toContain(uuid(3, '019a0000-0000-7000-8000-0000000e'));
      expect(exposed).toContain('"detail":{"kind":"link","relation":"blocked_by","ref":"TASK-2"}');
      expect(exposed).toContain('"detail":{"kind":"link","relation":"related","ref":null}');
      expect(exposed).not.toContain(uuid(9));
    }
  });

  it('[mcp:navigation-tools] a failure of the core that is not a refusal while checking a link is an error of the call, not a link taken as hidden', async () => {
    const { app } = createTestMcp({
      core: {
        getTask: (ctx, idOrRef) => (idOrRef === 'TASK-2' ? Promise.reject(new Error('database down')) : getTask(ctx, idOrRef)),
        listTaskActivity: () => Promise.resolve(history),
      },
    });

    const result = await callTool(app, 'get_task_activity', { ref: 'TASK-1' });

    expect(result.isError).toBe(true);
    expect(jsonOf(result)).not.toContain('database down');
  });

  it('[mcp:navigation-tools] a token on the whole workspace sees every link that exists, and asks the core once per task', async () => {
    const asked: string[] = [];
    const { app } = createTestMcp({
      core: {
        getTask: (ctx, idOrRef) => (asked.push(idOrRef), getTask(ctx, idOrRef)),
        listTaskActivity: () => Promise.resolve({ ...history, items: [...history.items, ...history.items] }),
      },
    });

    const result = await callTool(app, 'get_task_activity', { ref: 'TASK-1' });

    expect(result.structuredContent?.['items']).toMatchObject([{ detail: { ref: 'TASK-2' } }, { detail: { ref: 'TASK-3' } }, { detail: { ref: null } }, { detail: { ref: 'TASK-2' } }, { detail: { ref: 'TASK-3' } }, { detail: { ref: null } }]);
    expect(asked.filter((ref) => ref !== 'TASK-1').sort()).toEqual(['TASK-2', 'TASK-3', 'TASK-99']);
  });
});

describe('[mcp:activity-link-doc-hidden] get_task_activity: a link to a doc keeps its ref out unless the doc is within reach', () => {
  const OTHER = TaskOutput.parse({ ...TASK, id: uuid(2, '019a0000-0000-7000-8000-0000000f'), ref: 'TASK-2' });
  const askedTasks: string[] = [];
  const askedDocs: string[] = [];
  const getTask: Core['getTask'] = (_ctx, idOrRef) => {
    askedTasks.push(idOrRef);
    return idOrRef === 'TASK-1' ? Promise.resolve(TASK) : idOrRef === 'TASK-2' ? Promise.resolve(OTHER) : Promise.reject(new DomainFailure(notFound('task')));
  };
  const getDoc: Core['getDoc'] = (_ctx, idOrRef) => {
    askedDocs.push(idOrRef);
    return idOrRef === 'DOC-5' ? Promise.resolve(docOutput({ ref: 'DOC-5' })) : Promise.reject(new DomainFailure(notFound('doc')));
  };
  const base = oneEntry([], null).items[0];
  const linkEntry = (index: number, operation: string, otherKind: 'task' | 'doc', ref: string) => ({
    ...base,
    id: uuid(index + 1, '019a0000-0000-7000-8000-0000000d'),
    operation,
    detail: { kind: 'link', linkId: uuid(index + 8), relation: 'related', otherKind, ref },
  });
  const history = ListTaskActivityOutput.parse({
    items: [linkEntry(0, 'remove_link', 'doc', 'DOC-5'), linkEntry(1, 'add_link', 'task', 'TASK-2'), linkEntry(2, 'add_link', 'doc', 'DOC-6'), linkEntry(3, 'add_link', 'doc', 'DOC-5')],
    nextCursor: null,
  });

  it('[mcp:activity-link-doc-hidden] [mcp:activity-doc-link] the link with a doc shows DOC-n when the doc is within reach and null otherwise (outside the root, "Local only" or archived), asked once per doc', async () => {
    const { app } = createTestMcp({ core: { ...NO_SCOPE_READS, getTask, getDoc, listTaskActivity: () => Promise.resolve(history) } });

    const result = await callTool(app, 'get_task_activity', { ref: 'TASK-1' });

    expect(result.structuredContent?.['items']).toMatchObject([
      { operation: 'remove_link', detail: { kind: 'link', relation: 'related', ref: 'DOC-5' } },
      { operation: 'add_link', detail: { kind: 'link', relation: 'related', ref: 'TASK-2' } },
      { operation: 'add_link', detail: { kind: 'link', relation: 'related', ref: null } },
      { operation: 'add_link', detail: { kind: 'link', relation: 'related', ref: 'DOC-5' } },
    ]);
    expect(jsonOf(result)).not.toContain('DOC-6');
    expect(jsonOf(result)).not.toContain('otherKind');
    expect(askedDocs.sort()).toEqual(['DOC-5', 'DOC-6']);
    expect(askedTasks.filter((ref) => ref.startsWith('DOC-'))).toEqual([]);
  });

  it('[mcp:activity-doc-link] a doc ref that is not within reach never reaches the agent, and a failure that is not a refusal of the core is not swallowed', async () => {
    const failing: Core['getDoc'] = () => Promise.reject(new Error('database down'));
    const { app } = createTestMcp({ core: { ...NO_SCOPE_READS, getTask, getDoc: failing, listTaskActivity: () => Promise.resolve(history) } });

    const result = await callTool(app, 'get_task_activity', { ref: 'TASK-1' });

    expect(result.isError).toBe(true);
  });
});

describe('[mcp:navigation-tools] the eight reads in the tool list', () => {
  it('[mcp:navigation-tools] they are read-only, in English, say that reading is always allowed and the "Local only" rule where it applies', async () => {
    const { app } = createTestMcp();
    const tools = (await listTools(app)).filter((tool) =>
      ['get_session', 'list_hierarchy', 'list_actors', 'list_tags', 'get_list', 'list_docs', 'list_comments', 'get_task_activity'].includes(tool.name),
    );

    expect(tools.map((tool) => tool.name)).toEqual(['get_session', 'list_hierarchy', 'list_actors', 'list_tags', 'get_list', 'list_docs', 'list_comments', 'get_task_activity']);
    for (const tool of tools) {
      expect(tool.annotations.readOnlyHint).toBe(true);
      expect(tool.description).toContain('Read: always allowed');
    }
    const byName = (name: string) => tools.find((tool) => tool.name === name)?.description ?? '';
    expect(byName('list_actors')).toContain('assigneeActorId');
    expect(byName('list_tags')).toContain('set_task_tags takes the tag name');
    expect(byName('list_docs')).toContain('"Local only"');
    expect(byName('get_task_activity')).toContain('from the oldest entry to the newest');
    expect(byName('list_comments')).toContain('truncated true');
    expect(byName('get_session')).toContain('today');
    expect(byName('get_session')).toContain('a write needs its permission');
    expect(byName('get_task_activity')).toContain('link { relation, ref }');
  });

  it('[mcp:navigation-tools] none of them is called without the token', async () => {
    const { app } = createTestMcp();
    const response = await app.request('http://127.0.0.1:3001/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_hierarchy', arguments: {} } }),
    });
    expect(response.status).toBe(401);
  });
});

describe('[mcp:facts-from-text-as-fields] list_hierarchy places', () => {
  const placesOf = async (core: Partial<Core>) => {
    const result = await callTool(createTestMcp({ core }).app, 'list_hierarchy');
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify(result.structuredContent) }]);
    return result.structuredContent;
  };

  it('[mcp:facts-from-text-as-fields] places tell the shape of each place apart: the workspace, a folder with its path, and a place in a "Local only" space (empty path), never with a name', async () => {
    const tree = (places: unknown) => ({ listHierarchyInScope: () => Promise.resolve({ places: z.array(z.any()).parse(places), nodes: [] }) });
    expect(await placesOf(tree([{ kind: 'workspace', path: [] }]))).toMatchObject({ places: [{ kind: 'workspace', path: [] }], items: [] });

    const folder = await placesOf(withAuth(tree([{ kind: 'folder', id: FOLDER_ID, path: ['Marketing', 'Releases'] }])));
    expect(folder).toMatchObject({ places: [{ kind: 'folder', id: FOLDER_ID, path: ['Marketing', 'Releases'] }] });
    expect(Object.keys(z.array(z.record(z.string(), z.unknown())).parse(folder?.['places'])[0] ?? {})).toEqual(['kind', 'id', 'path']);

    const localOnly = await placesOf(withAuth(tree([{ kind: 'space', id: SPACE_ID, path: [] }])));
    expect(localOnly).toMatchObject({ places: [{ kind: 'space', id: SPACE_ID, path: [] }], items: [] });
  });

  it('[mcp:facts-from-text-as-fields] the description tells what places and an empty path mean', async () => {
    const tool = (await listTools(createTestMcp().app)).find((entry) => entry.name === 'list_hierarchy');
    expect(tool?.description).toContain('places are the places of your connection');
    expect(tool?.description).toContain('a path empty on a place that is not the workspace means the place is in a "Local only" space');
  });
});
