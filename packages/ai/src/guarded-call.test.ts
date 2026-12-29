import { randomUUID } from 'node:crypto';
import type { AiProviderId, ReserveAiCallInput } from '@physalis/contracts';
import { ALLOWED_ATTRIBUTES, GEN_AI_CONTENT_ATTRIBUTES, METRIC_NAMES } from '@physalis/telemetry';
import { installMetrics } from '@physalis/telemetry/testing';
import { trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { catalogModel, costMicros, estimateCostMicros } from './catalog.ts';
import { readAiEnv } from './env.ts';
import { fakeAnswer, fakeTokens } from './fake.ts';
import { AiCallError, AiModelNotInCatalogError } from './errors.ts';
import { guardedCall, RESERVATION_GRACE_SECONDS, type AiBudgetPort, type GuardedGenerate } from './guarded-call.ts';
import { createAiRuntime } from './runtime.ts';

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });

beforeAll(() => {
  trace.setGlobalTracerProvider(provider);
});

afterAll(async () => {
  await provider.shutdown();
  trace.disable();
});

beforeEach(() => {
  exporter.reset();
});

afterEach(() => {
  vi.useRealTimers();
});

const context = { workspaceId: randomUUID(), actorId: randomUUID() };
const NOW = new Date('2026-11-17T15:00:00.000Z');
const SECRET_PROMPT = 'Text of the confidential request from the user';

class Refusal extends Error {}

function memoryBudget(failures: { reserve?: Error; settle?: Error; release?: Error } = {}) {
  const calls: string[] = [];
  const reserved: ReserveAiCallInput[] = [];
  const settled: { usageId: string; costMicros: number; inputTokens: number; outputTokens: number }[] = [];
  const released: { usageId: string; errorCode: string }[] = [];
  const port: AiBudgetPort = {
    reserveAiCall: (_context, input) => {
      calls.push('reserve');
      reserved.push(input);
      if (failures.reserve !== undefined) return Promise.reject(failures.reserve);
      return Promise.resolve({ usageId: input.callId, provider: input.provider, day: '2026-11-17', reservedMicros: input.estimateMicros, expiresAt: '2026-11-17T15:03:00.000Z' });
    },
    settleAiCall: (_context, usageId, input) => {
      calls.push('settle');
      settled.push({ usageId, ...input });
      if (failures.settle !== undefined) return Promise.reject(failures.settle);
      return Promise.resolve({ usageId, state: 'settled', chargedMicros: input.costMicros });
    },
    releaseAiCall: (_context, usageId, input) => {
      calls.push('release');
      released.push({ usageId, errorCode: input.errorCode });
      if (failures.release !== undefined) return Promise.reject(failures.release);
      return Promise.resolve({ usageId, state: 'released' });
    },
  };
  return { port, calls, reserved, settled, released };
}

const fakeRuntime = (extra: Record<string, string> = {}) => createAiRuntime({ env: readAiEnv({ AI_PROVIDER: 'fake', ...extra }) });
const prompt = [{ role: 'user' as const, content: [{ type: 'text' as const, text: SECRET_PROMPT }] }];

function generate(
  budget: AiBudgetPort,
  calls: string[],
  overrides: { runtime?: ReturnType<typeof fakeRuntime>; provider?: AiProviderId; model?: string; signal?: AbortSignal; scope?: string[]; run?: GuardedGenerate<unknown>['run'] } = {},
) {
  return guardedCall({
    runtime: overrides.runtime ?? fakeRuntime(),
    budget,
    context,
    operation: 'generate',
    provider: overrides.provider ?? 'fake',
    model: overrides.model ?? 'fake-chat',
    feature: 'chat',
    inputCharacters: SECRET_PROMPT.length,
    now: () => NOW,
    ...(overrides.signal === undefined ? {} : { signal: overrides.signal }),
    ...(overrides.scope === undefined ? {} : { scopeSpaceIds: overrides.scope }),
    run:
      overrides.run ??
      (async ({ model, signal }) => {
        calls.push('run');
        const result = await model.doGenerate({ prompt, abortSignal: signal });
        return { value: result.content, usage: { inputTokens: result.usage.inputTokens.total ?? 0, outputTokens: result.usage.outputTokens.total ?? 0 }, finishReason: result.finishReason.unified };
      }),
  });
}

