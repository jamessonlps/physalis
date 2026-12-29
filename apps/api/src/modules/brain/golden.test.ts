import { ErrorResponse, GoldenCandidate, GoldenDecisionResponse, ListGoldenReviewOutput, conflict, notFound, validation, type ValidationIssue } from '@physalis/contracts';
import { DomainFailure, type ApiCore } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { ACTOR_ID, BEARER, MCP_TOKEN_TEXT, ORIGIN, OTHER_WORKSPACE_ID, TOKEN, WORKSPACE_ID, createTestApp, jsonInit } from '../../../test-kit/fake-core.ts';

const CANDIDATE_ID = '019a0000-0000-7000-8000-0000000000c1';
const LIST_URL = (workspace: string = WORKSPACE_ID) => `/workspaces/${workspace}/golden-review`;
const DECIDE_URL = (workspace: string = WORKSPACE_ID, candidate: string = CANDIDATE_ID) => `/workspaces/${workspace}/golden-review/${candidate}/decision`;
const KEY = { 'Idempotency-Key': 'decide-1' };
const HEADERS = { ...BEARER, ...KEY };

const CANDIDATE = GoldenCandidate.parse({
  id: CANDIDATE_ID,
  state: 'pending',
  cause: 'search',
  suggestedCause: 'search',
  rating: { reason: 'not_found', note: null },
  conversation: { id: '019a0000-0000-7000-8000-0000000000c2', title: 'Contract deadline' },
  question: { id: '019a0000-0000-7000-8000-0000000000c3', markdown: 'What is the deadline?' },
  answer: { id: '019a0000-0000-7000-8000-0000000000c4', markdown: 'Friday.', status: 'done', citations: [], unsupportedClaims: 1 },
  createdAt: '2026-11-19T15:00:00.000Z',
  decidedAt: null,
  decidedByActorId: null,
  note: null,
});
const ACCEPTED = GoldenDecisionResponse.parse({ candidate: { ...CANDIDATE, state: 'accepted', cause: 'ranking', decidedAt: '2026-11-19T15:05:00.000Z', decidedByActorId: ACTOR_ID, note: 'ok' } });
const PAGE = ListGoldenReviewOutput.parse({ items: [CANDIDATE], nextCursor: null, pendingCount: 1 });

function create(overrides: Partial<ApiCore> = {}) {
  const listGoldenReview = vi.fn<ApiCore['listGoldenReview']>(() => Promise.resolve(PAGE));
  const decideGoldenCandidate = vi.fn<ApiCore['decideGoldenCandidate']>(() => Promise.resolve({ response: ACCEPTED, replayed: false }));
  const { app } = createTestApp({ core: { listGoldenReview, decideGoldenCandidate, ...overrides } });
  return { app, listGoldenReview, decideGoldenCandidate };
}

async function issuesOf(response: Response): Promise<ValidationIssue[]> {
  expect(response.status).toBe(422);
  const { error } = ErrorResponse.parse(await response.json());
  expect(error.code).toBe('validation');
  return error.details?.issues ?? [];
}

const reject = (error: DomainFailure) => () => Promise.reject(error);

