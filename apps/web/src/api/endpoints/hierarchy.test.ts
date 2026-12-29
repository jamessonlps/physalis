import { it, expect, describe } from 'vitest';
import { HierarchyOutput } from '@physalis/contracts';

import { createApiClient } from '../core/client';
import { ApiError } from '../core/errors';
import { workspacePath, withSignal } from '../core/paths';
import { createStructure, renameStructure } from './hierarchy';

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

describe('create space, folder and list', () => {
  it('space goes to POST /spaces with only the name, with Idempotency-Key, and returns the new id', async () => {
    const { api, calls } = recordingClient(json(201, { id: CREATED }));

    const id = await createStructure(api, WS, HIERARCHY, { kind: 'space', parent: null, name: 'Studies' });

    expect(id).toBe(CREATED);
    expect(calls).toEqual([{ method: 'POST', url: `/api/workspaces/${WS}/spaces`, body: { name: 'Studies' }, key: 'write-key' }]);
  });

  it('folder goes to POST /folders with the space and no parent; without a place nothing is requested', async () => {
    const { api, calls } = recordingClient(json(201, { id: CREATED }));

    expect(await createStructure(api, WS, HIERARCHY, { kind: 'folder', parent: { kind: 'space', id: SPACE }, name: 'Jardim' })).toBe(CREATED);
    expect(await createStructure(api, WS, HIERARCHY, { kind: 'folder', parent: null, name: 'Jardim' })).toBeNull();
    expect(await createStructure(api, WS, HIERARCHY, { kind: 'folder', parent: { kind: 'list', id: LIST_IN_SPACE }, name: 'Jardim' })).toBeNull();

    expect(calls).toEqual([
      { method: 'POST', url: `/api/workspaces/${WS}/folders`, body: { spaceId: SPACE, parentFolderId: null, name: 'Jardim' }, key: 'write-key' },
    ]);
  });

  it('[web-api:subfolders] a folder inside a folder and a list inside a subfolder take the space out of the hierarchy, at any level', async () => {
    const DEEP = '00000000-0000-4000-8000-0000000000b4';
    const nested = HierarchyOutput.parse({
      spaces: [
        {
          id: SPACE,
          name: 'Personal',
          folders: [
            {
              id: FOLDER,
              name: 'Home',
              folders: [{ id: DEEP, name: 'Kitchen', folders: [], lists: [], docs: [] }],
              lists: [],
              docs: [],
            },
          ],
          lists: [],
          docs: [],
        },
      ],
    });
    const { api, calls } = recordingClient(json(201, { id: CREATED }), json(201, { id: CREATED }), json(201, { id: CREATED }));

    expect(await createStructure(api, WS, nested, { kind: 'folder', parent: { kind: 'folder', id: FOLDER }, name: 'Jardim' })).toBe(CREATED);
    expect(await createStructure(api, WS, nested, { kind: 'folder', parent: { kind: 'folder', id: DEEP }, name: 'Cabinets' })).toBe(CREATED);
    expect(await createStructure(api, WS, nested, { kind: 'list', parent: { kind: 'folder', id: DEEP }, name: 'Shopping' })).toBe(CREATED);
    expect(await createStructure(api, WS, nested, { kind: 'folder', parent: { kind: 'folder', id: CREATED }, name: 'X' })).toBeNull();

    expect(calls.map((call) => [call.url, call.body])).toEqual([
      [`/api/workspaces/${WS}/folders`, { spaceId: SPACE, parentFolderId: FOLDER, name: 'Jardim' }],
      [`/api/workspaces/${WS}/folders`, { spaceId: SPACE, parentFolderId: DEEP, name: 'Cabinets' }],
      [`/api/workspaces/${WS}/lists`, { spaceId: SPACE, folderId: DEEP, name: 'Shopping' }],
    ]);
  });

  it('list goes to POST /lists: in the space without a folder, or in the folder with its space taken out of the hierarchy', async () => {
    const { api, calls } = recordingClient(json(201, { id: CREATED }), json(201, { id: CREATED }));

    await createStructure(api, WS, HIERARCHY, { kind: 'list', parent: { kind: 'space', id: OTHER_SPACE }, name: 'Backlog' });
    await createStructure(api, WS, HIERARCHY, { kind: 'list', parent: { kind: 'folder', id: FOLDER }, name: 'Shopping' });

    expect(calls.map((call) => [call.url, call.body])).toEqual([
      [`/api/workspaces/${WS}/lists`, { spaceId: OTHER_SPACE, folderId: null, name: 'Backlog' }],
      [`/api/workspaces/${WS}/lists`, { spaceId: SPACE, folderId: FOLDER, name: 'Shopping' }],
    ]);
  });

  it('a list in a folder the hierarchy does not have, or with no place, is not requested', async () => {
    const { api, calls } = recordingClient();

    expect(await createStructure(api, WS, HIERARCHY, { kind: 'list', parent: { kind: 'folder', id: CREATED }, name: 'X' })).toBeNull();
    expect(await createStructure(api, WS, HIERARCHY, { kind: 'list', parent: { kind: 'list', id: LIST_IN_SPACE }, name: 'X' })).toBeNull();
    expect(calls).toEqual([]);
  });

  it('the request path encodes each variable piece', () => {
    expect(workspacePath(WS, 'tasks', 'TASK-1/../x')).toBe(`/workspaces/${WS}/tasks/TASK-1%2F..%2Fx`);
  });

  it('the read carries the query cancellation signal, when there is one', () => {
    const controller = new AbortController();
    expect(withSignal(controller.signal)).toEqual({ signal: controller.signal });
    expect(withSignal(undefined)).toEqual({});
  });
});