describe('guarded call', () => {
  it('[ai:guarded-call] reservation, call and settlement, in this order, with the catalog estimate and the token cost', async () => {
    const { port, calls, reserved, settled } = memoryBudget();
    const callId = randomUUID();
    const outcome = await guardedCall({
      runtime: fakeRuntime({ AI_MAX_IN_FLIGHT: '4', AI_CALL_TIMEOUT_SECONDS: '30', AI_DAILY_LIMIT_USD: '2' }),
      budget: port,
      context,
      operation: 'generate',
      provider: 'fake',
      model: 'fake-chat',
      feature: 'chat',
      inputCharacters: 300,
      scopeSpaceIds: ['019a0000-0000-7000-8000-000000001001'],
      callId,
      now: () => NOW,
      run: async ({ model, catalog }) => {
        calls.push('run');
        const result = await model.doGenerate({ prompt, maxOutputTokens: catalog.maxOutputTokens });
        return { value: result.content, usage: { inputTokens: 100, outputTokens: 50 }, finishReason: 'stop' };
      },
    });

    const catalog = catalogModel('fake', 'fake-chat');
    if (catalog === undefined) throw new Error('no model');
    expect(calls).toEqual(['reserve', 'run', 'settle']);
    expect(reserved).toEqual([
      {
        callId,
        provider: 'fake',
        providerKind: 'cloud',
        model: 'fake-chat',
        feature: 'chat',
        estimateMicros: estimateCostMicros(catalog, 300),
        scopeSpaceIds: ['019a0000-0000-7000-8000-000000001001'],
        limitMicros: 2_000_000,
        maxInFlight: 4,
        expiresInSeconds: 30 + RESERVATION_GRACE_SECONDS,
      },
    ]);
    expect(settled).toEqual([{ usageId: callId, costMicros: costMicros(catalog, { inputTokens: 100, outputTokens: 50 }), inputTokens: 100, outputTokens: 50 }]);
    expect(outcome.callId).toBe(callId);
    expect(outcome.costMicros).toBe(200);
    expect(outcome.value).toEqual([{ type: 'text', text: fakeAnswer(SECRET_PROMPT) }]);
  });

  it('[ai:guarded-call] the call id, the scope and the clock have defaults; the local provider reserves as `local`', async () => {
    const { port, calls, reserved } = memoryBudget();
    const outcome = await guardedCall({
      runtime: fakeRuntime(),
      budget: port,
      context,
      operation: 'generate',
      provider: 'fake_local',
      model: 'fake-local-chat',
      feature: 'chat',
      inputCharacters: 10,
      run: () => Promise.resolve({ value: 'ok', usage: { inputTokens: 1, outputTokens: 1 } }),
    });
    expect(calls).toEqual(['reserve', 'settle']);
    expect(outcome.callId).toMatch(/^[0-9a-f-]{36}$/);
    expect(reserved[0]).toMatchObject({ providerKind: 'local', scopeSpaceIds: [], callId: outcome.callId });
    expect(outcome.costMicros).toBe(0);
  });

  it('[ai:guarded-call] a provider failure releases the reservation with the code and propagates only the `AiCallError`', async () => {
    const { port, calls, released } = memoryBudget();
    const failure = await generate(port, calls, { run: () => Promise.reject(Object.assign(new Error('sk-secret-of-the-key'), { statusCode: 503 })) }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(AiCallError);
    expect(failure).toMatchObject({ code: 'provider_unavailable' });
    expect(calls).toEqual(['reserve', 'release']);
    expect(released.map((entry) => entry.errorCode)).toEqual(['provider_unavailable']);
    expect(String(failure)).not.toContain('sk-secret');
  });

  it('[ai:guarded-call] the abort by whoever requested it releases with `aborted`, and the signal that `run` receives also aborts', async () => {
    const { port, calls, released } = memoryBudget();
    const controller = new AbortController();
    let seen: AbortSignal | undefined;
    const pending = generate(port, calls, {
      signal: controller.signal,
      run: ({ signal }) => {
        seen = signal;
        calls.push('run');
        return new Promise<never>(() => undefined);
      },
    });
    await vi.waitFor(() => {
      expect(calls).toEqual(['reserve', 'run']);
    });
    expect(seen?.aborted).toBe(false);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: 'aborted' });
    expect(seen?.aborted).toBe(true);
    expect(released.map((entry) => entry.errorCode)).toEqual(['aborted']);
  });

  it('[ai:guarded-call] a request aborted while the reservation is being made aborts `run` and releases with `aborted`, without waiting for the deadline', async () => {
    const budget = memoryBudget();
    const controller = new AbortController();
    const port: AiBudgetPort = {
      ...budget.port,
      reserveAiCall: async (ctx, input, now) => {
        const reservation = await budget.port.reserveAiCall(ctx, input, now);
        controller.abort();
        return reservation;
      },
    };
    let seen: AbortSignal | undefined;
    const pending = generate(port, budget.calls, {
      signal: controller.signal,
      run: ({ signal }) => {
        seen = signal;
        return new Promise<never>(() => undefined);
      },
    });
    await expect(pending).rejects.toMatchObject({ code: 'aborted' });
    expect(seen?.aborted).toBe(true);
    expect(budget.released.map((entry) => entry.errorCode)).toEqual(['aborted']);
  });

  it('[ai:guarded-call] a request that is already aborted fails before reserving', async () => {
    const { port, calls } = memoryBudget();
    const controller = new AbortController();
    controller.abort();
    await expect(generate(port, calls, { signal: controller.signal })).rejects.toMatchObject({ code: 'aborted' });
    expect(calls).toEqual([]);
  });

  it('[ai:guarded-call] an exceeded deadline releases with `timeout`, even if `run` ignores the signal', async () => {
    vi.useFakeTimers();
    const { port, calls, released } = memoryBudget();
    const runtime = fakeRuntime({ AI_CALL_TIMEOUT_SECONDS: '5' });
    const pending = guardedCall({
      runtime,
      budget: port,
      context,
      operation: 'embed',
      provider: 'fake',
      model: 'fake-embedding',
      feature: 'embedding',
      inputCharacters: 5,
      now: () => NOW,
      run: () => {
        calls.push('run');
        return new Promise<never>(() => undefined);
      },
    });
    const assertion = expect(pending).rejects.toMatchObject({ code: 'timeout' });
    await vi.advanceTimersByTimeAsync(4_999);
    expect(released).toEqual([]);
    await vi.advanceTimersByTimeAsync(2);
    await assertion;
    expect(calls).toEqual(['reserve', 'run', 'release']);
    expect(released.map((entry) => entry.errorCode)).toEqual(['timeout']);
  });

  it('[ai:guarded-call] a refused reservation propagates the budget error and the model is not even called, without releasing anything', async () => {
    const refusal = new Refusal('daily cap');
    const { port, calls } = memoryBudget({ reserve: refusal });
    await expect(generate(port, calls)).rejects.toBe(refusal);
    expect(calls).toEqual(['reserve']);
  });

  it('[ai:guarded-call] if the release fails, the failure of the call is the one that propagates; if the settlement fails, the budget error propagates as it is, without releasing', async () => {
    const releaseFails = memoryBudget({ release: new Error('database down') });
    await expect(generate(releaseFails.port, releaseFails.calls, { run: () => Promise.reject(new Error('it broke')) })).rejects.toMatchObject({ code: 'provider_error' });
    expect(releaseFails.calls).toEqual(['reserve', 'release']);

    const refusal = new Refusal('reservation already claimed');
    const settleFails = memoryBudget({ settle: refusal });
    await expect(generate(settleFails.port, settleFails.calls)).rejects.toBe(refusal);
    expect(settleFails.calls).toEqual(['reserve', 'run', 'settle']);
  });

  it('[ai:guarded-call] an unavailable provider, a model outside the catalog or of another type fail before reserving', async () => {
    const { port, calls } = memoryBudget();
    const auto = createAiRuntime({ env: readAiEnv({}) });
    await expect(generate(port, calls, { runtime: auto, provider: 'anthropic', model: 'claude-sonnet-5-5' })).rejects.toMatchObject({ code: 'provider_unavailable' });
    await expect(generate(port, calls, { model: 'model-that-does-not-exist' })).rejects.toBeInstanceOf(AiModelNotInCatalogError);
    await expect(generate(port, calls, { model: 'fake-embedding' })).rejects.toBeInstanceOf(AiModelNotInCatalogError);
    await expect(generate(port, calls, { provider: 'openai' })).rejects.toBeInstanceOf(AiModelNotInCatalogError);
    await expect(
      guardedCall({
        runtime: fakeRuntime(),
        budget: port,
        context,
        operation: 'embed',
        provider: 'fake',
        model: 'fake-chat',
        feature: 'embedding',
        inputCharacters: 1,
        run: () => Promise.reject(new Error('should not run')),
      }),
    ).rejects.toBeInstanceOf(AiModelNotInCatalogError);
    expect(calls).toEqual([]);
  });

  it('[ai:opus-blocked] the blocked model is refused as outside the catalog, before reserving and before calling the model', async () => {
    const { port, calls } = memoryBudget();
    const anthropic = createAiRuntime({ env: readAiEnv({ ANTHROPIC_API_KEY: `key-${randomUUID()}` }) });
    await expect(generate(port, calls, { runtime: anthropic, provider: 'anthropic', model: 'claude-opus-5-5' })).rejects.toBeInstanceOf(AiModelNotInCatalogError);
    expect(calls).toEqual([]);
  });

  it('[ai:guarded-call] the embedding passes the embedding model to `run`', async () => {
    const { port, calls, settled } = memoryBudget();
    const outcome = await guardedCall({
      runtime: fakeRuntime(),
      budget: port,
      context,
      operation: 'embed',
      provider: 'fake',
      model: 'fake-embedding',
      feature: 'embedding',
      inputCharacters: 11,
      now: () => NOW,
      run: async ({ model }) => {
        calls.push('run');
        const result = await model.doEmbed({ values: ['new contract'] });
        return { value: result.embeddings, usage: { inputTokens: result.usage?.tokens ?? 0, outputTokens: 0 } };
      },
    });
    expect(outcome.value[0]).toHaveLength(64);
    expect(calls).toEqual(['reserve', 'run', 'settle']);
    expect(settled[0]).toMatchObject({ inputTokens: 3, outputTokens: 0 });
  });
});

