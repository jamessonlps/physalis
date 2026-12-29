import { randomUUID } from 'node:crypto';
import { createAiRuntimeResolver, createFakeProvider, loadSdkModule, readAiEnv, type LoadModule } from '@physalis/ai';
import {
  DEFAULT_BRAIN_ABILITIES,
  AiAppModelSlots,
  AiCredentialOutput,
  ErrorResponse,
  forbidden,
  ListAiProvidersOutput,
  SpaceId,
  validation,
  type AiListContext,
  type AiTaskContext,
  type AiWorkspaceConfig,
} from '@physalis/contracts';
import { DomainFailure, SecretsUnavailableError, type ApiCore } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { BEARER, createTestApp, ORIGIN, WORKSPACE_ID } from '../../../test-kit/fake-core.ts';

const BASE = `/workspaces/${WORKSPACE_ID}`;
const SECRET = `key-${randomUUID()}`;
const ENV_KEY = `environment-${randomUUID()}`;
const SET_AT = '2026-11-21T12:00:00.000Z';
const NOW = new Date('2026-11-21T12:00:00.000Z');
const USAGE = { day: '2026-11-21', resetsAt: '2026-11-22T03:00:00.000Z', budgets: [] };
const KEY = () => ({ 'Idempotency-Key': randomUUID() });
const JSON_HEADERS = { 'Content-Type': 'application/json', ...BEARER };

const autoEnv = readAiEnv({ OPENAI_API_KEY: ENV_KEY, AI_APP_MODEL: 'openai/gpt-6-luna' });

function config(overrides: Partial<AiWorkspaceConfig> = {}): AiWorkspaceConfig {
  return { workspaceId: WORKSPACE_ID, revision: 1, secretsKey: 'configured', credentials: {}, appModels: { cloud: null, local: null }, brainAbilities: DEFAULT_BRAIN_ABILITIES, ...overrides };
}

const secret = (value: string) => ({ reveal: () => value, toJSON: () => '[secret]' });

function echoingFetch(sent: string[]): typeof fetch {
  return (_input, init) => {
    const headers = new Headers(init?.headers);
    const key = headers.get('x-api-key') ?? headers.get('authorization') ?? '';
    sent.push(key);
    return Promise.resolve(new Response(JSON.stringify({ error: { message: `Invalid API key: ${key}`, type: 'authentication_error' } }), { status: 401, headers: { 'content-type': 'application/json' } }));
  };
}

function create(core: Partial<ApiCore> = {}, options: { readonly sent?: string[] } = {}) {
  const ai = createAiRuntimeResolver({ env: autoEnv, loadModule: loadSdkModule, fetch: echoingFetch(options.sent ?? []) });
  const setAiCredential = vi.fn<ApiCore['setAiCredential']>((_ctx, provider) => Promise.resolve({ response: { provider: AiCredentialOutput.shape.provider.parse(provider), setAt: SET_AT }, replayed: false }));
  const removeAiCredential = vi.fn<ApiCore['removeAiCredential']>((_ctx, provider) => Promise.resolve({ response: { provider: AiCredentialOutput.shape.provider.parse(provider), setAt: null }, replayed: true }));
  const setAiAppModels = vi.fn<ApiCore['setAiAppModels']>((_ctx, input) => Promise.resolve({ response: input, replayed: false }));
  const app = createTestApp({ core: { setAiCredential, removeAiCredential, setAiAppModels, getAiUsage: () => Promise.resolve(USAGE), ...core }, clock: { now: () => NOW }, ai });
  return { ...app, setAiCredential, removeAiCredential, setAiAppModels };
}

const putCredential = (provider: string, body: unknown, headers: Record<string, string> = { ...JSON_HEADERS, ...KEY() }): [string, RequestInit] => [
  `${BASE}/ai/providers/${provider}/credential`,
  { method: 'PUT', headers, body: JSON.stringify(body) },
];
const deleteCredential = (provider: string, headers: Record<string, string> = { ...BEARER, ...KEY() }): [string, RequestInit] => [
  `${BASE}/ai/providers/${provider}/credential`,
  { method: 'DELETE', headers },
];
const putModels = (body: unknown, headers: Record<string, string> = { ...JSON_HEADERS, ...KEY() }): [string, RequestInit] => [
  `${BASE}/ai/app-models`,
  { method: 'PUT', headers, body: JSON.stringify(body) },
];

