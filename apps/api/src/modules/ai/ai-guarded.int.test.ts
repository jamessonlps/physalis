import { catalogModel, costMicros, createAiRuntime, guardedCall, readAiEnv, type AiRuntime } from '@physalis/ai';
import { DomainFailure, createCore, type ApiCore } from '@physalis/core';
import { createCoreFixture, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;
let runtime: AiRuntime;

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db);
  runtime = createAiRuntime({ env: readAiEnv({ AI_PROVIDER: 'fake', AI_MAX_IN_FLIGHT: '3' }) });
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the guarded call');
});

const prompt = [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'Which tasks have no assignee?' }] }];

function generate(options: { provider?: 'fake' | 'fake_local'; model?: string; scope?: string[]; gate?: Promise<void>; fail?: boolean } = {}) {
  return guardedCall({
    runtime,
    budget: core,
    context: fx.ctx,
    operation: 'generate',
    provider: options.provider ?? 'fake',
    model: options.model ?? 'fake-chat',
    feature: 'chat',
    inputCharacters: 29,
    scopeSpaceIds: options.scope ?? [],
    run: async ({ model, signal }) => {
      await options.gate;
      if (options.fail === true) throw Object.assign(new Error('the provider went down'), { statusCode: 503 });
      const result = await model.doGenerate({ prompt, abortSignal: signal });
      return { value: result.content, usage: { inputTokens: result.usage.inputTokens.total ?? 0, outputTokens: result.usage.outputTokens.total ?? 0 }, finishReason: result.finishReason.unified };
    },
  });
}

async function budget(provider = 'fake') {
  const { rows } = await testDb.pool.query<{ reserved_micros: string; spent_micros: string; in_flight: number; calls: number }>(
    'SELECT reserved_micros, spent_micros, in_flight, calls FROM ai_budgets WHERE workspace_id = $1 AND provider = $2',
    [fx.workspaceId, provider],
  );
  return rows.map((row) => ({ reserved: Number(row.reserved_micros), spent: Number(row.spent_micros), inFlight: row.in_flight, calls: row.calls }));
}

async function usageStates() {
  const { rows } = await testDb.pool.query<{ state: string; error_code: string | null; cost_micros: string | null }>(
    'SELECT state, error_code, cost_micros FROM ai_usage WHERE workspace_id = $1 ORDER BY created_at, id',
    [fx.workspaceId],
  );
  return rows.map((row) => ({ state: row.state, errorCode: row.error_code, cost: row.cost_micros === null ? null : Number(row.cost_micros) }));
}

async function domainErrorOf(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should refuse');
}

describe('guarded call against the real core', () => {
  it('[ai:guarded-call-in-core] the call settles in the budget the catalog cost, by the tokens the provider reported', async () => {
    const outcome = await generate();

    const catalog = catalogModel('fake', 'fake-chat');
    if (catalog === undefined) throw new Error('no model');
    const answer = outcome.value;
    expect(Array.isArray(answer)).toBe(true);
    const [row] = await budget();
    expect(row).toMatchObject({ reserved: 0, inFlight: 0, calls: 1 });
    expect(row?.spent).toBe(outcome.costMicros);
    expect(outcome.costMicros).toBe(costMicros(catalog, { inputTokens: Math.ceil(29 / 4), outputTokens: Math.ceil(('I found the open tasks with no assignee. This is a test reply from the fake provider.').length / 4) }));
    expect(await usageStates()).toEqual([{ state: 'settled', errorCode: null, cost: outcome.costMicros }]);
  });

  it('[ai:guarded-call-in-core] the provider failure releases the reservation with the code and spends nothing', async () => {
    const failure = await generate({ fail: true }).catch((error: unknown) => error);

    expect(failure).toMatchObject({ name: 'AiCallError', code: 'provider_unavailable' });
    expect(await budget()).toEqual([{ reserved: 0, spent: 0, inFlight: 0, calls: 1 }]);
    expect(await usageStates()).toEqual([{ state: 'released', errorCode: 'provider_unavailable', cost: null }]);
  });

  it('[ai:guarded-call-in-core] 5 parallel calls over a limit of 3 in flight leave 2 refused, and the 3 that passed settle', async () => {
    let open: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    let rejected = 0;
    const calls = Array.from({ length: 5 }, () =>
      generate({ gate }).then(
        (outcome) => ({ outcome }),
        (error: unknown) => {
          rejected += 1;
          return { error };
        },
      ),
    );
    await expect.poll(async () => (await budget())[0]?.inFlight).toBe(3);
    await expect.poll(() => rejected).toBe(2);
    open();
    const results = await Promise.all(calls);

    const refused = results.flatMap((result) => ('error' in result ? [result.error] : []));
    expect(refused).toHaveLength(2);
    for (const error of refused) expect(error).toMatchObject({ error: { kind: 'conflict', reason: 'ai_too_many_calls' } });
    expect(results.filter((result) => 'outcome' in result)).toHaveLength(3);
    const [row] = await budget();
    expect(row).toMatchObject({ reserved: 0, inFlight: 0, calls: 3 });
    expect((await usageStates()).map((usage) => usage.state)).toEqual(['settled', 'settled', 'settled']);
  });

  it('[ai:guarded-call-in-core] the cloud is refused in a `local_only` space, without calling the model, while the local provider passes', async () => {
    await core.setSpaceAiPolicy(fx.ctx, fx.spaceId, { aiPolicy: 'local_only' }, randomUUID());
    let modelCalled = false;

    const cloud = await domainErrorOf(
      guardedCall({
        runtime,
        budget: core,
        context: fx.ctx,
        operation: 'generate',
        provider: 'fake',
        model: 'fake-chat',
        feature: 'chat',
        inputCharacters: 10,
        scopeSpaceIds: [fx.spaceId],
        run: () => {
          modelCalled = true;
          return Promise.resolve({ value: 'x', usage: { inputTokens: 1, outputTokens: 1 } });
        },
      }),
    );
    expect(cloud).toEqual({ kind: 'conflict', reason: 'ai_policy_local_only' });
    expect(modelCalled).toBe(false);
    expect(await budget()).toEqual([]);
    expect(await usageStates()).toEqual([]);

    const local = await generate({ provider: 'fake_local', model: 'fake-local-chat', scope: [fx.spaceId] });
    expect(local.costMicros).toBe(0);
    expect(await budget('fake_local')).toEqual([{ reserved: 0, spent: 0, inFlight: 0, calls: 1 }]);
  });
});
