import { ActorId, forbidden, type ExecutionContextInput } from '@physalis/contracts';
import { SPAN_NAMES } from '@physalis/telemetry';
import {
  createCoreFixture,
  domainErrorOf,
  grantAgentSession,
  idempotencyEntries,
  openTestDb,
  structureSnapshot,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { DomainFailure } from '../domain/errors.ts';
import { FEATURES } from './spans.ts';
import { executeIdempotentWrite, NO_EXISTING_TARGET, prepareNothing } from './write-pipeline.ts';

let testDb: TestDb;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb();
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the pipeline');
});

const OPERATION = 'pipeline_probe';
const Stored = z.object({ value: z.string() });
const key = () => `pipeline-${randomUUID()}`;

describe('replay effect', () => {
  function replayWrite(ctx: ExecutionContextInput, idempotencyKey: string, value: string) {
    return executeIdempotentWrite(testDb.db, ctx, idempotencyKey, {
      access: 'person',
      span: SPAN_NAMES.taskCreate,
      feature: FEATURES.tasks,
      operation: OPERATION,
      normalize: () => ({ value }),
      hash: (request) => request,
      storedSchema: Stored,
      prepare: prepareNothing,
      run: () => Promise.resolve({ replay: { value: `existing-${value}` } }),
    });
  }

  it('stores the replay response under the new key and returns it as replayed, and a repetition returns it again', async () => {
    const idempotencyKey = key();
    const first = await replayWrite(fx.ctx, idempotencyKey, 'a');
    expect(first).toEqual({ replayed: true, response: { value: 'existing-a' } });
    expect(await idempotencyEntries(testDb.db, fx.workspaceId)).toEqual([
      { actorId: fx.actorId, operation: OPERATION, key: idempotencyKey, response: { value: 'existing-a' } },
    ]);

    const again = await replayWrite(fx.ctx, idempotencyKey, 'a');
    expect(again).toEqual({ replayed: true, response: { value: 'existing-a' } });
  });

  it('refuses another request under the same key with conflict idempotency', async () => {
    const idempotencyKey = key();
    await replayWrite(fx.ctx, idempotencyKey, 'a');
    expect(await domainErrorOf(replayWrite(fx.ctx, idempotencyKey, 'b'))).toEqual({ kind: 'conflict', reason: 'idempotency' });
  });
});

describe('agent mode', () => {
  const NOW = new Date();

  function agentWrite(ctx: ExecutionContextInput, idempotencyKey: string) {
    return executeIdempotentWrite(testDb.db, ctx, idempotencyKey, {
      access: 'agent',
      scopes: ['docs:write'],
      now: NOW,
      span: SPAN_NAMES.taskCreate,
      feature: FEATURES.agents,
      operation: OPERATION,
      normalize: () => ({ value: 'note' }),
      hash: (request) => request,
      storedSchema: Stored,
      tokenTargets: NO_EXISTING_TARGET,
      prepare: () => Promise.resolve('prepared'),
      run: async ({ gate, prepared }) => {
        await gate.authorize();
        const response = { value: `${prepared}:${gate.lock.period.id}` };
        return { stored: response, fresh: response };
      },
    });
  }

  it('enters the work period of the agent, checks the scope and stores the response', async () => {
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId, now: NOW });
    const idempotencyKey = key();
    const outcome = await agentWrite(grant.ctx, idempotencyKey);
    expect(outcome).toEqual({ replayed: false, response: { value: `prepared:${grant.sessionId}` } });

    const again = await agentWrite(grant.ctx, idempotencyKey);
    expect(again).toEqual({ replayed: true, response: { value: `prepared:${grant.sessionId}` } });
  });

  it('refuses a person with forbidden before claiming the key', async () => {
    expect(await domainErrorOf(agentWrite(fx.ctx, key()))).toEqual({ kind: 'forbidden' });
    expect(await idempotencyEntries(testDb.db, fx.workspaceId)).toEqual([]);
  });

  it('refuses an agent with no valid connection, and one without the scope naming it, and undoes the key claim', async () => {
    const ctx = { workspaceId: fx.workspaceId, actorId: fx.agentActorId, tokenId: randomUUID() };
    expect(await domainErrorOf(agentWrite(ctx, key()))).toEqual({ kind: 'forbidden' });
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId, scopes: ['tasks:write'], now: NOW });
    expect(await domainErrorOf(agentWrite(grant.ctx, key()))).toEqual({ kind: 'forbidden', scope: 'docs:write' });
    expect((await idempotencyEntries(testDb.db, fx.workspaceId)).filter((entry) => entry.operation === OPERATION)).toEqual([]);
  });
});

