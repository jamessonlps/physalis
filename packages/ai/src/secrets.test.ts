import { inspect } from 'node:util';
import { randomUUID } from 'node:crypto';
import { DEFAULT_BRAIN_ABILITIES, type AiWorkspaceConfig } from '@physalis/contracts';
import { createLogger } from '@physalis/telemetry';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readAiEnv } from './env.ts';
import { guardedCall, type AiBudgetPort } from './guarded-call.ts';
import { createAiRuntime, createAiRuntimeResolver, loadSdkModule } from './runtime.ts';
import { SDK_ENV_NAMES } from './sdk-env.ts';

const keys = { anthropic: `ant-${randomUUID()}`, openai: `oai-${randomUUID()}`, google: `ggl-${randomUUID()}` };
const ollamaUrl = `http://secret-${randomUUID()}.local:11434`;

const echoingFetch: typeof fetch = (input, init) => {
  const headers = new Headers(init?.headers);
  const echoed = [...headers.values()].join(' ');
  const url = input instanceof Request ? input.url : input.toString();
  return Promise.resolve(
    new Response(JSON.stringify({ error: { message: `Invalid API key: ${echoed} in ${url}`, type: 'authentication_error' } }), {
      status: 401,
      headers: { 'content-type': 'application/json', 'x-echo': echoed },
    }),
  );
};

const budget: AiBudgetPort = {
  reserveAiCall: (_context, input) => Promise.resolve({ usageId: input.callId, provider: input.provider, day: '2026-11-17', reservedMicros: input.estimateMicros, expiresAt: '2026-11-17T15:03:00.000Z' }),
  settleAiCall: (_context, usageId) => Promise.resolve({ usageId, state: 'settled', chargedMicros: 0 }),
  releaseAiCall: (_context, usageId) => Promise.resolve({ usageId, state: 'released' }),
};

const context = { workspaceId: randomUUID(), actorId: randomUUID() };
const secrets = [...Object.values(keys), ollamaUrl, 'secret-'];

function expectNoSecret(text: string): void {
  for (const secret of secrets) expect(text).not.toContain(secret);
}

