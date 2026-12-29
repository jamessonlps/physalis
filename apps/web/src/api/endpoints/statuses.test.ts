import { it, expect, describe } from 'vitest';
import { QueryClient } from '@tanstack/react-query';

import { createApiClient } from '../core/client';
import { queryKeys } from '../query-keys/index';
import { keysAffectedByStatusWrite, statusKeys } from '../query-keys/statuses';
import {
  fetchListStatuses,
  createListStatus,
  updateListStatus,
  reorderListStatus,
  deleteListStatus,
  replaceListStatuses,
  toApiStatusChanges,
} from './statuses';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const LIST = '00000000-0000-4000-8000-000000000201';
const OTHER_LIST = '00000000-0000-4000-8000-000000000202';
const STATUS = '00000000-0000-4000-8000-000000000301';
const TARGET = '00000000-0000-4000-8000-000000000302';

interface Call {
  method: string;
  url: string;
  body: unknown;
  key: string | null;
}

function recordingClient(...replies: Response[]) {
  const calls: Call[] = [];
  let keys = 0;
  const api = createApiClient({
    createKey: () => `key-${String((keys += 1))}`,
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

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (caught) {
    return caught;
  }
  throw new Error('the promise did not fail');
}

const SCRIPT = { id: STATUS, name: 'Script', color: 'purple', group: 'active', isDefault: true } as const;
const BASE = `/api/workspaces/${WS}/lists/${LIST}/statuses`;

describe('[web-api:status-adapter] list statuses client', () => {
  it('[web-api:status-adapter] reads the statuses with the usage of each one', async () => {
    const { api, calls } = recordingClient(json(200, { items: [{ ...SCRIPT, taskCount: 12, archivedCount: 2 }] }));

    expect(await fetchListStatuses(api, WS, LIST)).toEqual([{ ...SCRIPT, taskCount: 12, archivedCount: 2 }]);
    expect(calls.map((call) => [call.method, call.url])).toEqual([['GET', BASE]]);
  });

  it('[web-api:status-adapter] each write builds the method, the path, the body (only the fields present) and the Idempotency-Key', async () => {
    const { api, calls } = recordingClient(
      json(201, SCRIPT),
      json(200, { ...SCRIPT, color: 'red' }),
      json(200, { ...SCRIPT, name: 'Recording', group: 'closed', isDefault: false }),
      json(200, SCRIPT),
      json(200, { id: STATUS, movedCount: 12 }),
      json(200, { id: STATUS, movedCount: 0 }),
      json(200, { items: [SCRIPT], movedCount: 3 }),
    );

    expect(await createListStatus(api, WS, LIST, { name: 'Script', color: 'purple', group: 'active' })).toEqual(SCRIPT);
    expect((await updateListStatus(api, WS, LIST, STATUS, { color: 'red' })).color).toBe('red');
    expect((await updateListStatus(api, WS, LIST, STATUS, { name: 'Recording', group: 'closed' })).group).toBe('closed');
    expect(await reorderListStatus(api, WS, LIST, STATUS, { beforeStatusId: null, afterStatusId: TARGET })).toEqual(SCRIPT);
    expect(await deleteListStatus(api, WS, LIST, STATUS, TARGET)).toEqual({ id: STATUS, movedCount: 12 });
    expect(await deleteListStatus(api, WS, LIST, STATUS, null)).toEqual({ id: STATUS, movedCount: 0 });
    expect(await replaceListStatuses(api, WS, LIST, { kind: 'list', listId: OTHER_LIST })).toEqual({ items: [SCRIPT], movedCount: 3 });
    expect(calls).toEqual([
      { method: 'POST', url: BASE, body: { name: 'Script', color: 'purple', group: 'active' }, key: 'key-1' },
      { method: 'PATCH', url: `${BASE}/${STATUS}`, body: { color: 'red' }, key: 'key-2' },
      { method: 'PATCH', url: `${BASE}/${STATUS}`, body: { name: 'Recording', group: 'closed' }, key: 'key-3' },
      { method: 'POST', url: `${BASE}/${STATUS}/reorder`, body: { beforeStatusId: null, afterStatusId: TARGET }, key: 'key-4' },
      { method: 'DELETE', url: `${BASE}/${STATUS}?targetStatusId=${TARGET}`, body: undefined, key: 'key-5' },
      { method: 'DELETE', url: `${BASE}/${STATUS}`, body: undefined, key: 'key-6' },
      { method: 'PUT', url: BASE, body: { source: { kind: 'list', listId: OTHER_LIST } }, key: 'key-7' },
    ]);
  });

  it('[web-api:status-adapter] a color outside the palette in the response does not reach the screens', async () => {
    const { api } = recordingClient(json(200, { items: [{ ...SCRIPT, color: '#94a3b8', taskCount: 0, archivedCount: 0 }] }));

    expect(await rejectionOf(fetchListStatuses(api, WS, LIST))).toMatchObject({ kind: 'invalid-response' });
  });
});

describe('[web-api:status-invalidates] what a status write rereads', () => {
  const OTHER_WS = '11111111-1111-4111-8111-111111111111';
  const keys = {
    hierarchy: queryKeys.hierarchy(WS),
    statuses: statusKeys.list(WS, LIST),
    page: queryKeys.listTasks(WS, LIST, { sort: 'manual' }),
    task: queryKeys.task(WS, 'TASK-1'),
    myWork: queryKeys.myWork(WS, '2026-11-21', '2026-11-15'),
    search: queryKeys.search(WS, { q: 'script' }),
    otherStatuses: statusKeys.list(OTHER_WS, LIST),
    me: queryKeys.me,
  };

  function seeded() {
    const client = new QueryClient();
    for (const key of Object.values(keys)) client.setQueryData(key, { data: JSON.stringify(key) });
    return client;
  }

  async function invalidatedAfter(write: (api: ReturnType<typeof recordingClient>['api']) => Promise<unknown>, reply: Response) {
    const client = seeded();
    const { api } = recordingClient(reply);
    await write(api);
    await Promise.all(keysAffectedByStatusWrite(WS).map((queryKey) => client.invalidateQueries({ queryKey })));
    return Object.entries(keys)
      .filter(([, key]) => client.getQueryState(key)?.isInvalidated === true)
      .map(([name]) => name);
  }

  const ALL_OF_THE_WORKSPACE = ['hierarchy', 'statuses', 'page', 'task', 'myWork', 'search'];

  it('[web-api:status-invalidates] after each of the five writes, the hierarchy, the statuses, the list pages, the tasks, "My work" and the search are reread; the session and another workspace are not', async () => {
    const status = { id: STATUS, name: 'Script', color: 'purple', group: 'active', isDefault: false };
    const writes: [string, (api: ReturnType<typeof recordingClient>['api']) => Promise<unknown>, Response][] = [
      ['create', (api) => createListStatus(api, WS, LIST, { name: 'Script', color: 'purple', group: 'active' }), json(201, status)],
      ['edit', (api) => updateListStatus(api, WS, LIST, STATUS, { group: 'closed' }), json(200, status)],
      ['reorder', (api) => reorderListStatus(api, WS, LIST, STATUS, { beforeStatusId: null, afterStatusId: TARGET }), json(200, status)],
      ['delete', (api) => deleteListStatus(api, WS, LIST, STATUS, TARGET), json(200, { id: STATUS, movedCount: 3 })],
      ['replace', (api) => replaceListStatuses(api, WS, LIST, { kind: 'template', templateId: 'video' }), json(200, { items: [status], movedCount: 0 })],
    ];
    for (const [name, write, reply] of writes) {
      expect(await invalidatedAfter(write, reply), name).toEqual(ALL_OF_THE_WORKSPACE);
    }
  });
});

describe('[web-api:status-adapter] the edges between the interface and the contract', () => {

  it('[web-api:status-adapter] the edit goes back to the contract only with the fields present and the group with an underscore', () => {
    expect(toApiStatusChanges({ name: 'Recording' })).toEqual({ name: 'Recording' });
    expect(toApiStatusChanges({ color: 'orange', group: 'not-started' })).toEqual({ color: 'orange', group: 'not_started' });
    expect(toApiStatusChanges({ group: 'closed' })).toEqual({ group: 'closed' });
    expect(toApiStatusChanges({})).toEqual({});
  });
});