describe('[api:golden-routes] routes of the golden set review queue', () => {
  it('[api:golden-routes] the list passes state, cursor and limit to the core; without them, the input goes empty', async () => {
    const { app, listGoldenReview } = create();
    const plain = await app.request(LIST_URL(), { headers: BEARER });
    const filtered = await app.request(`${LIST_URL()}?state=accepted&cursor=abc&limit=10`, { headers: BEARER });
    expect([plain.status, filtered.status]).toEqual([200, 200]);
    expect(ListGoldenReviewOutput.parse(await plain.json())).toEqual(PAGE);
    expect(listGoldenReview.mock.calls.map((call) => call[1])).toEqual([{}, { state: 'accepted', cursor: 'abc', limit: 10 }]);
    expect(listGoldenReview.mock.calls[0]?.[0]).toEqual({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: plain.headers.get('X-Trace-Id') });
  });

  it.each([
    ['limit=0', ['query', 'limit'], 'too_small'],
    ['limit=51', ['query', 'limit'], 'too_big'],
    ['state=approved', ['query', 'state'], 'invalid_value'],
    ['cursor=', ['query', 'cursor'], 'too_small'],
  ])('[api:golden-routes] a query %s gives 422 pointing at the field, without calling the core', async (query, path, code) => {
    const { app, listGoldenReview } = create();
    expect(await issuesOf(await app.request(`${LIST_URL()}?${query}`, { headers: BEARER }))).toEqual([{ path, code }]);
    expect(listGoldenReview).not.toHaveBeenCalled();
  });

  it('[api:golden-routes] deciding passes the id, the body and the key to the core and returns 200 without the replay header', async () => {
    const { app, decideGoldenCandidate } = create();
    const response = await app.request(DECIDE_URL(), jsonInit({ decision: 'accept', cause: 'ranking', note: '  ok  ' }, HEADERS));
    expect(response.status).toBe(200);
    expect(response.headers.get('Idempotency-Replayed')).toBeNull();
    expect(GoldenDecisionResponse.parse(await response.json())).toEqual(ACCEPTED);
    expect(decideGoldenCandidate).toHaveBeenCalledWith(
      { workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: response.headers.get('X-Trace-Id') },
      CANDIDATE_ID,
      { decision: 'accept', cause: 'ranking', note: 'ok' },
      'decide-1',
    );
  });

  it('[api:golden-routes] the repeat returns 200 with Idempotency-Replayed: true', async () => {
    const { app } = create({ decideGoldenCandidate: () => Promise.resolve({ response: ACCEPTED, replayed: true }) });
    const response = await app.request(DECIDE_URL(), jsonInit({ decision: 'reject' }, HEADERS));
    expect(response.status).toBe(200);
    expect(response.headers.get('Idempotency-Replayed')).toBe('true');
  });

  it('[api:golden-routes] an invalid body, a cause on reject, an invalid id and the missing Idempotency-Key give 422 without calling the core', async () => {
    const { app, decideGoldenCandidate } = create();
    expect((await issuesOf(await app.request(DECIDE_URL(), jsonInit({ decision: 'reject', cause: 'search' }, HEADERS)))).map((issue) => issue.path[0])).toEqual(['body']);
    expect((await issuesOf(await app.request(DECIDE_URL(), jsonInit({ decision: 'approve' }, HEADERS)))).map((issue) => issue.path[0])).toEqual(['body']);
    expect((await issuesOf(await app.request(DECIDE_URL(), jsonInit({ decision: 'accept', note: ' ' }, HEADERS)))).map((issue) => issue.path)).toEqual([['body', 'note']]);
    expect((await issuesOf(await app.request(DECIDE_URL(WORKSPACE_ID, 'candidate-1'), jsonInit({ decision: 'accept' }, HEADERS)))).map((issue) => issue.path)).toEqual([['path', 'candidateId']]);
    expect(await issuesOf(await app.request(DECIDE_URL(), jsonInit({ decision: 'accept' }, BEARER)))).toEqual([{ path: ['header', 'idempotency-key'], code: 'invalid_type' }]);
    expect(decideGoldenCandidate).not.toHaveBeenCalled();
  });

  it('[api:golden-routes] 403, 404, 409 and 422 candidate_decided from the core come out with the code, the resource and the reason', async () => {
    const body = () => jsonInit({ decision: 'accept' }, HEADERS);
    const forbidden = await create({ decideGoldenCandidate: reject(new DomainFailure({ kind: 'forbidden' })) }).app.request(DECIDE_URL(), body());
    const missing = await create({ decideGoldenCandidate: reject(new DomainFailure(notFound('golden_candidate'))) }).app.request(DECIDE_URL(), body());
    const reused = await create({ decideGoldenCandidate: reject(new DomainFailure(conflict('idempotency'))) }).app.request(DECIDE_URL(), body());
    const decided = await create({ decideGoldenCandidate: reject(new DomainFailure(validation([{ path: ['candidateId'], code: 'candidate_decided' }]))) }).app.request(DECIDE_URL(), body());
    const listForbidden = await create({ listGoldenReview: reject(new DomainFailure({ kind: 'forbidden' })) }).app.request(LIST_URL(), { headers: BEARER });
    expect([forbidden.status, listForbidden.status]).toEqual([403, 403]);
    expect(missing.status).toBe(404);
    expect(ErrorResponse.parse(await missing.json()).error.details).toEqual({ resource: 'golden_candidate' });
    expect(reused.status).toBe(409);
    expect(ErrorResponse.parse(await reused.json()).error).toMatchObject({ code: 'conflict', details: { reason: 'idempotency' } });
    expect(await issuesOf(decided)).toEqual([{ path: ['candidateId'], code: 'candidate_decided' }]);
  });

  it('[api:golden-routes] the MCP token gets 401; foreign Origin, 403; the cookie with an allowed Origin opens; another workspace is 404 without calling the core', async () => {
    const { app, listGoldenReview, decideGoldenCandidate } = create();
    const mcp = await app.request(DECIDE_URL(), jsonInit({ decision: 'accept' }, { Authorization: `Bearer ${MCP_TOKEN_TEXT}`, ...KEY }));
    const mcpRead = await app.request(LIST_URL(), { headers: { Authorization: `Bearer ${MCP_TOKEN_TEXT}` } });
    const evil = await app.request(DECIDE_URL(), jsonInit({ decision: 'accept' }, { ...HEADERS, Origin: 'http://evil.example' }));
    const cookie = await app.request(DECIDE_URL(), jsonInit({ decision: 'accept' }, { Cookie: `physalis_session=${TOKEN}`, Origin: ORIGIN, ...KEY }));
    expect([mcp.status, mcpRead.status, evil.status, cookie.status]).toEqual([401, 401, 403, 200]);
    expect(decideGoldenCandidate).toHaveBeenCalledTimes(1);
    for (const response of [await app.request(LIST_URL(OTHER_WORKSPACE_ID), { headers: BEARER }), await app.request(DECIDE_URL(OTHER_WORKSPACE_ID), jsonInit({ decision: 'accept' }, HEADERS))]) {
      expect(response.status).toBe(404);
      expect(ErrorResponse.parse(await response.json()).error.details).toEqual({ resource: 'workspace' });
    }
    expect(listGoldenReview).not.toHaveBeenCalled();
  });
});