beforeEach(() => {
  for (const name of SDK_ENV_NAMES) vi.stubEnv(name, undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('provider keys', () => {
  const runtime = createAiRuntime({
    env: readAiEnv({
      ANTHROPIC_API_KEY: keys.anthropic,
      OPENAI_API_KEY: keys.openai,
      GOOGLE_GENERATIVE_AI_API_KEY: keys.google,
      OLLAMA_BASE_URL: ollamaUrl,
    }),
    loadModule: loadSdkModule,
    fetch: echoingFetch,
  });

  it('[ai:key-out-of-log] the registry, the JSON and the `inspect` of the providers do not show a key or an address', () => {
    expectNoSecret(JSON.stringify(runtime.providers));
    expectNoSecret(JSON.stringify(runtime));
    expectNoSecret(inspect(runtime, { depth: null, showHidden: true }));
    for (const entry of runtime.providers) {
      expectNoSecret(inspect(entry, { depth: null, showHidden: true }));
      expectNoSecret(JSON.stringify(entry));
      const json = entry.toJSON();
      expect(Object.keys(json).sort()).toEqual(['id', 'kind', 'models', 'name', 'unavailable']);
      for (const model of json.models) expect(typeof model.description).toBe('string');
    }
  });

  it('[ai:key-out-of-log] a 401 that echoes the key becomes only the `provider_auth` code: neither the error, nor the log, nor the inspect carries it', async () => {
    const lines: string[] = [];
    const logger = createLogger({ destination: { write: (line) => lines.push(line) } });
    const attempts = [
      { provider: 'anthropic', model: 'claude-sonnet-5-5' },
      { provider: 'openai', model: 'gpt-6-luna' },
      { provider: 'google', model: 'gemini-4-neon' },
    ] as const;

    for (const attempt of attempts) {
      const failure = await guardedCall({
        runtime,
        budget,
        context,
        operation: 'generate',
        provider: attempt.provider,
        model: attempt.model,
        feature: 'chat',
        inputCharacters: 2,
        logger,
        run: async ({ model, signal }) => {
          const result = await model.doGenerate({ prompt: [{ role: 'user', content: [{ type: 'text', text: 'oi' }] }], abortSignal: signal });
          return { value: result, usage: { inputTokens: 1, outputTokens: 1 } };
        },
      }).then(
        () => undefined,
        (error: unknown) => error,
      );

      expect(failure).toMatchObject({ name: 'AiCallError', code: 'provider_auth', message: 'AI call failed: provider_auth' });
      if (!(failure instanceof Error)) throw new Error('should fail with an Error');
      expect(failure.cause).toBeUndefined();
      for (const text of [failure.message, failure.stack ?? '', JSON.stringify(failure), inspect(failure, { depth: null, showHidden: true })]) expectNoSecret(text);
    }

    expect(lines).toHaveLength(3);
    for (const line of lines) {
      expectNoSecret(line);
      expect(JSON.parse(line)).toMatchObject({ error_code: 'provider_auth', msg: 'AI call failed' });
    }
  });
});

describe('keys registered in the workspace', () => {
  const workspaceKey = `wsk-${randomUUID()}`;
  const workspaceUrl = `http://user:password-${randomUUID()}@ollama.local:11434`;
  const hidden = (value: string) => ({ reveal: () => value, toJSON: () => '[secret]', [inspect.custom]: () => '[secret]' });
  const config: AiWorkspaceConfig = {
    workspaceId: context.workspaceId,
    revision: 1,
    secretsKey: 'configured',
    brainAbilities: DEFAULT_BRAIN_ABILITIES,
    credentials: {
      anthropic: { state: 'ok', secret: hidden(workspaceKey), setAt: '2026-11-21T12:00:00.000Z' },
      ollama: { state: 'ok', secret: hidden(workspaceUrl), setAt: '2026-11-21T12:00:00.000Z' },
    },
    appModels: { cloud: { provider: 'anthropic', model: 'claude-haiku-5-5' }, local: null },
  };
  const resolver = createAiRuntimeResolver({ env: readAiEnv({ ANTHROPIC_API_KEY: keys.anthropic }), loadModule: loadSdkModule, fetch: echoingFetch });
  const runtime = resolver.runtimeFor(config);

  function expectNoWorkspaceSecret(text: string): void {
    for (const secret of [workspaceKey, workspaceUrl, workspaceUrl.slice(7, 40)]) expect(text).not.toContain(secret);
  }

  it('[ai:workspace-key-out-of-log] the JSON and the `inspect` of the resolver, of the runtime and of the configuration do not show the workspace key', () => {
    for (const value of [resolver, runtime, config, runtime.providers, resolver.describe(config)]) {
      expectNoWorkspaceSecret(JSON.stringify(value));
      expectNoWorkspaceSecret(inspect(value, { depth: null, showHidden: true }));
    }
    expect(runtime.provider('anthropic')?.unavailable).toBeNull();
  });

  it('[ai:workspace-key-out-of-log] a 401 that echoes the workspace key becomes only `provider_auth`: neither the error nor the log carries it', async () => {
    const lines: string[] = [];
    const logger = createLogger({ destination: { write: (line) => lines.push(line) } });

    const failure = await guardedCall({
      runtime,
      budget,
      context,
      operation: 'generate',
      provider: 'anthropic',
      model: 'claude-haiku-5-5',
      feature: 'chat',
      inputCharacters: 2,
      logger,
      run: async ({ model, signal }) => {
        const result = await model.doGenerate({ prompt: [{ role: 'user', content: [{ type: 'text', text: 'oi' }] }], abortSignal: signal });
        return { value: result, usage: { inputTokens: 1, outputTokens: 1 } };
      },
    }).then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(failure).toMatchObject({ name: 'AiCallError', code: 'provider_auth' });
    if (!(failure instanceof Error)) throw new Error('should fail with an Error');
    for (const text of [failure.message, failure.stack ?? '', JSON.stringify(failure), inspect(failure, { depth: null, showHidden: true }), ...lines]) expectNoWorkspaceSecret(text);
    expect(lines).toHaveLength(1);
  });
});
