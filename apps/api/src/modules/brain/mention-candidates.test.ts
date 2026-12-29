import { ErrorResponse, MentionCandidatesOutput } from '@physalis/contracts';
import { type ApiCore } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { ACTOR_ID, BEARER, createTestApp, ORIGIN, WORKSPACE_ID } from '../../../test-kit/fake-core.ts';

const DOC_ID = '019a0000-0000-7000-8000-000000007201';
const SPACE_ID = '019a0000-0000-7000-8000-000000007202';
const URL = (query = '') => `/workspaces/${WORKSPACE_ID}/mention-candidates${query}`;
const FOUND = MentionCandidatesOutput.parse({ items: [{ kind: 'doc', id: DOC_ID, ref: 'DOC-2', title: 'Minutes', location: { kind: 'space', id: SPACE_ID } }] });

function create() {
  const listMentionCandidates = vi.fn<ApiCore['listMentionCandidates']>(() => Promise.resolve(FOUND));
  return { ...createTestApp({ core: { listMentionCandidates } }), listMentionCandidates };
}

const ctxOf = (response: Response) => ({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: response.headers.get('X-Trace-Id') });

describe('[api:mention-candidates-route] the candidates of a mention', () => {
  it('[api:mention-candidates-route] q, kinds and limit reach the core; without them, an empty request', async () => {
    const { app, listMentionCandidates } = create();

    const plain = await app.request(URL(), { headers: BEARER });
    const full = await app.request(URL('?q=minutes%20of%20meeting&kinds=task,doc&limit=20'), { headers: BEARER });
    const onlyDocs = await app.request(URL('?kinds=doc'), { headers: BEARER });

    expect(plain.status).toBe(200);
    expect(MentionCandidatesOutput.parse(await plain.json())).toEqual(FOUND);
    expect(listMentionCandidates.mock.calls).toEqual([
      [ctxOf(plain), {}],
      [ctxOf(full), { q: 'minutes of meeting', kinds: ['task', 'doc'], limit: 20 }],
      [ctxOf(onlyDocs), { kinds: ['doc'] }],
    ]);
  });

  it('[api:mention-candidates-route] a limit above 20 (or 0) and an unknown kind are 422, without calling the core', async () => {
    const { app, listMentionCandidates } = create();
    for (const [query, field] of [
      ['?limit=21', 'limit'],
      ['?limit=0', 'limit'],
      ['?kinds=file', 'kinds'],
      ['?kinds=task,', 'kinds'],
    ] as const) {
      const response = await app.request(URL(query), { headers: BEARER });
      expect(response.status, query).toBe(422);
      expect(ErrorResponse.parse(await response.json()).error.details?.issues?.map((issue) => issue.path)).toEqual([['query', field]]);
    }
    expect(listMentionCandidates).not.toHaveBeenCalled();
    expect((await app.request(URL(), { headers: { Origin: ORIGIN } })).status).toBe(401);
  });
});