describe('call span', () => {
  it('[ai:call-span-gen-ai] the `ai.generate` carries only `gen_ai.*` metadata, with no content and not even the request text', async () => {
    const { port, calls } = memoryBudget();
    await generate(port, calls);

    const [span] = exporter.getFinishedSpans();
    expect(span?.name).toBe('ai.generate');
    expect(span?.attributes).toEqual({
      workspace_id: context.workspaceId,
      session_id: 'none',
      feature: 'ai',
      'gen_ai.operation.name': 'chat',
      'gen_ai.provider.name': 'fake',
      'gen_ai.request.model': 'fake-chat',
      'gen_ai.usage.input_tokens': fakeTokens(SECRET_PROMPT.length),
      'gen_ai.usage.output_tokens': fakeTokens(fakeAnswer(SECRET_PROMPT).length),
      'gen_ai.response.finish_reasons': ['stop'],
    });
    for (const key of Object.keys(span?.attributes ?? {})) expect(ALLOWED_ATTRIBUTES.has(key)).toBe(true);
    for (const key of Object.values(GEN_AI_CONTENT_ATTRIBUTES)) expect(span?.attributes).not.toHaveProperty(key);
    expect(JSON.stringify({ attributes: span?.attributes, events: span?.events, status: span?.status })).not.toContain('confidential');
  });

  it('[ai:call-span-gen-ai] the `ai.embed` uses the `embeddings` operation, the context session and no finish reason when there is none', async () => {
    const { port } = memoryBudget();
    await guardedCall({
      runtime: fakeRuntime(),
      budget: port,
      context: { ...context, sessionId: 'session-1' },
      operation: 'embed',
      provider: 'fake_local',
      model: 'fake-local-embedding',
      feature: 'embedding',
      inputCharacters: 3,
      run: () => Promise.resolve({ value: [], usage: { inputTokens: 1, outputTokens: 0 } }),
    });
    const [span] = exporter.getFinishedSpans();
    expect(span?.name).toBe('ai.embed');
    expect(span?.attributes).toMatchObject({ session_id: 'session-1', 'gen_ai.operation.name': 'embeddings', 'gen_ai.provider.name': 'fake_local' });
    expect(span?.attributes).not.toHaveProperty('gen_ai.response.finish_reasons');
  });
});