describe('delegated mode and refuse effect', () => {
  interface Calls {
    admit: number;
    run: number;
  }

  function delegatedWrite(ctx: ExecutionContextInput, idempotencyKey: string, value: string, calls: Calls, refuseAdmit = false) {
    return executeIdempotentWrite(testDb.db, ctx, idempotencyKey, {
      access: 'delegated',
      span: SPAN_NAMES.taskCreate,
      feature: FEATURES.chat,
      operation: OPERATION,
      normalize: () => ({ value }),
      hash: (request) => request,
      storedSchema: Stored,
      prepare: prepareNothing,
      admit: (_tx, admitCtx, request) => {
        calls.admit += 1;
        if (refuseAdmit) return Promise.reject(new DomainFailure(forbidden()));
        expect(admitCtx.actorId).toBe(fx.actorId);
        expect(request).toEqual({ value });
        return Promise.resolve(ActorId.parse(fx.agentActorId));
      },
      run: async ({ claimActorId, scope, recordActivity }) => {
        calls.run += 1;
        expect(scope).toEqual({ workspaceId: fx.workspaceId, actorId: fx.agentActorId, operation: OPERATION, key: idempotencyKey });
        await recordActivity({ operation: OPERATION, itemId: null, before: null, after: { value }, revision: null, sessionId: null });
        if (value === 'refused') return { refuse: { value: `refused-by-${claimActorId}` } };
        const response = { value: `${value}-by-${claimActorId}` };
        return { stored: response, fresh: response };
      },
    });
  }

  it('runs the write checks before the claim and claims the key under the actor they return', async () => {
    const calls: Calls = { admit: 0, run: 0 };
    const idempotencyKey = key();
    const first = await delegatedWrite(fx.ctx, idempotencyKey, 'a', calls);
    expect(first).toEqual({ replayed: false, response: { value: `a-by-${fx.agentActorId}` } });
    expect(await idempotencyEntries(testDb.db, fx.workspaceId)).toEqual([
      { actorId: fx.agentActorId, operation: OPERATION, key: idempotencyKey, response: { value: `a-by-${fx.agentActorId}` } },
    ]);

    const again = await delegatedWrite(fx.ctx, idempotencyKey, 'a', calls);
    expect(again).toEqual({ replayed: true, response: { value: `a-by-${fx.agentActorId}` } });
    expect(calls).toEqual({ admit: 2, run: 1 });
    expect((await structureSnapshot(testDb.db, fx.workspaceId)).activity).toBe(1);
  });

  it('refuses in the write checks before claiming the key', async () => {
    const calls: Calls = { admit: 0, run: 0 };
    expect(await domainErrorOf(delegatedWrite(fx.ctx, key(), 'a', calls, true))).toEqual({ kind: 'forbidden' });
    expect(calls).toEqual({ admit: 1, run: 0 });
    expect(await idempotencyEntries(testDb.db, fx.workspaceId)).toEqual([]);
  });

  it('gives a refuse effect back as the result and rolls back the activity and the key claim', async () => {
    const calls: Calls = { admit: 0, run: 0 };
    const idempotencyKey = key();
    const refused = await delegatedWrite(fx.ctx, idempotencyKey, 'refused', calls);
    expect(refused).toEqual({ replayed: false, response: { value: `refused-by-${fx.agentActorId}` } });
    expect(await idempotencyEntries(testDb.db, fx.workspaceId)).toEqual([]);
    expect((await structureSnapshot(testDb.db, fx.workspaceId)).activity).toBe(0);

    const next = await delegatedWrite(fx.ctx, idempotencyKey, 'b', calls);
    expect(next).toEqual({ replayed: false, response: { value: `b-by-${fx.agentActorId}` } });
    expect(calls).toEqual({ admit: 2, run: 2 });
  });
});
