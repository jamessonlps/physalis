import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AI_ENV_NAMES, AiEnvError, checkAiEnv, readAiEnv, usdToMicros } from './env.ts';
import { AI_CALL_ERROR_CODES } from './errors.ts';
import { FAKE_EMBEDDING_DIMENSION } from './fake.ts';
import { createAiRuntime } from './runtime.ts';
import { SDK_ENV_NAMES } from './sdk-env.ts';
import { AI_FAILURES } from '@physalis/contracts';

const KEY = 'random-key-8f2d41c7';

function envErrorOf(source: Record<string, string | undefined>): AiEnvError {
  try {
    readAiEnv(source);
  } catch (error) {
    if (error instanceof AiEnvError) return error;
    throw error;
  }
  throw new Error('should refuse');
}

describe('AI environment', () => {
  it('[ai:env-validated-at-boot] with nothing in the environment the defaults apply: `auto`, US$ 5 per day, 3 calls, 8 steps and 120 s, without a key', () => {
    const env = readAiEnv({});
    expect(env).toEqual({
      provider: 'auto',
      anthropicApiKey: undefined,
      openaiApiKey: undefined,
      googleApiKey: undefined,
      ollamaBaseUrl: undefined,
      anthropicBaseUrl: undefined,
      openaiBaseUrl: undefined,
      dailyLimitMicros: 5_000_000,
      limitMicros: { anthropic: 5_000_000, openai: 5_000_000, google: 5_000_000, ollama: 5_000_000, fake: 5_000_000, fake_local: 5_000_000 },
      maxInFlight: 3,
      maxSteps: 8,
      callTimeoutSeconds: 120,
      embedding: { cloud: null, local: null },
      app: { cloud: null, local: null },
    });
    expect(readAiEnv({ ANTHROPIC_API_KEY: '', ANTHROPIC_BASE_URL: '', OPENAI_BASE_URL: '', AI_DAILY_LIMIT_USD: '', AI_PROVIDER: '' })).toEqual(env);
  });

  it('[ai:env-validated-at-boot] reads the keys, the Ollama address and the environment limits', () => {
    const env = readAiEnv({
      AI_PROVIDER: 'auto',
      ANTHROPIC_API_KEY: KEY,
      OPENAI_API_KEY: `${KEY}-o`,
      GOOGLE_GENERATIVE_AI_API_KEY: `${KEY}-g`,
      OLLAMA_BASE_URL: 'http://127.0.0.1:11434',
      AI_DAILY_LIMIT_USD: '2.5',
      AI_LIMIT_OPENAI_USD: '0.000001',
      AI_LIMIT_OLLAMA_USD: '0',
      AI_MAX_IN_FLIGHT: '20',
      AI_MAX_STEPS: '1',
      AI_CALL_TIMEOUT_SECONDS: '600',
    });
    expect(env).toMatchObject({
      provider: 'auto',
      anthropicApiKey: KEY,
      openaiApiKey: `${KEY}-o`,
      googleApiKey: `${KEY}-g`,
      ollamaBaseUrl: 'http://127.0.0.1:11434',
      dailyLimitMicros: 2_500_000,
      maxInFlight: 20,
      maxSteps: 1,
      callTimeoutSeconds: 600,
    });
    expect(env.limitMicros).toEqual({ anthropic: 2_500_000, openai: 1, google: 2_500_000, ollama: 0, fake: 2_500_000, fake_local: 2_500_000 });
  });

  it('[ai:env-validated-at-boot] the dollar limits become micros without floating point', () => {
    expect(usdToMicros('5')).toBe(5_000_000);
    expect(usdToMicros('0.1')).toBe(100_000);
    expect(usdToMicros('0.3')).toBe(300_000);
    expect(usdToMicros('1.000001')).toBe(1_000_001);
    expect(usdToMicros('999999999.999999')).toBe(999_999_999_999_999);
    expect(usdToMicros('19.99')).toBe(19_990_000);
    for (const bad of ['', '-1', '1e3', '0.1234567', '1,5', '.5', '5.', 'abc', '1 ', '1000000000']) expect(usdToMicros(bad)).toBeUndefined();
  });

  it('[ai:env-validated-at-boot] with `fake` only the cloud fake and the local one exist, and the keys are ignored (not even validated)', () => {
    const env = readAiEnv({ AI_PROVIDER: 'fake', ANTHROPIC_API_KEY: 'with space', OLLAMA_BASE_URL: 'ftp://x', OPENAI_API_KEY: KEY, ANTHROPIC_BASE_URL: 'ftp://y', OPENAI_BASE_URL: 'not-a-url' });
    expect(env.provider).toBe('fake');
    expect([env.anthropicApiKey, env.openaiApiKey, env.googleApiKey, env.ollamaBaseUrl, env.anthropicBaseUrl, env.openaiBaseUrl]).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });

  it('[ai:env-validated-at-boot] invalid values give an error with only the variable names, never the values', () => {
    const source = {
      AI_PROVIDER: 'mistral',
      ANTHROPIC_API_KEY: `with space ${KEY}`,
      OPENAI_API_KEY: 'x'.repeat(513),
      GOOGLE_GENERATIVE_AI_API_KEY: `${KEY}\n`,
      OLLAMA_BASE_URL: 'ftp://secret.local',
      AI_DAILY_LIMIT_USD: '-5',
      AI_LIMIT_ANTHROPIC_USD: '1,5',
      AI_LIMIT_OPENAI_USD: 'a lot',
      AI_LIMIT_GOOGLE_USD: '1e3',
      AI_LIMIT_OLLAMA_USD: '0.1234567',
      AI_MAX_IN_FLIGHT: '0',
      AI_MAX_STEPS: '33',
      AI_CALL_TIMEOUT_SECONDS: '4',
    };
    const error = envErrorOf(source);
    expect(error.variables).toEqual([
      'AI_PROVIDER',
      'ANTHROPIC_API_KEY',
      'OPENAI_API_KEY',
      'GOOGLE_GENERATIVE_AI_API_KEY',
      'OLLAMA_BASE_URL',
      'AI_DAILY_LIMIT_USD',
      'AI_LIMIT_ANTHROPIC_USD',
      'AI_LIMIT_OPENAI_USD',
      'AI_LIMIT_GOOGLE_USD',
      'AI_LIMIT_OLLAMA_USD',
      'AI_MAX_IN_FLIGHT',
      'AI_MAX_STEPS',
      'AI_CALL_TIMEOUT_SECONDS',
    ]);
    expect(error.message).toBe(`invalid AI variables: ${error.variables.join(', ')}`);
    for (const value of Object.values(source)) expect(error.message).not.toContain(value.trim());
    expect(error.message).not.toContain(KEY);
  });

  it('[ai:env-validated-at-boot] each numeric limit accepts the edges and refuses a value past them', () => {
    expect(readAiEnv({ AI_MAX_IN_FLIGHT: '1', AI_MAX_STEPS: '32', AI_CALL_TIMEOUT_SECONDS: '5' })).toMatchObject({ maxInFlight: 1, maxSteps: 32, callTimeoutSeconds: 5 });
    expect(envErrorOf({ AI_MAX_IN_FLIGHT: '21' }).variables).toEqual(['AI_MAX_IN_FLIGHT']);
    expect(envErrorOf({ AI_MAX_STEPS: '0' }).variables).toEqual(['AI_MAX_STEPS']);
    expect(envErrorOf({ AI_CALL_TIMEOUT_SECONDS: '601' }).variables).toEqual(['AI_CALL_TIMEOUT_SECONDS']);
    expect(envErrorOf({ AI_MAX_STEPS: '1.5' }).variables).toEqual(['AI_MAX_STEPS']);
    expect(readAiEnv({ OLLAMA_BASE_URL: 'https://ollama.example.test' }).ollamaBaseUrl).toBe('https://ollama.example.test');
    expect(envErrorOf({ OLLAMA_BASE_URL: 'not-a-url' }).variables).toEqual(['OLLAMA_BASE_URL']);
    expect(readAiEnv({ ANTHROPIC_API_KEY: 'x'.repeat(512) }).anthropicApiKey).toHaveLength(512);
  });

  it('[ai:env-base-url] ANTHROPIC_BASE_URL and OPENAI_BASE_URL missing or empty give `undefined`; http and https arrive as they came', () => {
    for (const source of [{}, { ANTHROPIC_BASE_URL: '', OPENAI_BASE_URL: '' }]) {
      const env = readAiEnv(source);
      expect([env.anthropicBaseUrl, env.openaiBaseUrl]).toEqual([undefined, undefined]);
    }
    const env = readAiEnv({ ANTHROPIC_BASE_URL: 'https://gateway.example.test/anthropic/', OPENAI_BASE_URL: 'http://127.0.0.1:4000/v1' });
    expect(env.anthropicBaseUrl).toBe('https://gateway.example.test/anthropic/');
    expect(env.openaiBaseUrl).toBe('http://127.0.0.1:4000/v1');
    expect(readAiEnv({ OPENAI_BASE_URL: 'https://api.openai.example.test' })).toMatchObject({ anthropicBaseUrl: undefined, openaiBaseUrl: 'https://api.openai.example.test' });
  });

  it('[ai:env-base-url] a value that is neither http nor https brings the boot down, and the error carries only the variable name, without the value', () => {
    for (const bad of ['ftp://secret.local/x', 'not-a-url', 'file:///etc/passwd']) {
      const anthropic = envErrorOf({ ANTHROPIC_BASE_URL: bad });
      expect(anthropic.variables).toEqual(['ANTHROPIC_BASE_URL']);
      expect(anthropic.message).toBe('invalid AI variables: ANTHROPIC_BASE_URL');
      expect(anthropic.message).not.toContain(bad);
      const openai = envErrorOf({ OPENAI_BASE_URL: bad });
      expect(openai.variables).toEqual(['OPENAI_BASE_URL']);
      expect(openai.message).not.toContain(bad);
    }
    expect(envErrorOf({ ANTHROPIC_BASE_URL: 'ftp://x', OPENAI_BASE_URL: 'ftp://y' }).variables).toEqual(['ANTHROPIC_BASE_URL', 'OPENAI_BASE_URL']);
    expect(checkAiEnv({ OPENAI_BASE_URL: 'ftp://y' })).toEqual({ ok: false, variables: ['OPENAI_BASE_URL'] });
  });

  it('[ai:env-base-url] with `fake` the invalid value is ignored', () => {
    const env = readAiEnv({ AI_PROVIDER: 'fake', ANTHROPIC_BASE_URL: 'ftp://x', OPENAI_BASE_URL: 'ftp://y' });
    expect([env.anthropicBaseUrl, env.openaiBaseUrl]).toEqual([undefined, undefined]);
  });

  it('[ai:env-validated-at-boot] `checkAiEnv` returns the environment or only the names, without throwing', () => {
    expect(checkAiEnv({})).toEqual({ ok: true, env: readAiEnv({}) });
    expect(checkAiEnv({ AI_MAX_STEPS: '0', ANTHROPIC_API_KEY: 'with space' })).toEqual({ ok: false, variables: ['ANTHROPIC_API_KEY', 'AI_MAX_STEPS'] });
  });
});