async function errorOf(response: Response) {
  return ErrorResponse.parse(await response.json()).error;
}

describe('[api:ai-config-routes] key registration, removal and the action models', () => {
  it('[api:ai-config-routes] registering answers the state (workspace origin) with the secret and the idempotency key going to the core; removing goes back to the environment or stays `missing`', async () => {
    const { app, setAiCredential, removeAiCredential } = create();

    const saved = await app.request(...putCredential('anthropic', { secret: SECRET }, { ...JSON_HEADERS, 'Idempotency-Key': 'registration-1' }));
    expect(saved.status).toBe(200);
    expect(AiCredentialOutput.parse(await saved.json())).toEqual({ provider: 'anthropic', credential: { kind: 'key', state: 'configured', source: 'workspace', setAt: SET_AT } });
    expect(setAiCredential).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: WORKSPACE_ID }), 'anthropic', { secret: SECRET }, 'registration-1');

    const toEnvironment = await app.request(...deleteCredential('openai'));
    expect(toEnvironment.status).toBe(200);
    expect(toEnvironment.headers.get('Idempotency-Replayed')).toBe('true');
    expect(AiCredentialOutput.parse(await toEnvironment.json()).credential).toEqual({ kind: 'key', state: 'configured', source: 'environment', setAt: null });
    expect(AiCredentialOutput.parse(await (await app.request(...deleteCredential('ollama'))).json()).credential).toEqual({ kind: 'url', state: 'missing', source: null, setAt: null });
    expect(removeAiCredential).toHaveBeenCalledTimes(2);
  });

  it('[api:ai-config-routes] choosing the models returns both uses with the origin; null goes back to the environment’s', async () => {
    const { app, setAiAppModels } = create();

    const response = await app.request(...putModels({ cloud: { provider: 'anthropic', model: 'claude-haiku-5-5' }, local: null }));

    expect(response.status).toBe(200);
    expect(AiAppModelSlots.parse(await response.json())).toEqual({
      cloud: { ref: { provider: 'anthropic', model: 'claude-haiku-5-5' }, source: 'workspace' },
      local: { ref: null, source: null },
    });
    expect(setAiAppModels).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: WORKSPACE_ID }), { cloud: { provider: 'anthropic', model: 'claude-haiku-5-5' }, local: null }, expect.any(String));
    const back = await app.request(...putModels({ cloud: null, local: null }));
    expect(AiAppModelSlots.parse(await back.json()).cloud).toEqual({ ref: { provider: 'openai', model: 'gpt-6-luna' }, source: 'environment' });
  });

  it('[api:ai-config-routes] repeating a request already made answers with `Idempotency-Replayed: true`', async () => {
    const { app } = create({
      setAiCredential: () => Promise.resolve({ response: { provider: 'openai', setAt: SET_AT }, replayed: true }),
      setAiAppModels: (_ctx, input) => Promise.resolve({ response: input, replayed: true }),
    });

    for (const request of [putCredential('openai', { secret: SECRET }), putModels({ cloud: null, local: null })]) {
      const response = await app.request(...request);
      expect(response.status).toBe(200);
      expect(response.headers.get('Idempotency-Replayed')).toBe('true');
    }
    expect((await create().app.request(...putCredential('openai', { secret: SECRET }))).headers.get('Idempotency-Replayed')).toBeNull();
    const fresh = create({ removeAiCredential: () => Promise.resolve({ response: { provider: 'openai', setAt: null }, replayed: false }) });
    expect((await fresh.app.request(...deleteCredential('openai'))).headers.get('Idempotency-Replayed')).toBeNull();
  });

  it('[api:ai-config-routes] the three routes: 401 without session and 403 for agent (the core’s refusal)', async () => {
    const refuse = () => Promise.reject(new DomainFailure(forbidden()));
    const { app } = create({ setAiCredential: refuse, removeAiCredential: refuse, setAiAppModels: refuse });
    const body = { cloud: null, local: null };

    const anonymous = () => ({ Origin: ORIGIN, ...KEY() });
    for (const request of [putCredential('openai', { secret: SECRET }, { 'Content-Type': 'application/json', ...anonymous() }), deleteCredential('openai', anonymous()), putModels(body, { 'Content-Type': 'application/json', ...anonymous() })]) {
      expect((await app.request(...request)).status).toBe(401);
    }
    for (const request of [putCredential('openai', { secret: SECRET }), deleteCredential('openai'), putModels(body)]) {
      const response = await app.request(...request);
      expect(response.status).toBe(403);
      expect((await errorOf(response)).code).toBe('forbidden');
    }
  });

  it('[api:ai-config-routes] without the secrets key, registering gives 503 `secrets_unavailable`; removing and choosing models keep working', async () => {
    const { app } = create({ setAiCredential: () => Promise.reject(new SecretsUnavailableError()) });

    const response = await app.request(...putCredential('openai', { secret: SECRET }));

    expect(response.status).toBe(503);
    expect(await errorOf(response)).toMatchObject({ code: 'unavailable', details: { issues: [{ path: ['SECRETS_KEY'], code: 'secrets_unavailable' }] } });
    expect((await app.request(...deleteCredential('openai'))).status).toBe(200);
    expect((await app.request(...putModels({ cloud: null, local: null }))).status).toBe(200);
  });

  it('[api:ai-config-routes] model outside the catalog, of the wrong purpose, of the wrong type or of another mode gives 422 `model_not_available` on the use path, without reaching the core', async () => {
    const { app, setAiAppModels } = create();
    const refused = [
      [{ cloud: { provider: 'anthropic', model: 'does-not-exist' }, local: null }, [['body', 'cloud']]],
      [{ cloud: { provider: 'openai', model: 'text-embedding-3-small' }, local: null }, [['body', 'cloud']]],
      [{ cloud: null, local: { provider: 'anthropic', model: 'claude-haiku-5-5' } }, [['body', 'local']]],
      [{ cloud: { provider: 'fake', model: 'fake-chat' }, local: { provider: 'fake_local', model: 'fake-local-chat' } }, [['body', 'cloud'], ['body', 'local']]],
    ] as const;

    for (const [body, paths] of refused) {
      const response = await app.request(...putModels(body));
      expect(response.status).toBe(422);
      expect((await errorOf(response)).details?.issues).toEqual(paths.map((path) => ({ path, code: 'model_not_available' })));
    }
    expect((await app.request(...putModels({ cloud: { provider: 'other', model: 'x' }, local: null }))).status).toBe(422);
    expect((await app.request(...putCredential('unknown', { secret: SECRET }))).status).toBe(422);
    expect(setAiAppModels).not.toHaveBeenCalled();
  });
});