describe('call metrics', () => {
  const installed = installMetrics();
  afterAll(async () => {
    await installed.dispose();
  });
  beforeEach(() => {
    installed.reset();
  });

  const LABELS = { 'gen_ai.operation.name': 'chat', 'gen_ai.provider.name': 'fake', 'gen_ai.request.model': 'fake-chat', 'physalis.feature': 'chat' };

  it('[ai:metric-gen-ai] success records the input and output tokens, the duration and the settled cost, the same number written to the budget', async () => {
    const { port, calls, settled } = memoryBudget();
    const outcome = await generate(port, calls, {
      run: () => Promise.resolve({ value: 'ok', usage: { inputTokens: 100, outputTokens: 50 }, finishReason: 'stop' }),
    });

    const snapshot = await installed.collect();
    expect(snapshot.points(METRIC_NAMES.genAiTokenUsage)).toEqual([
      { attributes: { ...LABELS, 'gen_ai.token.type': 'input' }, count: 1, sum: 100 },
      { attributes: { ...LABELS, 'gen_ai.token.type': 'output' }, count: 1, sum: 50 },
    ]);
    expect(snapshot.points(METRIC_NAMES.aiCost)).toEqual([
      { attributes: { 'gen_ai.provider.name': 'fake', 'gen_ai.request.model': 'fake-chat', 'physalis.feature': 'chat' }, value: outcome.costMicros },
    ]);
    expect(outcome.costMicros).toBe(settled[0]?.costMicros);
    expect(outcome.costMicros).toBeGreaterThan(0);
    const [duration] = snapshot.points(METRIC_NAMES.genAiOperationDuration);
    expect(duration?.attributes).toEqual(LABELS);
    expect(duration?.count).toBe(1);
    expect(duration?.sum).toBeGreaterThanOrEqual(0);
  });

  it('[ai:metric-gen-ai] a provider failure records the duration with error.type and no tokens or cost', async () => {
    const { port, calls } = memoryBudget();
    await generate(port, calls, { run: () => Promise.reject(Object.assign(new Error('x'), { statusCode: 503 })) }).catch(() => undefined);

    const snapshot = await installed.collect();
    expect(snapshot.points(METRIC_NAMES.genAiOperationDuration)).toMatchObject([{ attributes: { ...LABELS, 'error.type': 'provider_unavailable' }, count: 1 }]);
    expect(snapshot.points(METRIC_NAMES.genAiTokenUsage)).toEqual([]);
    expect(snapshot.points(METRIC_NAMES.aiCost)).toEqual([]);
  });

  it('[ai:metric-gen-ai] a failure after completed steps records the duration with error.type and the charged spend', async () => {
    const { port } = memoryBudget();
    const failure = await guardedCall({
      runtime: fakeRuntime(),
      budget: port,
      context,
      operation: 'generate',
      provider: 'fake',
      model: 'fake-chat',
      feature: 'chat',
      inputCharacters: 10,
      now: () => NOW,
      partialUsage: () => ({ inputTokens: 30, outputTokens: 20 }),
      run: () => Promise.reject(new Error('cut off')),
    }).catch((error: unknown) => error);

    const snapshot = await installed.collect();
    expect(failure).toBeInstanceOf(Error);
    expect(snapshot.total(METRIC_NAMES.genAiTokenUsage)).toBe(2);
    expect(snapshot.points(METRIC_NAMES.genAiTokenUsage).map((point) => point.sum)).toEqual([30, 20]);
    expect(snapshot.total(METRIC_NAMES.aiCost)).toBeGreaterThan(0);
    expect(snapshot.points(METRIC_NAMES.genAiOperationDuration)).toHaveLength(1);
  });

  it('[ai:metric-gen-ai] a failure after completed steps whose settlement also fails releases the reservation and records no spend', async () => {
    const { port, released } = memoryBudget({ settle: new Error('database down') });
    const failure = await guardedCall({
      runtime: fakeRuntime(),
      budget: port,
      context,
      operation: 'generate',
      provider: 'fake',
      model: 'fake-chat',
      feature: 'chat',
      inputCharacters: 10,
      now: () => NOW,
      partialUsage: () => ({ inputTokens: 30, outputTokens: 20 }),
      run: () => Promise.reject(new Error('cut off')),
    }).catch((error: unknown) => error);

    const snapshot = await installed.collect();
    expect(failure).toBeInstanceOf(AiCallError);
    expect(released).toHaveLength(1);
    expect(snapshot.points(METRIC_NAMES.genAiTokenUsage)).toEqual([]);
    expect(snapshot.points(METRIC_NAMES.aiCost)).toEqual([]);
    expect(snapshot.points(METRIC_NAMES.genAiOperationDuration)).toHaveLength(1);
  });

  it('[ai:metric-gen-ai] a refused reservation records no duration, token or cost: the model was not even called', async () => {
    const { port, calls } = memoryBudget({ reserve: new Refusal('daily cap') });
    await generate(port, calls).catch(() => undefined);

    expect((await installed.collect()).names()).toEqual([]);
  });

  it('[ai:metric-gen-ai] the embedding records only the input tokens, with the embeddings operation', async () => {
    const { port } = memoryBudget();
    await guardedCall({
      runtime: fakeRuntime(),
      budget: port,
      context,
      operation: 'embed',
      provider: 'fake',
      model: 'fake-embedding',
      feature: 'embedding',
      inputCharacters: 11,
      now: () => NOW,
      run: () => Promise.resolve({ value: [], usage: { inputTokens: 4, outputTokens: 0 } }),
    });

    const snapshot = await installed.collect();
    expect(snapshot.points(METRIC_NAMES.genAiTokenUsage)).toEqual([
      { attributes: { 'gen_ai.operation.name': 'embeddings', 'gen_ai.provider.name': 'fake', 'gen_ai.request.model': 'fake-embedding', 'physalis.feature': 'embedding', 'gen_ai.token.type': 'input' }, count: 1, sum: 4 },
    ]);
  });
});
