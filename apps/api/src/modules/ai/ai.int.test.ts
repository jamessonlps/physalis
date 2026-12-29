import { createAiRuntimeResolver, readAiEnv } from '@physalis/ai';
import { AiAppModelSlots, ErrorResponse, ListAiPoliciesOutput, ListAiProvidersOutput, SpaceAiPolicy } from '@physalis/contracts';
import { createCore, createSecretsKey, SECRETS_KEY_BYTES } from '@physalis/core';
import { openTestDb, seedSynthetic, TEST_USER_PASSWORD, type SeededWorkspace, type TestDb } from '@physalis/testing';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app.ts';
import { createClient, createContractApp, loginOverHttp, type ContractClient } from '../../../test-kit/contract-kit.ts';
import { memoryLogger, movableClock, TEST_AI, TEST_CONFIG } from '../../../test-kit/fake-core.ts';

const clock = movableClock(new Date('2026-11-17T15:00:00.000Z'));

let testDb: TestDb;
let core: ReturnType<typeof createCore>;
let api: ContractClient;
let aurora: SeededWorkspace;
let breeze: SeededWorkspace;

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db);
  const app = createApp({ core, ai: TEST_AI, clock, config: TEST_CONFIG, logger: memoryLogger().logger });
  api = createClient(app, await loginOverHttp(app, 'dev@physalis.local', TEST_USER_PASSWORD));
  [aurora, breeze] = (await seedSynthetic(testDb)).workspaces;
});

afterAll(async () => {
  await testDb.dispose();
});

const base = (workspace: SeededWorkspace) => `/workspaces/${workspace.id}`;
const ctxOf = (workspace: SeededWorkspace) => ({ workspaceId: workspace.id, actorId: workspace.userActorId });

async function errorOf(response: Response) {
  return ErrorResponse.parse(await response.json()).error;
}

describe('[api:ai-routes] the providers and the AI policy over HTTP, against the real core', () => {
  it('[api:ai-routes] the providers come with the day’s budget at zero and, after a reservation, with the spending and the call in flight', async () => {
    const empty = ListAiProvidersOutput.parse(await (await api.get(`${base(aurora)}/ai/providers`)).json());
    expect(empty.providers.map((provider) => provider.id)).toEqual(['fake', 'fake_local']);
    expect(empty.providers[0]?.budget).toEqual({ day: '2026-11-17', limitMicros: 5_000_000, spentMicros: 0, reservedMicros: 0, calls: 0, inFlight: 0, maxInFlight: 3, resetsAt: '2026-11-18T03:00:00.000Z' });

    const reservation = await core.reserveAiCall(
      ctxOf(aurora),
      { callId: randomUUID(), provider: 'fake', providerKind: 'cloud', model: 'fake-chat', feature: 'chat', estimateMicros: 700, scopeSpaceIds: [], limitMicros: 2_000_000, maxInFlight: 4, expiresInSeconds: 120 },
      clock.now(),
    );
    const reserved = ListAiProvidersOutput.parse(await (await api.get(`${base(aurora)}/ai/providers`)).json());
    expect(reserved.providers[0]?.budget).toMatchObject({ limitMicros: 2_000_000, reservedMicros: 700, spentMicros: 0, calls: 1, inFlight: 1, maxInFlight: 4 });
    expect(reserved.providers[1]?.budget).toMatchObject({ reservedMicros: 0, calls: 0, limitMicros: 5_000_000 });

    await core.settleAiCall(ctxOf(aurora), reservation.usageId, { costMicros: 300, inputTokens: 10, outputTokens: 20 }, clock.now());
    const settled = ListAiProvidersOutput.parse(await (await api.get(`${base(aurora)}/ai/providers`)).json());
    expect(settled.providers[0]?.budget).toMatchObject({ reservedMicros: 0, spentMicros: 300, inFlight: 0, calls: 1 });
  });

  it('[api:ai-routes] the budget of one workspace does not appear in the other', async () => {
    const other = ListAiProvidersOutput.parse(await (await api.get(`${base(breeze)}/ai/providers`)).json());
    expect(other.providers[0]?.budget).toMatchObject({ spentMicros: 0, reservedMicros: 0, calls: 0, limitMicros: 5_000_000 });
  });

  it('[api:ai-routes] the policy changes, repeats the stored key, records the activity with before and after and appears in the list', async () => {
    const [spaceId] = aurora.spaceIds;
    const before = ListAiPoliciesOutput.parse(await (await api.get(`${base(aurora)}/ai/policies`)).json());
    expect(before.spaces.map((space) => [space.spaceId, space.aiPolicy])).toEqual([
      [aurora.spaceIds[0], 'allowed'],
      [aurora.spaceIds[1], 'allowed'],
    ]);

    const written = await api.put(`${base(aurora)}/spaces/${spaceId}/ai-policy`, 'policy-1', { aiPolicy: 'local_only' });
    expect(written.status).toBe(200);
    expect(written.headers.get('Idempotency-Replayed')).toBeNull();
    expect(SpaceAiPolicy.parse(await written.json())).toMatchObject({ spaceId, aiPolicy: 'local_only' });
    const replay = await api.put(`${base(aurora)}/spaces/${spaceId}/ai-policy`, 'policy-1', { aiPolicy: 'local_only' });
    expect(replay.status).toBe(200);
    expect(replay.headers.get('Idempotency-Replayed')).toBe('true');

    const entries = await testDb.pool.query<{ before: unknown; after: unknown; item_id: string | null }>(
      "SELECT before, after, item_id FROM activity WHERE workspace_id = $1 AND operation = 'set_space_ai_policy'",
      [aurora.id],
    );
    expect(entries.rows).toEqual([{ item_id: null, before: { spaceId, aiPolicy: 'allowed' }, after: { spaceId, aiPolicy: 'local_only' } }]);

    const after = ListAiPoliciesOutput.parse(await (await api.get(`${base(aurora)}/ai/policies`)).json());
    expect(after.spaces.map((space) => space.aiPolicy)).toEqual(['local_only', 'allowed']);
    const clash = await api.put(`${base(aurora)}/spaces/${spaceId}/ai-policy`, 'policy-1', { aiPolicy: 'allowed' });
    expect(clash.status).toBe(409);
    expect((await errorOf(clash)).details).toEqual({ reason: 'idempotency' });
    expect((await api.put(`${base(aurora)}/spaces/${spaceId}/ai-policy`, undefined, { aiPolicy: 'allowed' })).status).toBe(422);
  });

  it('[api:ai-routes] the space from another workspace is 404 and the other workspace’s policy does not change; unknown workspace is 404', async () => {
    const [foreignSpace] = breeze.spaceIds;
    const refused = await api.put(`${base(aurora)}/spaces/${foreignSpace}/ai-policy`, 'policy-outside', { aiPolicy: 'local_only' });
    expect(refused.status).toBe(404);
    expect((await errorOf(refused)).details).toEqual({ resource: 'space' });
    const row = await testDb.pool.query<{ ai_policy: string }>('SELECT ai_policy FROM spaces WHERE id = $1', [foreignSpace]);
    expect(row.rows).toEqual([{ ai_policy: 'allowed' }]);
    expect((await api.get('/workspaces/019a0000-0000-7000-8000-00000000ffff/ai/providers')).status).toBe(404);
    expect((await api.get('/workspaces/019a0000-0000-7000-8000-00000000ffff/ai/policies')).status).toBe(404);
  });
});

