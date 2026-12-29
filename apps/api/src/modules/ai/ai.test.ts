import { createAiRuntime, readAiEnv, type SdkName } from '@physalis/ai';
import { conflict, ErrorResponse, forbidden, ListAiPoliciesOutput, ListAiProvidersOutput, notFound, SpaceAiPolicy } from '@physalis/contracts';
import { DomainFailure, type ApiCore } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { ACTOR_ID, BEARER, createTestApp, ORIGIN, WORKSPACE_ID } from '../../../test-kit/fake-core.ts';

const BASE = `/workspaces/${WORKSPACE_ID}`;
const SPACE_ID = '019a0000-0000-7000-8000-000000003001';
const KEY = { 'Idempotency-Key': 'policy-1' };
const JSON_HEADERS = { 'Content-Type': 'application/json', ...BEARER, ...KEY };
const NOW = new Date('2026-11-17T15:00:00.000Z');
const RESETS_AT = '2026-11-18T03:00:00.000Z';
const KEYS = { anthropic: `ant-${crypto.randomUUID()}`, openai: `oai-${crypto.randomUUID()}` };

const EMPTY_USAGE = { day: '2026-11-17', resetsAt: RESETS_AT, budgets: [] };

function create(core: Partial<ApiCore> = {}, ai?: ReturnType<typeof createAiRuntime>) {
  const getAiUsage = vi.fn<ApiCore['getAiUsage']>(() => Promise.resolve(EMPTY_USAGE));
  const getAiPolicies = vi.fn<ApiCore['getAiPolicies']>(() => Promise.resolve({ spaces: [] }));
  const setSpaceAiPolicy = vi.fn<ApiCore['setSpaceAiPolicy']>((_ctx, spaceId, input) =>
    Promise.resolve({ response: SpaceAiPolicy.parse({ spaceId, name: 'Personal', aiPolicy: input.aiPolicy }), replayed: false }),
  );
  return {
    ...createTestApp({ core: { getAiUsage, getAiPolicies, setSpaceAiPolicy, ...core }, clock: { now: () => NOW }, ...(ai === undefined ? {} : { ai }) }),
    getAiUsage,
    getAiPolicies,
    setSpaceAiPolicy,
  };
}

const put = (body: unknown, headers: Record<string, string> = JSON_HEADERS): [string, RequestInit] => [
  `${BASE}/spaces/${SPACE_ID}/ai-policy`,
  { method: 'PUT', headers, body: JSON.stringify(body) },
];

async function errorOf(response: Response) {
  return ErrorResponse.parse(await response.json()).error;
}

describe('[api:ai-providers] GET /ai/providers', () => {
  it('[api:ai-providers] with the fake provider, returns the catalog, the state and the day’s budget at zero with the environment cap', async () => {
    const { app, getAiUsage } = create();

    const response = await app.request(`${BASE}/ai/providers`, { headers: BEARER });

    expect(response.status).toBe(200);
    const { providers } = ListAiProvidersOutput.parse(await response.json());
    expect(providers.map((provider) => [provider.id, provider.kind, provider.unavailable])).toEqual([
      ['fake', 'cloud', null],
      ['fake_local', 'local', null],
    ]);
    expect(providers[0]?.models.map((model) => [model.id, model.purpose])).toEqual([
      ['fake-chat', 'chat'],
      ['fake-embedding', 'embedding'],
    ]);
    expect(providers[0]?.budget).toEqual({ day: '2026-11-17', limitMicros: 5_000_000, spentMicros: 0, reservedMicros: 0, calls: 0, inFlight: 0, maxInFlight: 3, resetsAt: RESETS_AT });
    expect(getAiUsage).toHaveBeenCalledWith({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: response.headers.get('X-Trace-Id') }, { now: NOW });
    expect(JSON.stringify(providers)).not.toMatch(/MicrosPerMTok|maxOutputTokens|verifiedAt/);
  });

  it('[api:ai-providers] the day’s usage goes to the right provider and the others stay at zero with the environment cap', async () => {
    const used = { provider: 'fake_local' as const, day: '2026-11-17', limitMicros: 2_000_000, spentMicros: 420_000, reservedMicros: 100, calls: 12, inFlight: 1, maxInFlight: 3 };
    const { app } = create({ getAiUsage: () => Promise.resolve({ ...EMPTY_USAGE, budgets: [used] }) });

    const { providers } = ListAiProvidersOutput.parse(await (await app.request(`${BASE}/ai/providers`, { headers: BEARER })).json());

    expect(providers[1]?.budget).toEqual({ day: '2026-11-17', limitMicros: 2_000_000, spentMicros: 420_000, reservedMicros: 100, calls: 12, inFlight: 1, maxInFlight: 3, resetsAt: RESETS_AT });
    expect(providers[0]?.budget).toMatchObject({ spentMicros: 0, calls: 0, limitMicros: 5_000_000 });
  });

  it('[api:ai-providers] in `auto` shows the reason for unavailability, without key, without loading the SDK and without network call', async () => {
    const loaded: SdkName[] = [];
    const fetched: string[] = [];
    const runtime = createAiRuntime({
      env: readAiEnv({ ANTHROPIC_API_KEY: KEYS.anthropic, AI_LIMIT_ANTHROPIC_USD: '1', AI_MAX_IN_FLIGHT: '2' }),
      loadModule: (name) => {
        loaded.push(name);
        return Promise.reject(new Error('should not load'));
      },
      fetch: (input) => {
        fetched.push(input instanceof Request ? input.url : input.toString());
        return Promise.reject(new Error('should not be called the network'));
      },
    });
    const { app } = create({}, runtime);

    const response = await app.request(`${BASE}/ai/providers`, { headers: BEARER });
    const body = await response.text();

    expect(response.status).toBe(200);
    const { providers } = ListAiProvidersOutput.parse(JSON.parse(body));
    expect(providers.map((provider) => [provider.id, provider.unavailable])).toEqual([
      ['anthropic', null],
      ['openai', 'missing_key'],
      ['google', 'missing_key'],
      ['ollama', 'missing_url'],
    ]);
    expect(providers[0]?.budget).toMatchObject({ limitMicros: 1_000_000, maxInFlight: 2 });
    expect(body).not.toContain(KEYS.anthropic);
    expect(loaded).toEqual([]);
    expect(fetched).toEqual([]);
  });

  it('[api:ai-providers] without session is 401, and workspace the person is not a member of is 404', async () => {
    const { app } = create();
    expect((await app.request(`${BASE}/ai/providers`)).status).toBe(401);
    const other = await app.request('/workspaces/019a0000-0000-7000-8000-000000009999/ai/providers', { headers: BEARER });
    expect(other.status).toBe(404);
    expect((await errorOf(other)).details).toEqual({ resource: 'workspace' });
  });
});

