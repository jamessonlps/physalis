import { it, expect, describe } from 'vitest';
import { FOLDER_MAX_DEPTH, HierarchyOutput } from '@physalis/contracts';
import { FOLDER_TREE_MAX_DEPTH } from '@physalis/ui';

import { createApiClient } from '../core/client';
import { fetchHierarchy } from '../endpoints/hierarchy';
import { allLists, countDocs, toSpaceNodes, hierarchyIndex, statusIn, fallbackStatus, listOptionsOf, pathOfNode, walkFolders } from './hierarchy';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const SPACE = '00000000-0000-4000-8000-0000000000a1';
const OTHER_SPACE = '00000000-0000-4000-8000-0000000000a2';
const FOLDER = '00000000-0000-4000-8000-0000000000b1';
const LIST_IN_FOLDER = '00000000-0000-4000-8000-0000000000c1';
const LIST_IN_SPACE = '00000000-0000-4000-8000-0000000000c2';
const TODO = '00000000-0000-4000-8000-0000000000d1';
const DOING = '00000000-0000-4000-8000-0000000000d2';
const DONE = '00000000-0000-4000-8000-0000000000d3';
const CREATED = '00000000-0000-4000-8000-0000000000e1';

const HIERARCHY = HierarchyOutput.parse({
  spaces: [
    {
      id: SPACE,
      name: 'Personal',
      folders: [
        {
          id: FOLDER,
          name: 'Home',
          folders: [],
          lists: [
            {
              id: LIST_IN_FOLDER,
              name: 'Renovation',
              openCount: 3,
              statuses: [
                { id: TODO, name: 'To do', color: 'gray', group: 'not_started', isDefault: true },
                { id: DOING, name: 'Doing', color: 'blue', group: 'active', isDefault: true },
                { id: DONE, name: 'Done', color: 'green', group: 'closed', isDefault: true },
              ],
              docs: [],
            },
          ],
          docs: [],
        },
      ],
      lists: [{ id: LIST_IN_SPACE, name: 'Loose', openCount: 0, statuses: [], docs: [] }],
      docs: [],
    },
    { id: OTHER_SPACE, name: 'Work', folders: [], lists: [], docs: [] },
  ],
});

interface Call {
  method: string;
  url: string;
  body: unknown;
  key: string | null;
}