describe('the catalog default and the block on the AI routes', () => {
  it('[ai:haiku-default] with the Claude key in the workspace and nothing chosen, GET /ai/providers returns the Haiku with the origin `default` and does not list the Opus', async () => {
    const loaded = config({ credentials: { anthropic: { state: 'ok', secret: secret(SECRET), setAt: SET_AT } } });
    const ai = createAiRuntimeResolver({ env: readAiEnv({}), loadModule: loadSdkModule, fetch: echoingFetch([]) });
    const { app } = createTestApp({ core: { loadAiConfig: () => Promise.resolve(loaded), getAiUsage: () => Promise.resolve(USAGE) }, clock: { now: () => NOW }, ai });

    const output = ListAiProvidersOutput.parse(await (await app.request(`${BASE}/ai/providers`, { headers: BEARER })).json());

    expect(output.appModels).toEqual({ cloud: { ref: { provider: 'anthropic', model: 'claude-haiku-5-5' }, source: 'default' }, local: { ref: null, source: null } });
    expect(output.providers.find((provider) => provider.id === 'anthropic')?.models.map((model) => model.id)).toEqual(['claude-haiku-5-5', 'claude-sonnet-5-5']);
  });

  it('[ai:opus-blocked] writing the Opus, or a retired model, in the action models gives 422 `model_not_available`, without reaching the core', async () => {
    const { app, setAiAppModels } = create();
    for (const cloud of [{ provider: 'anthropic', model: 'claude-opus-5-5' }, { provider: 'openai', model: 'gpt-6.1-sol' }, { provider: 'openai', model: 'gpt-6-astra' }]) {
      const response = await app.request(...putModels({ cloud, local: null }));
      expect(response.status).toBe(422);
      expect((await errorOf(response)).details?.issues).toEqual([{ path: ['body', 'cloud'], code: 'model_not_available' }]);
    }
    expect(setAiAppModels).not.toHaveBeenCalled();
  });

  it('[ai:haiku-default] going back to the default (null) answers the origin that applies now: the environment, or the catalog default through the workspace keys', async () => {
    const { app } = create();
    expect(AiAppModelSlots.parse(await (await app.request(...putModels({ cloud: null, local: null }))).json()).cloud).toEqual({ ref: { provider: 'openai', model: 'gpt-6-luna' }, source: 'environment' });

    const loaded = config({ credentials: { anthropic: { state: 'ok', secret: secret(SECRET), setAt: SET_AT } } });
    const ai = createAiRuntimeResolver({ env: readAiEnv({}), loadModule: loadSdkModule, fetch: echoingFetch([]) });
    const setAiAppModels = vi.fn<ApiCore['setAiAppModels']>((_ctx, input) => Promise.resolve({ response: input, replayed: false }));
    const plain = createTestApp({ core: { loadAiConfig: () => Promise.resolve(loaded), setAiAppModels }, clock: { now: () => NOW }, ai });
    const response = await plain.app.request(...putModels({ cloud: null, local: null }));
    expect(AiAppModelSlots.parse(await response.json()).cloud).toEqual({ ref: { provider: 'anthropic', model: 'claude-haiku-5-5' }, source: 'default' });
  });
});