describe('[api:default-model-in-route] the catalog default and the block over HTTP, against the real core', () => {
  it('[api:default-model-in-route] with the Claude key registered in the workspace and nothing chosen, the providers route returns the Haiku with the origin `default` and does not list the Opus', async () => {
    const secured = createCore(testDb.db, { secretsKey: createSecretsKey(randomBytes(SECRETS_KEY_BYTES)) });
    const app = createContractApp(secured, clock, createAiRuntimeResolver({ env: readAiEnv({}) }));
    const client = createClient(app, await loginOverHttp(app, 'dev@physalis.local', TEST_USER_PASSWORD));
    const providers = async () => ListAiProvidersOutput.parse(await (await client.get(`${base(breeze)}/ai/providers`)).json());

    expect((await providers()).appModels.cloud).toEqual({ ref: null, source: null });

    const saved = await client.put(`${base(breeze)}/ai/providers/anthropic/credential`, randomUUID(), { secret: `key-${randomUUID()}` });
    expect(saved.status).toBe(200);

    const output = await providers();
    expect(output.appModels).toEqual({ cloud: { ref: { provider: 'anthropic', model: 'claude-haiku-5-5' }, source: 'default' }, local: { ref: null, source: null } });
    const anthropic = output.providers.find((provider) => provider.id === 'anthropic');
    expect(anthropic?.unavailable).toBeNull();
    expect(anthropic?.models.map((model) => model.id)).toEqual(['claude-haiku-5-5', 'claude-sonnet-5-5']);

    const opus = await client.put(`${base(breeze)}/ai/app-models`, randomUUID(), { cloud: { provider: 'anthropic', model: 'claude-opus-5-5' }, local: null });
    expect(opus.status).toBe(422);
    expect((await errorOf(opus)).details?.issues).toEqual([{ path: ['body', 'cloud'], code: 'model_not_available' }]);
    const reset = await client.put(`${base(breeze)}/ai/app-models`, randomUUID(), { cloud: null, local: null });
    expect(AiAppModelSlots.parse(await reset.json()).cloud).toEqual({ ref: { provider: 'anthropic', model: 'claude-haiku-5-5' }, source: 'default' });
    expect((await providers()).appModels.cloud.source).toBe('default');
  });
});
