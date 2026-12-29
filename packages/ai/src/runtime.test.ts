import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { DEFAULT_BRAIN_ABILITIES, type AiWorkspaceConfig, type RevealableSecret } from '@physalis/contracts';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AiCallError } from './errors.ts';
import { readAiEnv } from './env.ts';
import { createAiRuntime, createAiRuntimeResolver, dropEmptySdkEnv, loadSdkModule, type AiRuntime, type SdkName } from './runtime.ts';
import { SDK_ENV_NAMES } from './sdk-env.ts';

const KEY = 'random-key-3b9e17a0';

function spyLoader() {
  const loaded: SdkName[] = [];
  return {
    loaded,
    loadModule: (name: SdkName) => {
      loaded.push(name);
      return loadSdkModule(name);
    },
  };
}

const prompt = [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'oi' }] }];

function recordingFetch(urls: string[]): typeof fetch {
  return (input) => {
    urls.push(input instanceof Request ? input.url : input.toString());
    return Promise.resolve(new Response('{}', { status: 401, headers: { 'content-type': 'application/json' } }));
  };
}

beforeEach(() => {
  for (const name of SDK_ENV_NAMES) vi.stubEnv(name, undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('provider registry', () => {
  it('[ai:sdk-on-demand] with `fake` the registry has the cloud fake and the local one, available, and nothing from the SDK is loaded', async () => {
    const spy = spyLoader();
    const runtime = createAiRuntime({ env: readAiEnv({ AI_PROVIDER: 'fake' }), loadModule: spy.loadModule });

    expect(runtime.mode).toBe('fake');
    expect(runtime.providers.map((entry) => [entry.id, entry.kind, entry.unavailable])).toEqual([
      ['fake', 'cloud', null],
      ['fake_local', 'local', null],
    ]);
    expect(runtime.provider('fake')?.models.map((model) => model.id)).toEqual(['fake-chat', 'fake-embedding']);
    expect(runtime.provider('anthropic')).toBeUndefined();
    expect(runtime.limits).toEqual({ maxInFlight: 3, maxSteps: 8, callTimeoutSeconds: 120 });
    expect(runtime.provider('fake')?.limitMicros).toBe(5_000_000);

    const model = await runtime.provider('fake_local')?.languageModel('fake-local-chat');
    expect((await model?.doGenerate({ prompt }))?.content).toHaveLength(1);
    const embedder = await runtime.provider('fake')?.embeddingModel('fake-embedding');
    expect((await embedder?.doEmbed({ values: ['a'] }))?.embeddings).toHaveLength(1);
    expect(spy.loaded).toEqual([]);
  });

  it('[ai:sdk-on-demand] with `auto` the four real ones appear, unavailable without the key or the address, and listing does not load the SDK', async () => {
    const spy = spyLoader();
    const runtime = createAiRuntime({
      env: readAiEnv({ ANTHROPIC_API_KEY: KEY, AI_LIMIT_OPENAI_USD: '1.5', AI_MAX_IN_FLIGHT: '2' }),
      loadModule: spy.loadModule,
    });

    expect(runtime.providers.map((entry) => [entry.id, entry.kind, entry.unavailable])).toEqual([
      ['anthropic', 'cloud', null],
      ['openai', 'cloud', 'missing_key'],
      ['google', 'cloud', 'missing_key'],
      ['ollama', 'local', 'missing_url'],
    ]);
    expect(runtime.provider('openai')?.limitMicros).toBe(1_500_000);
    expect(runtime.limits.maxInFlight).toBe(2);
    expect(JSON.stringify(runtime.providers)).toContain('claude-sonnet-5-5');
    expect(spy.loaded).toEqual([]);

    await expect(runtime.provider('openai')?.languageModel('gpt-6-luna')).rejects.toMatchObject({ code: 'provider_unavailable' });
    await expect(runtime.provider('ollama')?.embeddingModel('bge-m3')).rejects.toBeInstanceOf(AiCallError);
    expect(spy.loaded).toEqual([]);
  });

  it('[ai:sdk-on-demand] the loader is only called on the first call of each provider, and only once', async () => {
    const spy = spyLoader();
    const runtime = createAiRuntime({
      env: readAiEnv({ ANTHROPIC_API_KEY: KEY, OPENAI_API_KEY: `${KEY}-o`, GOOGLE_GENERATIVE_AI_API_KEY: `${KEY}-g`, OLLAMA_BASE_URL: 'http://127.0.0.1:11434/' }),
      loadModule: spy.loadModule,
    });

    const anthropic = runtime.provider('anthropic');
    expect((await anthropic?.languageModel('claude-sonnet-5-5'))?.specificationVersion).toBe('v4');
    await anthropic?.languageModel('claude-haiku-5-5');
    await Promise.all([anthropic?.languageModel('claude-opus-5-5'), anthropic?.languageModel('claude-opus-5-5')]);
    expect(spy.loaded).toEqual(['@ai-sdk/anthropic']);

    const openai = runtime.provider('openai');
    await openai?.languageModel('gpt-6-luna');
    expect((await openai?.embeddingModel('text-embedding-3-small'))?.specificationVersion).toBe('v4');
    expect(spy.loaded).toEqual(['@ai-sdk/anthropic', '@ai-sdk/openai']);

    await runtime.provider('google')?.embeddingModel('gemini-embedding-2');
    await runtime.provider('ollama')?.languageModel('gemma4');
    expect(spy.loaded).toEqual(['@ai-sdk/anthropic', '@ai-sdk/openai', '@ai-sdk/google', '@ai-sdk/openai-compatible']);

    const sdk = await runtime.loadSdk();
    expect(typeof sdk.generateText).toBe('function');
    expect(spy.loaded.at(-1)).toBe('ai');
  });

  it('[ai:sdk-on-demand] Ollama uses the environment address without a repeated slash, and a package without the provider function fails without bringing the registry down', async () => {
    const urls: string[] = [];
    const runtime = createAiRuntime({
      env: readAiEnv({ OLLAMA_BASE_URL: 'http://127.0.0.1:11434/' }),
      loadModule: loadSdkModule,
      fetch: recordingFetch(urls),
    });
    const model = await runtime.provider('ollama')?.languageModel('gemma4');
    await expect(model?.doGenerate({ prompt })).rejects.toBeDefined();
    expect(urls).toEqual(['http://127.0.0.1:11434/v1/chat/completions']);

    const broken = createAiRuntime({ env: readAiEnv({ GOOGLE_GENERATIVE_AI_API_KEY: KEY }), loadModule: () => Promise.resolve({}) });
    await expect(broken.provider('google')?.languageModel('gemini-4-neon')).rejects.toBeDefined();
    expect(broken.providers).toHaveLength(4);
    await expect(createAiRuntime({ env: readAiEnv({}), loadModule: () => Promise.resolve({}) }).loadSdk()).rejects.toBeDefined();
  });

  it('[ai:sdk-on-demand] the real loader finds the five SDK packages', async () => {
    const names: SdkName[] = ['ai', '@ai-sdk/anthropic', '@ai-sdk/openai', '@ai-sdk/google', '@ai-sdk/openai-compatible'];
    const modules = await Promise.all(names.map((name) => loadSdkModule(name)));
    for (const loaded of modules) expect(typeof loaded).toBe('object');
  });

  it('[ai:sdk-on-demand] no static `import` of the SDK outside tests: only `import type`', () => {
    const files = readdirSync(import.meta.dirname).filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'));
    expect(files.length).toBeGreaterThan(5);
    for (const file of files) {
      const source = readFileSync(join(import.meta.dirname, file), 'utf8');
      const staticImports = [...source.matchAll(/^\s*(import|export)\s+(?!type\b)[^;]*?from\s+['"](ai|@ai-sdk\/[a-z-]+)['"]/gm)];
      expect(staticImports.map((match) => match[0]), file).toEqual([]);
    }
  });
});

function sdkDistSources(packageDir: string): string[] {
  const dist = join(import.meta.dirname, '..', 'node_modules', packageDir, 'dist');
  return readdirSync(dist, { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.js'))
    .map((name) => readFileSync(join(dist, name), 'utf8'));
}

const SDK_PACKAGES = ['@ai-sdk/anthropic', '@ai-sdk/openai', '@ai-sdk/google', '@ai-sdk/openai-compatible', 'ai'];

describe('the SDK does not read process.env', () => {
  const callUrls = async (runtime: ReturnType<typeof createAiRuntime>, urls: string[]): Promise<void> => {
    for (const [provider, model] of [
      ['anthropic', 'claude-sonnet-5-5'],
      ['openai', 'gpt-6-luna'],
      ['google', 'gemini-4-neon'],
    ] as const) {
      const language = await runtime.provider(provider)?.languageModel(model);
      await expect(language?.doGenerate({ prompt })).rejects.toBeDefined();
    }
    expect(urls).toHaveLength(3);
  };
  const KEYS = {
    ANTHROPIC_API_KEY: `${KEY}-a`,
    OPENAI_API_KEY: `${KEY}-o`,
    GOOGLE_GENERATIVE_AI_API_KEY: `${KEY}-g`,
  };

  it.each([
    ['empty', ''],
    ['set', 'https://hostile-environment.invalid'],
    ['missing', undefined],
  ] as const)('[ai:sdk-no-process-env] with the SDK variables %s, Anthropic and OpenAI call the default address', async (_state, value) => {
    for (const name of SDK_ENV_NAMES) vi.stubEnv(name, value);
    const urls: string[] = [];
    const runtime = createAiRuntime({ env: readAiEnv(KEYS), loadModule: loadSdkModule, fetch: recordingFetch(urls) });
    await callUrls(runtime, urls);

    expect(urls[0]).toMatch(/^https:\/\/api\.anthropic\.com\/v1\/messages/);
    expect(urls[1]).toMatch(/^https:\/\/api\.openai\.com\/v1\//);
    expect(urls[2]).toMatch(/^https:\/\/generativelanguage\.googleapis\.com\//);
    expect(urls.join(' ')).not.toContain('hostile-environment');
  });

  it('[ai:sdk-no-process-env] with ANTHROPIC_BASE_URL and OPENAI_BASE_URL in the environment read, the calls go to those addresses (with the hostile process environment)', async () => {
    for (const name of SDK_ENV_NAMES) vi.stubEnv(name, 'https://hostile-environment.invalid');
    const urls: string[] = [];
    const runtime = createAiRuntime({
      env: readAiEnv({ ...KEYS, ANTHROPIC_BASE_URL: 'https://gateway-anthropic.example.test/v1/', OPENAI_BASE_URL: 'http://127.0.0.1:4000/v1' }),
      loadModule: loadSdkModule,
      fetch: recordingFetch(urls),
    });
    await callUrls(runtime, urls);

    expect(urls[0]).toBe('https://gateway-anthropic.example.test/v1/messages');
    expect(urls[1]).toMatch(/^http:\/\/127\.0\.0\.1:4000\/v1\//);
    expect(urls.join(' ')).not.toContain('hostile-environment');
  });

  it('[ai:sdk-empty-address-on-import] with ANTHROPIC_BASE_URL and OPENAI_BASE_URL empty in the process environment, the first import of Anthropic and of OpenAI through loadSdkModule does not break', () => {
    const script = [
      "import { loadSdkModule } from './src/runtime.ts';",
      "const anthropic = await loadSdkModule('@ai-sdk/anthropic');",
      "const openai = await loadSdkModule('@ai-sdk/openai');",
      "console.log(typeof anthropic.createAnthropic, typeof openai.createOpenAI, process.env.ANTHROPIC_BASE_URL, process.env.OPENAI_BASE_URL);",
    ].join('\n');
    const output = execFileSync(process.execPath, ['--input-type=module', '--eval', script], {
      cwd: join(import.meta.dirname, '..'),
      env: { ...process.env, ANTHROPIC_BASE_URL: '', OPENAI_BASE_URL: '' },
      encoding: 'utf8',
    });

    expect(output.trim()).toBe('function function undefined undefined');
  });

  it('[ai:sdk-empty-address-on-import] dropEmptySdkEnv removes only the SDK variables that are empty', () => {
    const env: Record<string, string | undefined> = { ANTHROPIC_BASE_URL: '', OPENAI_BASE_URL: 'http://127.0.0.1:4000/v1', OPENAI_API_KEY: '', OTHER_ONE: '' };
    dropEmptySdkEnv(env);

    expect(env).toEqual({ OPENAI_BASE_URL: 'http://127.0.0.1:4000/v1', OTHER_ONE: '' });
  });

  it('[ai:sdk-no-process-env] every variable the SDKs read from the environment is on the list the tests isolate', () => {
    const found = new Set<string>();
    for (const packageDir of SDK_PACKAGES) {
      const sources = sdkDistSources(packageDir);
      expect(sources.length, packageDir).toBeGreaterThan(0);
      for (const source of sources) for (const match of source.matchAll(/environmentVariableName:\s*["']([A-Za-z0-9_]+)["']/g)) found.add(match[1] ?? '');
    }
    expect([...found].sort()).toEqual([...SDK_ENV_NAMES].sort());
    for (const name of SDK_ENV_NAMES) expect(process.env[name], name).toBeUndefined();
  });
});

describe('runtime per workspace', () => {
  const envKey = `env-${randomUUID()}`;
  const workspaceKey = `ws-${randomUUID()}`;
  const workspaceId = randomUUID();
  const secret = (value: string): RevealableSecret => ({ reveal: () => value, toJSON: () => '[secret]' });
  const config = (revision: number, credentials: AiWorkspaceConfig['credentials'] = {}, appModels: AiWorkspaceConfig['appModels'] = { cloud: null, local: null }): AiWorkspaceConfig => ({
    workspaceId,
    revision,
    secretsKey: 'configured',
    brainAbilities: DEFAULT_BRAIN_ABILITIES,
    credentials,
    appModels,
  });

  function keyRecordingFetch(keys: string[]): typeof fetch {
    return (_input, init) => {
      keys.push(new Headers(init?.headers).get('x-api-key') ?? '');
      return Promise.resolve(new Response('{}', { status: 401, headers: { 'content-type': 'application/json' } }));
    };
  }

  async function keySentBy(runtime: AiRuntime, keys: string[]): Promise<string | undefined> {
    const model = await runtime.provider('anthropic')?.languageModel('claude-haiku-5-5');
    await expect(model?.doGenerate({ prompt })).rejects.toBeDefined();
    return keys.at(-1);
  }

  it('[ai:workspace-runtime] the workspace key wins over the environment one, and removing it (a new revision without it) goes back to the environment one', async () => {
    const keys: string[] = [];
    const resolver = createAiRuntimeResolver({ env: readAiEnv({ ANTHROPIC_API_KEY: envKey }), loadModule: loadSdkModule, fetch: keyRecordingFetch(keys) });

    expect(await keySentBy(resolver.runtimeFor(config(1, { anthropic: { state: 'ok', secret: secret(workspaceKey), setAt: '2026-11-21T12:00:00.000Z' } })), keys)).toBe(workspaceKey);
    expect(await keySentBy(resolver.runtimeFor(config(2)), keys)).toBe(envKey);
    expect(await keySentBy(resolver.base, keys)).toBe(envKey);
  });

  it('[ai:workspace-runtime] an unreadable key leaves the provider unavailable with `unreadable_key`, without falling back to the environment one', async () => {
    const keys: string[] = [];
    const resolver = createAiRuntimeResolver({ env: readAiEnv({ ANTHROPIC_API_KEY: envKey, OLLAMA_BASE_URL: 'http://127.0.0.1:11434' }), loadModule: loadSdkModule, fetch: keyRecordingFetch(keys) });

    const runtime = resolver.runtimeFor(config(3, { anthropic: { state: 'unreadable', setAt: '2026-11-21T12:00:00.000Z' }, ollama: { state: 'unreadable', setAt: '2026-11-21T12:00:00.000Z' } }));

    expect(runtime.providers.map((entry) => [entry.id, entry.unavailable])).toEqual([
      ['anthropic', 'unreadable_key'],
      ['openai', 'missing_key'],
      ['google', 'missing_key'],
      ['ollama', 'unreadable_key'],
    ]);
    await expect(runtime.provider('anthropic')?.languageModel('claude-haiku-5-5')).rejects.toBeInstanceOf(AiCallError);
    expect(keys).toEqual([]);
  });

  it('[ai:workspace-runtime] the cache is per workspace and revision: the same revision returns the same runtime, a new one builds another, and with nothing registered the environment one applies', () => {
    const resolver = createAiRuntimeResolver({ env: readAiEnv({ AI_PROVIDER: 'fake' }) });
    const chosen = { cloud: { provider: 'fake' as const, model: 'fake-chat' }, local: null };

    const first = resolver.runtimeFor(config(5, {}, chosen));

    expect(resolver.runtimeFor(config(5, {}, chosen))).toBe(first);
    expect(resolver.runtimeFor(config(6, {}, chosen))).not.toBe(first);
    expect(resolver.runtimeFor({ ...config(5, {}, chosen), workspaceId: randomUUID() })).not.toBe(first);
    expect(resolver.runtimeFor(config(0))).toBe(resolver.base);
    expect(first.appModels).toEqual({ cloud: { provider: 'fake', model: 'fake-chat' }, local: { provider: 'fake_local', model: 'fake-local-chat' } });
  });

  it('[ai:workspace-runtime] the resolver answers the sources by the environment rule', () => {
    const resolver = createAiRuntimeResolver({ env: readAiEnv({ OPENAI_API_KEY: envKey }) });

    expect(resolver.credentialInfo('openai', null)).toEqual({ kind: 'key', state: 'configured', source: 'environment', setAt: null });
    expect(resolver.credentialInfo('anthropic', null)).toEqual({ kind: 'key', state: 'missing', source: null, setAt: null });
    expect(resolver.credentialInfo('ollama', '2026-11-21T12:00:00.000Z')).toEqual({ kind: 'url', state: 'configured', source: 'workspace', setAt: '2026-11-21T12:00:00.000Z' });
    expect(resolver.appModelAvailable('cloud', { provider: 'openai', model: 'gpt-6-luna' })).toBe(true);
    expect(resolver.appModelSlots(config(1))).toEqual({ cloud: { ref: { provider: 'openai', model: 'gpt-6.2-sol' }, source: 'default' }, local: { ref: null, source: null } });
    expect(resolver.describe(config(1)).credentials.openai.source).toBe('environment');
    expect(resolver.toJSON()).toEqual({ mode: 'auto' });
  });
});

describe('the default and the block in the runtime', () => {
  const key = () => `key-${randomUUID()}`;
  const config = (overrides: Partial<AiWorkspaceConfig>): AiWorkspaceConfig => ({
    workspaceId: randomUUID(),
    revision: 1,
    secretsKey: 'configured',
    brainAbilities: DEFAULT_BRAIN_ABILITIES,
    credentials: {},
    appModels: { cloud: null, local: null },
    ...overrides,
  });

  it('[ai:haiku-default] with the Claude key and nothing chosen, the runtime cloud model for the actions is Haiku; with no cloud available, null', () => {
    expect(createAiRuntime({ env: readAiEnv({ ANTHROPIC_API_KEY: key(), OPENAI_API_KEY: key() }) }).appModels).toEqual({ cloud: { provider: 'anthropic', model: 'claude-haiku-5-5' }, local: null });
    expect(createAiRuntime({ env: readAiEnv({ OLLAMA_BASE_URL: 'http://127.0.0.1:11434' }) }).appModels).toEqual({ cloud: null, local: null });
    expect(createAiRuntime({ env: readAiEnv({ ANTHROPIC_API_KEY: key(), AI_APP_MODEL: 'openai/gpt-6.2-astra' }) }).appModels.cloud).toEqual({ provider: 'openai', model: 'gpt-6.2-astra' });
    expect(createAiRuntime({ env: readAiEnv({ ANTHROPIC_API_KEY: key(), OLLAMA_BASE_URL: 'http://127.0.0.1:11434', AI_APP_LOCAL_MODEL: 'ollama/gemma4' }) }).appModels).toEqual({
      cloud: null,
      local: { provider: 'ollama', model: 'gemma4' },
    });
  });

  it('[ai:haiku-default] in the workspace runtime, the registered key gives the default, the stored choice wins and the unreadable key passes to the next provider', () => {
    const resolver = createAiRuntimeResolver({ env: readAiEnv({ OPENAI_API_KEY: key() }) });
    const secret: RevealableSecret = { reveal: () => key(), toJSON: () => '[secret]' };
    const withClaude = config({ credentials: { anthropic: { state: 'ok', secret, setAt: '2026-11-21T12:00:00.000Z' } } });

    expect(resolver.runtimeFor(withClaude).appModels.cloud).toEqual({ provider: 'anthropic', model: 'claude-haiku-5-5' });
    expect(resolver.describe(withClaude).appModels.cloud).toEqual({ ref: { provider: 'anthropic', model: 'claude-haiku-5-5' }, source: 'default' });
    const chosen = config({ ...withClaude, revision: 2, appModels: { cloud: { provider: 'google', model: 'gemini-4-hydrogen' }, local: null } });
    expect(resolver.runtimeFor(chosen).appModels.cloud).toEqual({ provider: 'google', model: 'gemini-4-hydrogen' });
    const unreadable = config({ credentials: { anthropic: { state: 'unreadable', setAt: '2026-11-21T12:00:00.000Z' } } });
    expect(resolver.runtimeFor(unreadable).appModels.cloud).toEqual({ provider: 'openai', model: 'gpt-6.2-sol' });
  });

  it('[ai:model-outside-catalog] a stored choice that is retired or blocked falls back to the default of the workspace runtime', () => {
    const resolver = createAiRuntimeResolver({ env: readAiEnv({ ANTHROPIC_API_KEY: key() }) });
    for (const cloud of [{ provider: 'openai', model: 'gpt-6.1-sol' }, { provider: 'openai', model: 'gpt-6-astra' }, { provider: 'anthropic', model: 'claude-opus-5-5' }] as const) {
      const stored = config({ appModels: { cloud, local: null } });
      expect(resolver.runtimeFor(stored).appModels.cloud).toEqual({ provider: 'anthropic', model: 'claude-haiku-5-5' });
      expect(resolver.appModelSlots(stored).cloud).toEqual({ ref: { provider: 'anthropic', model: 'claude-haiku-5-5' }, source: 'default' });
      expect(resolver.appModelAvailable('cloud', cloud)).toBe(false);
    }
  });

  it('[ai:opus-blocked] Opus does not appear in the provider list (nor in the public JSON), even with the Claude key', () => {
    const anthropic = createAiRuntime({ env: readAiEnv({ ANTHROPIC_API_KEY: key() }) }).provider('anthropic');
    expect(anthropic?.models.map((model) => model.id)).toEqual(['claude-haiku-5-5', 'claude-sonnet-5-5']);
    expect(JSON.stringify(anthropic)).not.toContain('opus');
  });
});