describe('[api:key-never-returned] the registered key never leaves the API', () => {
  it('[api:key-never-returned] the 200, 422 and 503 responses of the new routes and the captured logs do not contain the key', async () => {
    const failures = [
      () => Promise.reject(new DomainFailure(validation([{ path: ['secret'], code: 'invalid_key' }]))),
      () => Promise.reject(new SecretsUnavailableError()),
      () => Promise.reject(new Error(`database refused ${SECRET}`)),
    ];
    const texts: string[] = [];
    const statuses: number[] = [];
    for (const failure of [undefined, ...failures]) {
      const { app, logs } = create(failure === undefined ? {} : { setAiCredential: failure });
      const response = await app.request(...putCredential('google', { secret: SECRET }));
      statuses.push(response.status);
      texts.push(await response.text(), JSON.stringify([...response.headers]), logs.text());
    }
    const { app, logs } = create();
    const tooLong = await app.request(...putCredential('google', { secret: `${SECRET} ${'x'.repeat(2048)}` }));
    statuses.push(tooLong.status);
    texts.push(await tooLong.text(), logs.text());

    expect(statuses).toEqual([200, 422, 503, 500, 422]);
    for (const text of texts) {
      expect(text).not.toContain(SECRET);
      expect(text).not.toContain(SECRET.slice(-12));
    }
  });

  it('[api:key-never-returned] GET /ai/providers shows the state, the origin and the reason `unreadable_key`, never the workspace key nor the environment one', async () => {
    const loaded = config({
      secretsKey: 'missing',
      credentials: { anthropic: { state: 'ok', secret: secret(SECRET), setAt: SET_AT }, google: { state: 'unreadable', setAt: SET_AT } },
      appModels: { cloud: { provider: 'anthropic', model: 'claude-haiku-5-5' }, local: null },
    });
    const { app } = create({ loadAiConfig: () => Promise.resolve(loaded) });

    const response = await app.request(`${BASE}/ai/providers`, { headers: BEARER });
    const text = await response.text();

    expect(response.status).toBe(200);
    const output = ListAiProvidersOutput.parse(JSON.parse(text));
    expect(output.providers.map((provider) => [provider.id, provider.unavailable, provider.credential?.state, provider.credential?.source])).toEqual([
      ['anthropic', null, 'configured', 'workspace'],
      ['openai', null, 'configured', 'environment'],
      ['google', 'unreadable_key', 'unreadable', 'workspace'],
      ['ollama', 'missing_url', 'missing', null],
    ]);
    expect(output.providers[3]?.credential).toEqual({ kind: 'url', state: 'missing', source: null, setAt: null });
    expect(output).toMatchObject({ mode: 'auto', secretsKey: 'missing', appModels: { cloud: { ref: { provider: 'anthropic', model: 'claude-haiku-5-5' }, source: 'workspace' } } });
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain(ENV_KEY);
  });

  it('[api:key-never-returned] with the fake provider, the providers have no credential and the mode is `fake`', async () => {
    const { app } = createTestApp({ core: { getAiUsage: () => Promise.resolve(USAGE) }, clock: { now: () => NOW } });

    const output = ListAiProvidersOutput.parse(await (await app.request(`${BASE}/ai/providers`, { headers: BEARER })).json());

    expect(output.providers.map((provider) => provider.credential)).toEqual([null, null]);
    expect(output).toMatchObject({ mode: 'fake', secretsKey: 'missing', appModels: { cloud: { source: 'environment' }, local: { source: 'environment' } } });
  });
});

