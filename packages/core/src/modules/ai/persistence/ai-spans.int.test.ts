import { ALLOWED_ATTRIBUTES } from '@physalis/telemetry';
import { createCoreFixture, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider, type ReadableSpan } from '@opentelemetry/sdk-trace';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;

beforeAll(async () => {
  trace.setGlobalTracerProvider(provider);
  testDb = await openTestDb();
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
  await provider.shutdown();
  trace.disable();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'AI budget spans workspace');
  exporter.reset();
});

const NOW = new Date('2026-11-17T15:00:00.000Z');
const MODEL = 'model-secret-xyz';
const AI_SPANS = ['ai_budget.reserve', 'ai_budget.settle', 'ai_budget.release', 'ai_usage.read', 'ai_policy.set', 'ai_policy.list', 'ai_policy.local_only_lists'];
const aiSpans = (): ReadableSpan[] => exporter.getFinishedSpans().filter((span) => AI_SPANS.includes(span.name));

function exported(span: ReadableSpan): string {
  return JSON.stringify({ name: span.name, attributes: span.attributes, events: span.events, links: span.links, status: span.status });
}

function reserveInput(overrides: { provider?: 'anthropic' | 'ollama'; estimateMicros?: number; limitMicros?: number } = {}) {
  return {
    callId: randomUUID(),
    provider: overrides.provider ?? 'anthropic',
    providerKind: overrides.provider === 'ollama' ? ('local' as const) : ('cloud' as const),
    model: MODEL,
    feature: 'chat',
    estimateMicros: overrides.estimateMicros ?? 1_234_567,
    scopeSpaceIds: [],
    limitMicros: overrides.limitMicros ?? 9_000_000,
    maxInFlight: 3,
    expiresInSeconds: 120,
  };
}

describe('AI budget spans', () => {
  it('[ai:budget-spans] reservation, settlement, release, reads and policy only carry allowed attributes, without model, text, cost or call id', async () => {
    const reserved = await core.reserveAiCall(fx.ctx, reserveInput(), NOW);
    await core.settleAiCall(fx.ctx, reserved.usageId, { costMicros: 777_777, inputTokens: 11, outputTokens: 22 }, NOW);
    const released = await core.reserveAiCall(fx.ctx, reserveInput({ provider: 'ollama' }), NOW);
    await core.releaseAiCall(fx.ctx, released.usageId, { errorCode: 'timeout' }, NOW);
    await core.getAiUsage(fx.ctx, { now: NOW });
    await core.setSpaceAiPolicy(fx.ctx, fx.spaceId, { aiPolicy: 'local_only' }, randomUUID());
    await core.getAiPolicies(fx.ctx);

    const spans = aiSpans();
    expect(spans.map((span) => span.name)).toEqual([
      'ai_budget.reserve',
      'ai_budget.settle',
      'ai_budget.reserve',
      'ai_budget.release',
      'ai_usage.read',
      'ai_policy.set',
      'ai_policy.list',
    ]);
    for (const span of spans) {
      expect(span.attributes).toMatchObject({ workspace_id: fx.workspaceId, session_id: 'none', feature: 'ai' });
      for (const key of Object.keys(span.attributes)) expect(ALLOWED_ATTRIBUTES.has(key)).toBe(true);
      for (const content of [MODEL, '1234567', '777777', reserved.usageId, released.usageId, 'timeout', fx.spaceId]) expect(exported(span)).not.toContain(content);
    }
    expect(spans.map((span) => span.attributes['ai.outcome'])).toEqual(['reserved', 'settled', 'reserved', 'released', undefined, undefined, undefined]);
    expect(spans[0]?.attributes).toMatchObject({ 'ai.provider': 'anthropic', 'ai.provider_kind': 'cloud' });
    expect(spans[2]?.attributes).toMatchObject({ 'ai.provider': 'ollama', 'ai.provider_kind': 'local' });
    expect(spans[4]?.attributes['ai.result_count']).toBe(2);
  });

  it('[ai:budget-spans] the refusal and the replay appear only as an enum result', async () => {
    const input = reserveInput({ estimateMicros: 500, limitMicros: 600 });
    await core.reserveAiCall(fx.ctx, input, NOW);
    await core.reserveAiCall(fx.ctx, input, NOW);
    await expect(core.reserveAiCall(fx.ctx, reserveInput({ estimateMicros: 500, limitMicros: 600 }), NOW)).rejects.toMatchObject({ error: { reason: 'ai_daily_limit' } });

    const outcomes = aiSpans().map((span) => span.attributes['ai.outcome']);
    expect(outcomes).toEqual(['reserved', 'replayed', 'ai_daily_limit']);
    for (const span of aiSpans()) expect(exported(span)).not.toContain(MODEL);
  });
});
