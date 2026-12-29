import { it, expect, describe } from 'vitest';
import { View } from '@physalis/contracts';

import { createApiClient } from '../core/client';
import { ApiError } from '../core/errors';
import { fetchViews } from './views';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const LIST = '00000000-0000-4000-8000-000000000d01';
const VIEW_A = '00000000-0000-4000-8000-000000000a01';

const optionsJson = (patch: Record<string, unknown> = {}) => ({
  version: 1,
  sort: 'manual',
  groupBy: 'status',
  columns: ['priority', 'due'],
  priorities: [],
  types: [],
  showClosed: true,
  tagIds: [],
  cardFieldIds: [],
  query: '',
  filter: null,
  ...patch,
});
const row = (id: string, name: string, patch: Record<string, unknown> = {}) =>
  View.parse({ id, kind: 'list', name, builtIn: false, options: optionsJson(), revision: 3, ...patch });

interface Call {
  method: string;
  url: string;
  body: unknown;
  key: string | null;
}

function recordingClient(...replies: Response[]) {
  const calls: Call[] = [];
  const api = createApiClient({
    createKey: () => 'key-1',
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

describe('[web-api:views] the views client, the option conversion and the keys', () => {
  it('[web-api:views] reading the views requests the GET of the list and validates the response by the contract', async () => {
    const { api, calls } = recordingClient(json(200, { items: [row(VIEW_A, 'Mine')] }));

    const views = await fetchViews(api, WS, LIST);

    expect(calls).toEqual([{ method: 'GET', url: `/api/workspaces/${WS}/lists/${LIST}/views`, body: undefined, key: null }]);
    expect(views.map((view) => view.name)).toEqual(['Mine']);
    const broken = recordingClient(json(200, { items: [{ id: VIEW_A }] }));
    await expect(fetchViews(broken.api, WS, LIST)).rejects.toBeInstanceOf(ApiError);
  });
});