describe('[ai:workspace-runtime] the routes that call a model use the request runtime', () => {
  const taskContext: AiTaskContext = {
    spaceId: SpaceId.parse(randomUUID()),
    localOnly: false,
    title: 'Title',
    taskType: 'task',
    description: '',
    parentTitle: null,
    subtasks: [],
    checklist: [],
    comments: [],
    counts: { subtasks: 0, checklist: 0, comments: 0 },
  };
  const budget: Partial<ApiCore> = {
    getTaskAiContext: () => Promise.resolve(taskContext),
    reserveAiCall: (_ctx, input) => Promise.resolve({ usageId: input.callId, provider: input.provider, day: '2026-11-21', reservedMicros: input.estimateMicros, expiresAt: '2026-11-21T12:03:00.000Z' }),
    releaseAiCall: (_ctx, usageId) => Promise.resolve({ usageId, state: 'released' }),
  };
  const describeTask = (app: ReturnType<typeof create>['app']) =>
    app.request(`${BASE}/tasks/TASK-1/ai/description`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({}) });

  it('[ai:workspace-runtime] the AI action goes with the workspace’s model and key; the unreadable key leaves the action without a configured model', async () => {
    const keys: unknown[] = [];
    const reserved: Array<{ provider: string; model: string }> = [];
    const loadModule: LoadModule = (name) =>
      name === '@ai-sdk/anthropic'
        ? Promise.resolve({
            createAnthropic: (options: { apiKey?: string }) => {
              keys.push(options.apiKey);
              return createFakeProvider({ kind: 'cloud' });
            },
          })
        : loadSdkModule(name);
    const ai = createAiRuntimeResolver({ env: autoEnv, loadModule });
    const chosen = config({ credentials: { anthropic: { state: 'ok', secret: secret(SECRET), setAt: SET_AT } }, appModels: { cloud: { provider: 'anthropic', model: 'claude-haiku-5-5' }, local: null } });
    const core: Partial<ApiCore> = {
      ...budget,
      reserveAiCall: (ctx, input) => {
        reserved.push({ provider: input.provider, model: input.model });
        return budget.reserveAiCall?.(ctx, input, NOW) ?? Promise.reject(new Error('no budget'));
      },
      settleAiCall: (_ctx, usageId) => Promise.resolve({ usageId, state: 'settled', chargedMicros: 0 }),
      loadAiConfig: () => Promise.resolve(chosen),
    };
    const { app, logs } = createTestApp({ core, clock: { now: () => NOW }, ai });

    await describeTask(app);

    expect(reserved).toEqual([{ provider: 'anthropic', model: 'claude-haiku-5-5' }]);
    expect(keys).toEqual([SECRET]);
    expect(logs.text()).not.toContain(SECRET);

    const unreadable = create({ ...budget, loadAiConfig: () => Promise.resolve(config({ revision: 2, credentials: { openai: { state: 'unreadable', setAt: SET_AT } } })) });
    const refused = await describeTask(unreadable.app);
    expect(refused.status).toBe(502);
    expect(await errorOf(refused)).toMatchObject({ details: { aiFailure: 'not_configured' } });
  });

  it('[ai:workspace-runtime] the subtasks and the filter also read the request configuration: the environment model with the unreadable workspace key stays without a configured model', async () => {
    const loadAiConfig = vi.fn<ApiCore['loadAiConfig']>(() => Promise.resolve(config({ revision: 4, credentials: { openai: { state: 'unreadable', setAt: SET_AT } } })));
    const listContext: AiListContext = { spaceId: taskContext.spaceId, localOnly: false, fields: [], statuses: [], people: [], tags: [] };
    const { app } = create({ ...budget, getListAiContext: () => Promise.resolve(listContext), loadAiConfig });

    const subtasks = await app.request(`${BASE}/tasks/TASK-1/ai/subtasks`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({}) });
    const filter = await app.request(`${BASE}/lists/${randomUUID()}/ai/filter`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ phrase: 'urgent', today: '2026-11-21' }) });

    for (const response of [subtasks, filter]) {
      expect(response.status).toBe(502);
      expect(await errorOf(response)).toMatchObject({ details: { aiFailure: 'not_configured' } });
    }
    expect(loadAiConfig).toHaveBeenCalledTimes(2);

    const reserved: string[] = [];
    const fakeCore: Partial<ApiCore> = {
      ...budget,
      getListAiContext: () => Promise.resolve(listContext),
      reserveAiCall: (ctx, input) => {
        reserved.push(`${input.provider}/${input.model}`);
        return budget.reserveAiCall?.(ctx, input, NOW) ?? Promise.reject(new Error('no budget'));
      },
      settleAiCall: (_ctx, usageId) => Promise.resolve({ usageId, state: 'settled', chargedMicros: 0 }),
    };
    const fake = createTestApp({ core: fakeCore, clock: { now: () => NOW } });
    await fake.app.request(`${BASE}/tasks/TASK-1/ai/subtasks`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({}) });
    await fake.app.request(`${BASE}/lists/${randomUUID()}/ai/filter`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ phrase: 'urgent', today: '2026-11-21' }) });
    expect(reserved).toEqual(['fake/fake-chat', 'fake/fake-chat']);
  });

  it('[ai:workspace-runtime] the chat refuses the provider with the unreadable workspace key, without falling back to the environment one', async () => {
    const { app } = create({ loadAiConfig: () => Promise.resolve(config({ revision: 3, credentials: { openai: { state: 'unreadable', setAt: SET_AT } } })) });

    const response = await app.request(`${BASE}/chat/messages`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ messageId: randomUUID(), text: 'Oi', context: [], provider: 'openai', model: 'gpt-6-luna' }),
    });

    expect(response.status).toBe(422);
    expect(await errorOf(response)).toMatchObject({ details: { issues: [{ path: ['provider'], code: 'provider_unavailable' }] } });
  });

  it('[api:ai-config-routes] providers endpoint returns model descriptions in the user profile locale', async () => {
    const { app } = create({ loadAiConfig: () => Promise.resolve(config()) });
    const response = await app.request(`${BASE}/ai/providers`, { headers: BEARER });
    expect(response.status).toBe(200);
    const body = ListAiProvidersOutput.parse(await response.json());
    expect(body.providers.find((provider) => provider.id === 'openai')?.models.find((model) => model.id === 'gpt-6-luna')?.description).toBe('Cheapest, for simple tasks');
  });
});