describe('[api:ai-space-policy] AI policy of the spaces', () => {
  it('[api:ai-space-policy] GET lists the spaces’ policy as the core gave it', async () => {
    const policies = ListAiPoliciesOutput.parse({ spaces: [{ spaceId: SPACE_ID, name: 'Personal', aiPolicy: 'local_only' }] });
    const { app, getAiPolicies } = create({ getAiPolicies: () => Promise.resolve(policies) });

    const response = await app.request(`${BASE}/ai/policies`, { headers: BEARER });

    expect(response.status).toBe(200);
    expect(ListAiPoliciesOutput.parse(await response.json())).toEqual(policies);
    expect(getAiPolicies).not.toHaveBeenCalled();
    expect((await app.request(`${BASE}/ai/policies`)).status).toBe(401);
  });

  it('[api:ai-space-policy] PUT passes the space, the value and the key to the core, and repeats with `Idempotency-Replayed`', async () => {
    const { app, setSpaceAiPolicy } = create();

    const response = await app.request(...put({ aiPolicy: 'local_only' }));

    expect(response.status).toBe(200);
    expect(response.headers.get('Idempotency-Replayed')).toBeNull();
    expect(SpaceAiPolicy.parse(await response.json())).toEqual({ spaceId: SPACE_ID, name: 'Personal', aiPolicy: 'local_only' });
    expect(setSpaceAiPolicy).toHaveBeenCalledWith({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: response.headers.get('X-Trace-Id') }, SPACE_ID, { aiPolicy: 'local_only' }, 'policy-1');

    const replay = create({ setSpaceAiPolicy: (_ctx, spaceId) => Promise.resolve({ response: SpaceAiPolicy.parse({ spaceId, name: 'Personal', aiPolicy: 'local_only' }), replayed: true }) });
    const replayed = await replay.app.request(...put({ aiPolicy: 'local_only' }));
    expect(replayed.status).toBe(200);
    expect(replayed.headers.get('Idempotency-Replayed')).toBe('true');
  });

  it('[api:ai-space-policy] without `Idempotency-Key` or with an invalid body it is 422, without calling the core', async () => {
    const { app, setSpaceAiPolicy } = create();

    const noKey = await app.request(...put({ aiPolicy: 'local_only' }, { 'Content-Type': 'application/json', ...BEARER }));
    expect(noKey.status).toBe(422);
    expect((await errorOf(noKey)).details?.issues?.map((issue) => issue.path.join('.'))).toEqual(['header.idempotency-key']);

    for (const body of [{ aiPolicy: 'everything' }, {}, { aiPolicy: 'allowed', extra: 1 }]) {
      const bad = await app.request(...put(body));
      expect(bad.status).toBe(422);
    }
    expect((await app.request(`${BASE}/spaces/not-a-uuid/ai-policy`, { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify({ aiPolicy: 'allowed' }) })).status).toBe(422);
    expect(setSpaceAiPolicy).not.toHaveBeenCalled();
  });

  it('[api:ai-space-policy] the core errors become HTTP: agent 403, space from outside 404, reused key 409; without session 401', async () => {
    const cases = [
      [new DomainFailure(forbidden()), 403],
      [new DomainFailure(notFound('space')), 404],
      [new DomainFailure(conflict('idempotency')), 409],
    ] as const;
    for (const [failure, status] of cases) {
      const { app } = create({ setSpaceAiPolicy: () => Promise.reject(failure) });
      expect((await app.request(...put({ aiPolicy: 'local_only' }))).status).toBe(status);
    }
    const { app } = create();
    expect((await app.request(...put({ aiPolicy: 'local_only' }, { 'Content-Type': 'application/json', Origin: ORIGIN, ...KEY }))).status).toBe(401);
    const origin = await app.request(...put({ aiPolicy: 'local_only' }, { 'Content-Type': 'application/json', Origin: 'https://outside.test', ...KEY }));
    expect(origin.status).toBe(403);
  });
});