function recordingClient(...replies: Response[]) {
  const calls: Call[] = [];
  const api = createApiClient({
    createKey: () => 'write-key',
    wait: () => Promise.resolve(),
    fetch: (input, init) => {
      calls.push({
        method: init?.method ?? 'GET',
        url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
        key: new Headers(init?.headers).get('Idempotency-Key'),
      });
      const reply = replies.shift();
      return reply === undefined ? Promise.reject(new Error('request beyond what was expected')) : Promise.resolve(reply);
    },
  });
  return { api, calls };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

describe('hierarchy', () => {
  it('[web:adapt-hierarchy] reads the workspace hierarchy and hands it to the sidebar as spaces, folders and lists with the open tasks', async () => {
    const { api, calls } = recordingClient(json(200, HIERARCHY));

    const spaces = toSpaceNodes(await fetchHierarchy(api, WS));

    expect(calls.map((call) => [call.method, call.url])).toEqual([['GET', `/api/workspaces/${WS}/hierarchy`]]);
    expect(spaces).toEqual([
      {
        id: SPACE,
        name: 'Personal',
        folders: [{ id: FOLDER, name: 'Home', lists: [{ id: LIST_IN_FOLDER, name: 'Renovation', openCount: 3 }] }],
        lists: [{ id: LIST_IN_SPACE, name: 'Loose', openCount: 0 }],
      },
      { id: OTHER_SPACE, name: 'Work', folders: [], lists: [] },
    ]);
  });

  it('[web:adapt-hierarchy] each list gets the path "Space › Folder › List" and the statuses with the interface group, in the API order', () => {
    const index = hierarchyIndex(HIERARCHY);

    expect(index.get(LIST_IN_FOLDER)).toEqual({
      id: LIST_IN_FOLDER,
      name: 'Renovation',
      openCount: 3,
      path: [
        { id: SPACE, name: 'Personal', kind: 'space' },
        { id: FOLDER, name: 'Home', kind: 'folder' },
        { id: LIST_IN_FOLDER, name: 'Renovation', kind: 'list' },
      ],
      location: 'Personal › Home › Renovation',
      statuses: [
        { id: TODO, name: 'To do', group: 'not-started', color: 'gray' },
        { id: DOING, name: 'Doing', group: 'active', color: 'blue' },
        { id: DONE, name: 'Done', group: 'closed', color: 'green' },
      ],
      defaultStatus: {
        'not-started': { id: TODO, name: 'To do', group: 'not-started', color: 'gray' },
        active: { id: DOING, name: 'Doing', group: 'active', color: 'blue' },
        closed: { id: DONE, name: 'Done', group: 'closed', color: 'green' },
      },
    });
    expect(index.get(LIST_IN_SPACE)?.path.map((segment) => segment.kind)).toEqual(['space', 'list']);
    expect(index.get(LIST_IN_SPACE)?.location).toBe('Personal › Loose');
    expect(index.size).toBe(2);
  });

  it('[web:adapt-hierarchy] a task status comes from its list; a status or list that disappeared keeps the group name', () => {
    const index = hierarchyIndex(HIERARCHY);

    expect(statusIn(index, LIST_IN_FOLDER, DOING, 'not-started')).toEqual({ id: DOING, name: 'Doing', group: 'active', color: 'blue' });
    expect(statusIn(index, LIST_IN_FOLDER, CREATED, 'closed')).toEqual({ id: CREATED, name: 'Closed', group: 'closed' });
    expect(statusIn(index, CREATED, TODO, 'active')).toEqual(fallbackStatus(TODO, 'active'));
    expect(fallbackStatus(TODO, 'not-started').name).toBe('Not started');
  });

  it('the lists to choose from carry the location without the name of the list itself', () => {
    expect(listOptionsOf(hierarchyIndex(HIERARCHY))).toEqual([
      { id: LIST_IN_FOLDER, name: 'Renovation', location: 'Personal › Home' },
      { id: LIST_IN_SPACE, name: 'Loose', location: 'Personal' },
    ]);
  });
});

describe('path of a target', () => {
  it('space, folder and list have the path with the levels that exist, from the space to the node', () => {
    expect(pathOfNode(HIERARCHY, 'space', OTHER_SPACE)).toEqual([{ id: OTHER_SPACE, name: 'Work', kind: 'space' }]);
    expect(pathOfNode(HIERARCHY, 'folder', FOLDER)).toEqual([
      { id: SPACE, name: 'Personal', kind: 'space' },
      { id: FOLDER, name: 'Home', kind: 'folder' },
    ]);
    expect(pathOfNode(HIERARCHY, 'list', LIST_IN_SPACE)).toEqual([
      { id: SPACE, name: 'Personal', kind: 'space' },
      { id: LIST_IN_SPACE, name: 'Loose', kind: 'list' },
    ]);
    expect(pathOfNode(HIERARCHY, 'list', LIST_IN_FOLDER)).toEqual([
      { id: SPACE, name: 'Personal', kind: 'space' },
      { id: FOLDER, name: 'Home', kind: 'folder' },
      { id: LIST_IN_FOLDER, name: 'Renovation', kind: 'list' },
    ]);
  });

  it('the id only counts for the requested type, and a node the hierarchy does not have (deleted or from another workspace) gives null', () => {
    expect(pathOfNode(HIERARCHY, 'folder', SPACE)).toBeNull();
    expect(pathOfNode(HIERARCHY, 'space', FOLDER)).toBeNull();
    expect(pathOfNode(HIERARCHY, 'list', FOLDER)).toBeNull();
    expect(pathOfNode(HIERARCHY, 'list', CREATED)).toBeNull();
    expect(pathOfNode(HIERARCHY, 'space', CREATED)).toBeNull();
  });
});

describe('[web-api:subfolders] the single walk of the tree, with four levels of folder', () => {
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const list = (n: number, name: string, docs: { id: string; ref: string; title: string }[] = []) => ({ id: id(n), name, openCount: n % 3, statuses: [], docs });
  const doc = (n: number) => ({ id: id(900 + n), ref: `DOC-${String(n)}`, title: `Doc ${String(n)}` });
  const DEEP = HierarchyOutput.parse({
    spaces: [
      {
        id: id(1),
        name: 'Work',
        folders: [
          {
            id: id(11),
            name: 'Clients',
            folders: [
              {
                id: id(12),
                name: 'Active',
                folders: [
                  {
                    id: id(13),
                    name: 'Acme',
                    folders: [{ id: id(14), name: 'Contracts', folders: [], lists: [list(24, 'Renewals', [doc(4)])], docs: [doc(3)] }],
                    lists: [list(23, 'Deliveries')],
                    docs: [],
                  },
                ],
                lists: [],
                docs: [doc(2)],
              },
            ],
            lists: [list(21, 'Prospecting')],
            docs: [],
          },
          { id: id(15), name: 'Sibling', folders: [], lists: [list(25, 'Sibling standalone')], docs: [] },
        ],
        lists: [list(20, 'Inbox')],
        docs: [doc(1)],
      },
    ],
  });

  it('[web-api:subfolders] the walk goes depth first: each folder, its subfolders (with what is inside them), then its own lists, then the lists of the space', () => {
    const space = DEEP.spaces[0];
    const order = space === undefined ? [] : walkFolders(space).map((entry) => (entry.kind === 'folder' ? `folder ${entry.folder.name}` : `list ${entry.list.name}`));

    expect(order).toEqual([
      'folder Clients',
      'folder Active',
      'folder Acme',
      'folder Contracts',
      'list Renewals',
      'list Deliveries',
      'list Prospecting',
      'folder Sibling',
      'list Sibling standalone',
      'list Inbox',
    ]);
    expect(allLists(DEEP).map((item) => item.name)).toEqual(['Renewals', 'Deliveries', 'Prospecting', 'Sibling standalone', 'Inbox']);
  });

  it('[web-api:subfolders] the index and the path carry every level, and the docs are counted at every level', () => {
    const index = hierarchyIndex(DEEP);

    expect([...index.keys()]).toEqual([id(24), id(23), id(21), id(25), id(20)]);
    expect(index.get(id(24))?.location).toBe('Work › Clients › Active › Acme › Contracts › Renewals');
    expect(index.get(id(24))?.path.map((segment) => segment.kind)).toEqual(['space', 'folder', 'folder', 'folder', 'folder', 'list']);
    expect(index.get(id(20))?.location).toBe('Work › Inbox');
    expect(pathOfNode(DEEP, 'folder', id(14))?.map((segment) => segment.name)).toEqual(['Work', 'Clients', 'Active', 'Acme', 'Contracts']);
    expect(pathOfNode(DEEP, 'list', id(23))?.map((segment) => segment.name)).toEqual(['Work', 'Clients', 'Active', 'Acme', 'Deliveries']);
    expect(pathOfNode(DEEP, 'folder', id(24))).toBeNull();
    expect(countDocs(DEEP)).toBe(4);
  });

  it('[web-api:subfolders] the sidebar tree nests the subfolders, with the key only where there are some', () => {
    const [space] = toSpaceNodes(DEEP);
    const clients = space?.folders[0];
    const contracts = clients?.folders?.[0]?.folders?.[0]?.folders?.[0];

    expect(clients?.folders?.map((folder) => folder.name)).toEqual(['Active']);
    expect(contracts).toEqual({ id: id(14), name: 'Contracts', lists: [{ id: id(24), name: 'Renewals', openCount: 0, docs: [{ id: 'DOC-4', title: 'Doc 4' }] }], docs: [{ id: 'DOC-3', title: 'Doc 3' }] });
    expect(space?.folders[1]).not.toHaveProperty('folders');
  });
});

describe('[ui:subfolders-tree] the interface limit of folder levels', () => {
  it('[ui:subfolders-tree] the interface draws and offers "New folder" up to the same depth the contract (and the database) allows', () => {
    expect(FOLDER_TREE_MAX_DEPTH).toBe(FOLDER_MAX_DEPTH);
  });
});