describe('[ai:embedding-env] embedding models for indexing', () => {
  it('[ai:embedding-env] in auto, without the variables there is no embedding; with them, the cloud and local catalog ones apply', () => {
    expect(readAiEnv({}).embedding).toEqual({ cloud: null, local: null });
    expect(
      readAiEnv({ AI_EMBEDDING_MODEL: 'openai/text-embedding-3-small', AI_EMBEDDING_LOCAL_MODEL: 'ollama/nomic-embed-text' }).embedding,
    ).toEqual({
      cloud: { provider: 'openai', model: 'text-embedding-3-small', dimension: 1536 },
      local: { provider: 'ollama', model: 'nomic-embed-text', dimension: 768 },
    });
    expect(readAiEnv({ AI_EMBEDDING_LOCAL_MODEL: 'ollama/bge-m3', AI_EMBEDDING_MODEL: '' }).embedding).toEqual({
      cloud: null,
      local: { provider: 'ollama', model: 'bge-m3', dimension: 1024 },
    });
  });

  it('[ai:embedding-env] with fake, the defaults are the fake cloud embedding and the local one', () => {
    expect(readAiEnv({ AI_PROVIDER: 'fake' }).embedding).toEqual({
      cloud: { provider: 'fake', model: 'fake-embedding', dimension: FAKE_EMBEDDING_DIMENSION },
      local: { provider: 'fake_local', model: 'fake-local-embedding', dimension: FAKE_EMBEDDING_DIMENSION },
    });
    expect(readAiEnv({ AI_PROVIDER: 'fake', AI_EMBEDDING_MODEL: 'fake/fake-embedding', AI_EMBEDDING_LOCAL_MODEL: '' }).embedding.cloud?.model).toBe('fake-embedding');
  });

  it('[ai:embedding-env] refuses a wrong format, a model outside the catalog, a chat model, a wrong provider type and a wrong mode, with only the names', () => {
    const invalid = [
      'openai',
      '/text-embedding-3-small',
      'mistral/embed',
      'openai/does-not-exist',
      'openai/gpt-6-luna',
      'ollama/nomic-embed-text',
      'fake/fake-embedding',
    ];
    for (const value of invalid) {
      const check = checkAiEnv({ AI_EMBEDDING_MODEL: value });
      expect(check).toEqual({ ok: false, variables: ['AI_EMBEDDING_MODEL'] });
    }
    expect(checkAiEnv({ AI_PROVIDER: 'fake', AI_EMBEDDING_MODEL: 'openai/text-embedding-3-small', AI_EMBEDDING_LOCAL_MODEL: 'fake/fake-embedding' })).toEqual({
      ok: false,
      variables: ['AI_EMBEDDING_MODEL', 'AI_EMBEDDING_LOCAL_MODEL'],
    });
    const error = envErrorOf({ AI_EMBEDDING_LOCAL_MODEL: 'openai/text-embedding-3-large' });
    expect(error.variables).toEqual(['AI_EMBEDDING_LOCAL_MODEL']);
    expect(error.message).not.toContain('text-embedding');
  });
});

