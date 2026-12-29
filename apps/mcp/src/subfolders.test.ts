import { FOLDER_OUTSIDE_SPACE, FOLDER_TOO_DEEP, FolderId, forbidden, ListId, notFound, SpaceId, validation } from '@physalis/contracts';
import { DomainFailure, type Core } from '@physalis/core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { FOLDER_ID, LIST_IN_FOLDER_ID, MCP_TOKEN_TEXT, SPACE_ID, AUTH } from '../test-kit/fake-core.ts';
import { callTool, createTestMcp, errorOf, listTools } from '../test-kit/harness.ts';

const uuid = (n: number) => `019a0000-0000-7000-8000-00000000${String(n).padStart(4, '0')}`;
const MIDDLE_ID = uuid(2021);
const BOTTOM_ID = uuid(2022);
const SIBLING_ID = uuid(2023);
const BOTTOM_LIST_ID = uuid(2100);

describe('[mcp:subfolders] subfolders through the MCP tools', () => {
  it('[mcp:subfolders] create_folder takes the parent folder to the core and says the limit in its description', async () => {
    const calls: unknown[] = [];
    const { app } = createTestMcp({
      core: {
        createFolder: (_ctx, body) => {
          calls.push(body);
          return Promise.resolve({ response: { id: FolderId.parse(MIDDLE_ID) }, replayed: false });
        },
      },
    });

    const result = await callTool(app, 'create_folder', { spaceId: SPACE_ID, parentFolderId: FOLDER_ID, name: 'Active', idempotencyKey: 'key-1' });

    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({ id: MIDDLE_ID, replayed: false });
    expect(calls).toEqual([{ spaceId: SPACE_ID, parentFolderId: FOLDER_ID, name: 'Active' }]);
    expect(result.structuredContent).toEqual({ id: MIDDLE_ID, replayed: false, trace_id: result.structuredContent?.['trace_id'] });
    const tool = (await listTools(app)).find((listed) => listed.name === 'create_folder');
    expect(tool?.description).toContain('up to 4 levels');
    expect(tool?.description).toContain(FOLDER_TOO_DEEP);
    expect(tool?.description).toContain('parentFolderId');
  });

  it('[mcp:subfolders] create_folder returns the refusals of the core: too deep, another space, not found and forbidden', async () => {
    const refusals = [
      [new DomainFailure(validation([{ path: ['parentFolderId'], code: FOLDER_TOO_DEEP }])), { code: 'validation', details: { issues: [{ path: ['parentFolderId'], code: FOLDER_TOO_DEEP }] } }],
      [new DomainFailure(validation([{ path: ['parentFolderId'], code: FOLDER_OUTSIDE_SPACE }])), { code: 'validation', details: { issues: [{ path: ['parentFolderId'], code: FOLDER_OUTSIDE_SPACE }] } }],
      [new DomainFailure(notFound('folder')), { code: 'not_found' }],
      [new DomainFailure(forbidden()), { code: 'forbidden' }],
    ] as const;
    for (const [failure, expected] of refusals) {
      const { app } = createTestMcp({ core: { createFolder: () => Promise.reject(failure) } });
      const result = await callTool(app, 'create_folder', { spaceId: SPACE_ID, parentFolderId: BOTTOM_ID, name: 'Fifth', idempotencyKey: 'key-2' });

      expect(result.isError).toBe(true);
      expect(errorOf(result)).toMatchObject(expected);
    }
    const { app } = createTestMcp({ core: { createFolder: () => Promise.reject(new Error('should not be called')) } });
    expect(errorOf(await callTool(app, 'create_folder', { spaceId: SPACE_ID, parentFolderId: 'folder', name: 'X', idempotencyKey: 'key-3' }))).toMatchObject({ code: 'validation' });
  });

  it('[mcp:subfolders] list_hierarchy shows the nodes depth first, each folder with its parent (null above the places of the connection)', async () => {
    const nodes = [
      { kind: 'folder' as const, id: FolderId.parse(MIDDLE_ID), name: 'Active', spaceId: SpaceId.parse(SPACE_ID), parentFolderId: null },
      { kind: 'folder' as const, id: FolderId.parse(BOTTOM_ID), name: 'Acme', spaceId: SpaceId.parse(SPACE_ID), parentFolderId: FolderId.parse(MIDDLE_ID) },
      { kind: 'list' as const, id: ListId.parse(BOTTOM_LIST_ID), name: 'Deliveries', spaceId: SpaceId.parse(SPACE_ID), folderId: FolderId.parse(BOTTOM_ID) },
    ];
    const { app } = createTestMcp({
      core: {
        authenticateMcpToken: (token) => Promise.resolve(token === MCP_TOKEN_TEXT ? AUTH : null),
        listHierarchyInScope: () => Promise.resolve({ places: [{ kind: 'folder' as const, id: FolderId.parse(MIDDLE_ID), path: ['Marketing', 'Clients', 'Active'] }], nodes }),
      },
    });

    const result = await callTool(app, 'list_hierarchy');

    expect(result.structuredContent).toMatchObject({ places: [{ kind: 'folder', id: MIDDLE_ID, path: ['Marketing', 'Clients', 'Active'] }], items: nodes });
    const items = z.array(z.object({ id: z.string(), parentFolderId: z.string().nullable().optional() })).parse(result.structuredContent?.['items']);
    expect(items.map((item) => item.id)).toEqual([MIDDLE_ID, BOTTOM_ID, BOTTOM_LIST_ID]);
    expect(items.slice(0, 2).map((item) => item.parentFolderId)).toEqual([null, MIDDLE_ID]);
    expect(JSON.stringify(result.structuredContent)).not.toContain(FOLDER_ID);
  });

  it('[mcp:subfolders] get_list shows path.folders with every level the core gives, and none for a list in the space', async () => {
    const path = {
      list: { id: ListId.parse(BOTTOM_LIST_ID), name: 'Deliveries' },
      space: { id: SpaceId.parse(SPACE_ID), name: 'Marketing' },
      folders: [
        { id: FolderId.parse(FOLDER_ID), name: 'Clients' },
        { id: FolderId.parse(MIDDLE_ID), name: 'Active' },
        { id: FolderId.parse(BOTTOM_ID), name: 'Acme' },
      ],
    };
    const listCore = (found: typeof path): Partial<Core> => ({
      getListPath: () => Promise.resolve(found),
      getListStatuses: () => Promise.resolve([]),
      listFields: () => Promise.resolve({ items: [] }),
    });
    const { app } = createTestMcp({ core: listCore(path) });

    const result = await callTool(app, 'get_list', { listId: BOTTOM_LIST_ID });

    expect(result.structuredContent).toMatchObject({ path: { space: { id: SPACE_ID, name: 'Marketing' }, folders: path.folders } });
    expect(z.array(z.object({ id: z.string() })).parse(z.object({ folders: z.unknown() }).parse(result.structuredContent?.['path']).folders).map((folder) => folder.id)).toEqual([FOLDER_ID, MIDDLE_ID, BOTTOM_ID]);
    const description = (await listTools(app)).find((listed) => listed.name === 'get_list')?.description ?? '';
    expect(description).toContain('path.folders');
    expect(description).toContain('the folders above the places of your connection are left out');

    const inSpace = createTestMcp({ core: listCore({ ...path, list: { id: ListId.parse(LIST_IN_FOLDER_ID), name: 'Standalone' }, folders: [] }) });
    const direct = await callTool(inSpace.app, 'get_list', { listId: LIST_IN_FOLDER_ID });
    expect(direct.structuredContent).toMatchObject({ path: { folders: [] } });
    expect(direct.structuredContent?.['path']).toEqual({ space: { id: SPACE_ID, name: 'Marketing' }, folders: [] });
    expect(SIBLING_ID).not.toBe(MIDDLE_ID);
  });
});
