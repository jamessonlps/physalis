import { it, expect, describe } from 'vitest';
import { GoldenCandidate } from '@physalis/contracts';

import { createApiClient } from '../core/client';
import { toGoldenCandidateItem } from '../mappers/golden';
import { fetchGoldenReviewPage, decideGoldenCandidate } from './golden';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const CANDIDATE_ID = id(1);

const candidate = (patch: Record<string, unknown> = {}) =>
  GoldenCandidate.parse({
    id: CANDIDATE_ID,
    state: 'pending',
    cause: 'ranking',
    suggestedCause: 'ranking',
    rating: { reason: 'wrong_source', note: 'cited the wrong one' },
    conversation: { id: id(2), title: 'How search merges' },
    question: { id: id(3), markdown: 'How does search merge?' },
    answer: {
      id: id(4),
      markdown: 'By the average [1].',
      status: 'done',
      citations: [
        { n: 1, kind: 'task', ref: 'TASK-1', title: 'Fusion', revision: 2, excerpt: 'RRF', where: 'Brain › Search' },
        { n: 2, kind: 'doc', ref: 'Search', title: 'Search', revision: 1, excerpt: 'layers', where: null },
      ],
      unsupportedClaims: 1,
    },
    createdAt: '2026-11-19T15:00:00.000Z',
    decidedAt: null,
    decidedByActorId: null,
    note: null,
    ...patch,
  });

interface Seen {
  url: string;
  method: string;
  key: string | null;
  body: string | undefined;
}

function scripted(...responses: Response[]) {
  const seen: Seen[] = [];
  const api = createApiClient({
    wait: () => Promise.resolve(),
    maxWriteAttempts: 1,
    fetch: (input, init) => {
      seen.push({
        url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        method: init?.method ?? 'GET',
        key: new Headers(init?.headers).get('Idempotency-Key'),
        body: typeof init?.body === 'string' ? init.body : undefined,
      });
      const next = responses.shift();
      return next === undefined ? Promise.reject(new Error('no response')) : Promise.resolve(next);
    },
  });
  return { api, seen };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const apiError = (status: number, code: string, details?: unknown) =>
  json({ error: { code, message: 'server SECRET', traceId: TRACE, ...(details === undefined ? {} : { details }) } }, status);

describe('[web-api:golden-adapter] the golden set queue in the API', () => {

  it('[web-api:golden-adapter] the page goes with the tab, the cursor and the limit, and the response is validated', async () => {
    const page = { items: [candidate()], nextCursor: 'c2', pendingCount: 3 };
    const { api, seen } = scripted(json(page), json(page), json({ items: 'no' }));
    const first = await fetchGoldenReviewPage(api, WS, 'pending', null);
    expect(first.nextCursor).toBe('c2');
    expect(first.pendingCount).toBe(3);
    expect(first.items.map((item) => item.id)).toEqual([CANDIDATE_ID]);
    await fetchGoldenReviewPage(api, WS, 'accepted', 'c1', new AbortController().signal);
    await expect(fetchGoldenReviewPage(api, WS, 'rejected', null)).rejects.toMatchObject({ kind: 'invalid-response' });
    expect(seen.map((request) => [request.method, request.url])).toEqual([
      ['GET', `/api/workspaces/${WS}/golden-review?state=pending&limit=25`],
      ['GET', `/api/workspaces/${WS}/golden-review?state=accepted&cursor=c1&limit=25`],
      ['GET', `/api/workspaces/${WS}/golden-review?state=rejected&limit=25`],
    ]);
  });

  it('[web-api:golden-adapter] decide: POST with the idempotency key and the candidate as it was left', async () => {
    const decided = candidate({ state: 'accepted', cause: 'context', decidedAt: '2026-11-19T15:05:00.000Z', decidedByActorId: id(9), note: 'was missing' });
    const { api, seen } = scripted(json({ candidate: decided }));
    const result = await decideGoldenCandidate(api, WS, CANDIDATE_ID, { decision: 'accept', cause: 'context', note: 'was missing' });
    expect(result).toEqual({ ok: true, candidate: toGoldenCandidateItem(decided) });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ method: 'POST', url: `/api/workspaces/${WS}/golden-review/${CANDIDATE_ID}/decision`, body: JSON.stringify({ decision: 'accept', cause: 'context', note: 'was missing' }) });
    expect(seen[0]?.key).toMatch(/.+/);
  });

  it('[web-api:golden-adapter] already decided, gone and the rest: three failure kinds, without server text', async () => {
    const resultOf = async (response: Response) => decideGoldenCandidate(scripted(response).api, WS, CANDIDATE_ID, { decision: 'reject', note: '' });
    expect(await resultOf(apiError(422, 'validation', { issues: [{ path: ['candidateId'], code: 'candidate_decided' }] }))).toEqual({ ok: false, reason: 'decided' });
    expect(await resultOf(apiError(404, 'not_found', { resource: 'golden_candidate' }))).toEqual({ ok: false, reason: 'not-found' });
    expect(await resultOf(apiError(422, 'validation', { issues: [{ path: ['body', 'note'], code: 'too_big' }] }))).toEqual({ ok: false, reason: 'failed', traceId: TRACE });
    expect(await resultOf(apiError(403, 'forbidden'))).toEqual({ ok: false, reason: 'failed', traceId: TRACE });
    const broken = { read: () => Promise.reject(new Error('x')), write: () => Promise.reject(new Error('it broke')) };
    expect(await decideGoldenCandidate(broken, WS, CANDIDATE_ID, { decision: 'reject', note: '' })).toEqual({ ok: false, reason: 'failed', traceId: null });
  });
});
