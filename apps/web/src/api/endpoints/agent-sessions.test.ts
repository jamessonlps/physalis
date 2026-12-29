import { it, expect, describe } from 'vitest';

import { createApiClient } from '../core/client';
import { ApiError } from '../core/errors';
import { fetchSessionsPage, fetchSession, SESSIONS_PAGE_SIZE } from './agent-sessions';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const CONNECTION = '00000000-0000-4000-8000-0000000000a1';
const CLAUDE = '00000000-0000-4000-8000-0000000000f2';
const ME_USER = '00000000-0000-4000-8000-0000000000e1';
const SESSION = '00000000-0000-4000-8000-000000000301';
const OTHER_CONNECTION = '00000000-0000-4000-8000-0000000000a2';
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';

function period(overrides: Record<string, unknown> = {}) {
  return {
    id: SESSION,
    connectionId: CONNECTION,
    name: 'Claude Code on the laptop',
    agent: { id: CLAUDE, name: 'Claude Code on the laptop' },
    authorizedByUserId: ME_USER,
    state: 'open',
    startedAt: '2026-11-09T14:00:00.000Z',
    lastWriteAt: '2026-11-09T14:20:00.000Z',
    endedAt: null,
    totals: [{ operation: 'create_task', count: 3 }],
    ...overrides,
  };
}

function recorder(response: Response) {
  const urls: string[] = [];
  const api = createApiClient({
    wait: () => Promise.resolve(),
    fetch: (input) => {
      urls.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      return Promise.resolve(response.clone());
    },
  });
  return { api, urls };
}

function failure(status: number, code: string) {
  return new Response(JSON.stringify({ error: { code, message: 'x', traceId: TRACE, details: { resource: 'agent_session' } } }), { status });
}

describe('[web:connections] the work periods of a connection', () => {
  it('[web:connections] lists the periods of one connection by the required connectionId and reads one by id', async () => {
    const list = recorder(
      new Response(JSON.stringify({ items: [period(), period({ id: '00000000-0000-4000-8000-000000000302', state: 'closed', endedAt: '2026-11-09T13:30:00.000Z' })], nextCursor: null }), { status: 200 }),
    );
    const one = recorder(new Response(JSON.stringify(period()), { status: 200 }));

    expect((await fetchSessionsPage(list.api, WS, CONNECTION, null)).items.map((item) => item.state)).toEqual(['open', 'closed']);
    expect((await fetchSession(one.api, WS, SESSION))?.lastWriteAt).toBe('2026-11-09T14:20:00.000Z');

    expect(list.urls).toEqual([`/api/workspaces/${WS}/agent-sessions?connectionId=${CONNECTION}&limit=${String(SESSIONS_PAGE_SIZE)}`]);
    expect(one.urls).toEqual([`/api/workspaces/${WS}/agent-sessions/${SESSION}`]);
  });

  it('[web:work-periods-pages] the next page goes with the cursor of the previous one, and the page keeps the connection, the totals and the next cursor', async () => {
    const page = recorder(new Response(JSON.stringify({ items: [period({ connectionId: OTHER_CONNECTION })], nextCursor: 'next' }), { status: 200 }));

    const result = await fetchSessionsPage(page.api, WS, CONNECTION, 'previous');

    expect(result.nextCursor).toBe('next');
    expect(result.items[0]).toMatchObject({ connectionId: OTHER_CONNECTION, totals: [{ operation: 'create_task', count: 3 }] });
    const url = new URL(page.urls[0] ?? '', 'http://x');
    expect(url.searchParams.get('cursor')).toBe('previous');
    expect(url.searchParams.get('limit')).toBe('20');
    expect(url.searchParams.get('connectionId')).toBe(CONNECTION);
  });

  it('[web:connections] a period that does not exist (404) is null, and another failure stays an error', async () => {
    expect(await fetchSession(recorder(failure(404, 'not_found')).api, WS, SESSION)).toBeNull();
    const error = await fetchSession(recorder(failure(500, 'internal')).api, WS, SESSION).then(
      () => null,
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(ApiError);
  });
});