describe('[ai:ai-app-env] chat models of the AI in the app', () => {
  it('[ai:ai-app-env] in auto, without the variables no model is chosen; with them the cloud and local catalog ones apply, and an empty one counts as missing', () => {
    expect(readAiEnv({}).app).toEqual({ cloud: null, local: null });
    expect(readAiEnv({ AI_APP_MODEL: 'anthropic/claude-haiku-5-5', AI_APP_LOCAL_MODEL: 'ollama/gemma4' }).app).toEqual({
      cloud: { provider: 'anthropic', model: 'claude-haiku-5-5' },
      local: { provider: 'ollama', model: 'gemma4' },
    });
    expect(readAiEnv({ AI_APP_MODEL: '', AI_APP_LOCAL_MODEL: 'ollama/llama3.1' }).app).toEqual({ cloud: null, local: { provider: 'ollama', model: 'llama3.1' } });
  });

  it('[ai:ai-app-env] with fake, the defaults are the fake cloud chat and the local one, and the two explicit names also apply', () => {
    expect(readAiEnv({ AI_PROVIDER: 'fake' }).app).toEqual({
      cloud: { provider: 'fake', model: 'fake-chat' },
      local: { provider: 'fake_local', model: 'fake-local-chat' },
    });
    expect(readAiEnv({ AI_PROVIDER: 'fake', AI_APP_MODEL: 'fake/fake-chat', AI_APP_LOCAL_MODEL: '' }).app.cloud?.model).toBe('fake-chat');
  });

  it('[ai:ai-app-env] refuses a wrong format, an unknown provider, an embedding model, a wrong provider type and a wrong mode, with only the variable names', () => {
    const invalid = ['claude-sonnet-5-5', '/claude-sonnet-5-5', 'mistral/large', 'openai/text-embedding-3-small', 'ollama/gemma4', 'fake/fake-chat'];
    for (const value of invalid) expect(checkAiEnv({ AI_APP_MODEL: value })).toEqual({ ok: false, variables: ['AI_APP_MODEL'] });
    for (const value of ['anthropic/claude-sonnet-5-5', 'ollama/nomic-embed-text', 'fake_local/fake-local-chat']) {
      expect(checkAiEnv({ AI_APP_LOCAL_MODEL: value })).toEqual({ ok: false, variables: ['AI_APP_LOCAL_MODEL'] });
    }
    expect(checkAiEnv({ AI_PROVIDER: 'fake', AI_APP_MODEL: 'anthropic/claude-sonnet-5-5', AI_APP_LOCAL_MODEL: 'fake/fake-chat' })).toEqual({
      ok: false,
      variables: ['AI_APP_MODEL', 'AI_APP_LOCAL_MODEL'],
    });
    const error = envErrorOf({ AI_APP_MODEL: 'model-secret/xyz' });
    expect(error.variables).toEqual(['AI_APP_MODEL']);
    expect(error.message).not.toContain('model-secret');
  });

  it('[ai:model-outside-catalog] the AI_APP_MODEL that is retired, blocked or unknown counts as missing, without bringing the boot down, and the runtime falls back to the default', () => {
    for (const value of ['openai/gpt-6.1-sol', 'openai/gpt-6-astra', 'anthropic/claude-opus-5-5', 'anthropic/does-not-exist']) {
      const checked = checkAiEnv({ AI_APP_MODEL: value, ANTHROPIC_API_KEY: 'test-key' });
      expect(checked.ok && checked.env.app.cloud).toBeNull();
      const runtime = createAiRuntime({ env: readAiEnv({ AI_APP_MODEL: value, ANTHROPIC_API_KEY: 'test-key' }) });
      expect(runtime.appModels.cloud).toEqual({ provider: 'anthropic', model: 'claude-haiku-5-5' });
    }
    expect(readAiEnv({ AI_APP_LOCAL_MODEL: 'ollama/does-not-exist' }).app.local).toBeNull();
    expect(readAiEnv({ AI_PROVIDER: 'fake', AI_APP_MODEL: 'fake/does-not-exist' }).app.cloud).toEqual({ provider: 'fake', model: 'fake-chat' });
  });

  it('[ai:ai-app-env] the runtime exposes the models as appModels', () => {
    const runtime = createAiRuntime({ env: readAiEnv({ AI_APP_MODEL: 'openai/gpt-6-luna' }) });
    expect(runtime.appModels).toEqual({ cloud: { provider: 'openai', model: 'gpt-6-luna' }, local: null });
    expect(createAiRuntime({ env: readAiEnv({ AI_PROVIDER: 'fake' }) }).appModels.local?.provider).toBe('fake_local');
  });

  it('[ai:ai-app-env] the aiFailure codes of the contract are those of the guarded call (without aborted) plus not_configured and invalid_output', () => {
    expect(AI_FAILURES.slice(0, 5)).toEqual(AI_CALL_ERROR_CODES.filter((code) => code !== 'aborted'));
    expect(AI_FAILURES.slice(5)).toEqual(['not_configured', 'invalid_output']);
  });
});