describe('rename the structure', () => {
  it('[web:rename-structure] each type goes to the PATCH of its route, only with the new name and the idempotency key, and returns the saved name', async () => {
    const { api, calls } = recordingClient(
      json(200, { id: SPACE, name: 'Personal life' }),
      json(200, { id: FOLDER, spaceId: SPACE, name: 'New home' }),
      json(200, { id: LIST_IN_FOLDER, spaceId: SPACE, folderId: FOLDER, name: 'Construction site' }),
    );

    expect(await renameStructure(api, WS, { kind: 'space', id: SPACE, name: 'Personal life' })).toBe('Personal life');
    expect(await renameStructure(api, WS, { kind: 'folder', id: FOLDER, name: 'New home' })).toBe('New home');
    expect(await renameStructure(api, WS, { kind: 'list', id: LIST_IN_FOLDER, name: 'Construction site' })).toBe('Construction site');

    expect(calls).toEqual([
      { method: 'PATCH', url: `/api/workspaces/${WS}/spaces/${SPACE}`, body: { name: 'Personal life' }, key: 'write-key' },
      { method: 'PATCH', url: `/api/workspaces/${WS}/folders/${FOLDER}`, body: { name: 'New home' }, key: 'write-key' },
      { method: 'PATCH', url: `/api/workspaces/${WS}/lists/${LIST_IN_FOLDER}`, body: { name: 'Construction site' }, key: 'write-key' },
    ]);
  });

  it('[web:rename-structure] the returned name is what the API saved (it trims the ends and normalizes), not what the person typed', async () => {
    const { api } = recordingClient(json(200, { id: SPACE, name: 'Studies' }));

    expect(await renameStructure(api, WS, { kind: 'space', id: SPACE, name: '  Studies ' })).toBe('Studies');
  });

  it('[web:rename-structure] repeating a request that failed carries the same key, and the id goes encoded in the path', async () => {
    const { api, calls } = recordingClient(json(503, { error: { code: 'unavailable', message: 'Error.', traceId: 'a'.repeat(32) } }), json(200, { id: SPACE, name: 'X' }));

    await renameStructure(api, WS, { kind: 'space', id: 'a/b', name: 'X' });

    expect(calls.map((call) => [call.url, call.key])).toEqual([
      [`/api/workspaces/${WS}/spaces/a%2Fb`, 'write-key'],
      [`/api/workspaces/${WS}/spaces/a%2Fb`, 'write-key'],
    ]);
  });

  it('[web:rename-structure] a node that no longer exists (404) or a refused name (422) reach the caller as an API error, without an invented name', async () => {
    const { api } = recordingClient(
      json(404, { error: { code: 'not_found', message: 'Error.', traceId: 'b'.repeat(32) } }),
      json(422, { error: { code: 'validation', message: 'Error.', traceId: 'c'.repeat(32), details: {} } }),
    );

    const missing = await renameStructure(api, WS, { kind: 'list', id: CREATED, name: 'X' }).catch((error: unknown) => error);
    const refused = await renameStructure(api, WS, { kind: 'folder', id: FOLDER, name: 'Y' }).catch((error: unknown) => error);

    expect(missing).toBeInstanceOf(ApiError);
    expect(missing).toMatchObject({ kind: 'not-found' });
    expect(refused).toBeInstanceOf(ApiError);
    expect(refused).toMatchObject({ kind: 'validation' });
  });
});