describe('[ai:env-names] AI_ENV_NAMES', () => {
  const INVALID_VALUE: Readonly<Record<string, string>> = {
    AI_PROVIDER: 'x',
    ANTHROPIC_API_KEY: 'key with space',
    OPENAI_API_KEY: 'key with space',
    GOOGLE_GENERATIVE_AI_API_KEY: 'key with space',
    OLLAMA_BASE_URL: 'x',
    ANTHROPIC_BASE_URL: 'x',
    OPENAI_BASE_URL: 'ftp://gateway.invalid',
    AI_DAILY_LIMIT_USD: 'x',
    AI_LIMIT_ANTHROPIC_USD: 'x',
    AI_LIMIT_OPENAI_USD: 'x',
    AI_LIMIT_GOOGLE_USD: 'x',
    AI_LIMIT_OLLAMA_USD: 'x',
    AI_MAX_IN_FLIGHT: '0',
    AI_MAX_STEPS: '0',
    AI_CALL_TIMEOUT_SECONDS: '1',
    AI_EMBEDDING_MODEL: 'x',
    AI_EMBEDDING_LOCAL_MODEL: 'x',
    AI_APP_MODEL: 'x',
    AI_APP_LOCAL_MODEL: 'x',
  };

  function literalNames(): string[] {
    const text = readFileSync(new URL('./env.ts', import.meta.url), 'utf8');
    return [...text.matchAll(/(?:field(?:<[^(]*>)?\(source, |limitOf\()'([A-Z0-9_]+)'/g)].map((match) => match[1] ?? '');
  }

  it('[ai:env-names] does not repeat a name and includes the ones the SDK reads, the embedding ones and the AI-in-the-app ones', () => {
    expect(new Set(AI_ENV_NAMES).size).toBe(AI_ENV_NAMES.length);
    for (const name of [...SDK_ENV_NAMES, 'AI_EMBEDDING_MODEL', 'AI_EMBEDDING_LOCAL_MODEL', 'AI_APP_MODEL', 'AI_APP_LOCAL_MODEL', 'AI_PROVIDER', 'AI_MAX_STEPS']) {
      expect(AI_ENV_NAMES, name).toContain(name);
    }
  });

  it('[ai:env-names] equals the set of literals that env.ts passes to field and limitOf', () => {
    const literals = literalNames();
    expect(literals.length).toBeGreaterThan(15);
    expect([...AI_ENV_NAMES].sort()).toEqual([...new Set(literals)].sort());
  });

  it('[ai:env-names] the invalid value of each variable shows up in AiEnvError.variables', () => {
    expect(Object.keys(INVALID_VALUE).sort()).toEqual([...AI_ENV_NAMES].sort());
    for (const name of AI_ENV_NAMES) {
      const error = envErrorOf({ [name]: INVALID_VALUE[name] });
      expect(error.variables, name).toEqual([name]);
    }
  });
});
