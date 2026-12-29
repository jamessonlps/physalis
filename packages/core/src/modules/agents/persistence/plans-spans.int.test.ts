import { ALLOWED_ATTRIBUTES } from '@physalis/telemetry';
import { createCoreFixture, createList, createTaskViaCore, grantAgentSession, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { SpanStatusCode, trace } from '@opentelemetry/api';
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

const NOW = new Date('2026-11-19T15:00:00.000Z');
const SOON = new Date('2026-11-19T15:05:00.000Z');
const TITLE = 'Confidential contract Zephyrus';
const PLAN_TITLE = 'Reserved Plan Andromeda';
const LIST_NAME = 'Reserved List Orion';
const PLAN_SPANS = ['plan.propose', 'plan.list', 'plan.get', 'plan.approve', 'plan.reject'];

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
  fx = await createCoreFixture(testDb.db, 'Workspace for the plan spans');
});

function planSpans(): ReadableSpan[] {
  return exporter.getFinishedSpans().filter((span) => PLAN_SPANS.includes(span.name));
}

function exported(span: ReadableSpan): string {
  return JSON.stringify({ name: span.name, attributes: span.attributes, events: span.events, links: span.links, status: span.status });
}

describe('[core:plan-spans] plan spans', () => {
  it('[core:plan-spans] proposing, listing, reading, approving and rejecting carry workspace, session and the plans feature, without title, ref, list name or value; the activity keeps the trace', async () => {
    const one = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title: TITLE });
    const two = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title: TITLE });
    const target = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: LIST_NAME });
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId, now: NOW });
    exporter.reset();

    const { response: moving } = await core.proposePlan(grant.ctx, { kind: 'move', title: PLAN_TITLE, taskIds: [one.id], toListId: target.list.id }, randomUUID(), NOW);
    const { response: archiving } = await core.proposePlan(grant.ctx, { kind: 'archive', title: PLAN_TITLE, taskIds: [two.id] }, randomUUID(), NOW);
    await core.listPlans(fx.ctx, {}, SOON);
    await core.getPlan(fx.ctx, moving.id, SOON);
    await core.approvePlan(fx.ctx, moving.id, randomUUID(), SOON);
    await core.rejectPlan(fx.ctx, archiving.id, randomUUID(), SOON);

    const spans = planSpans();
    expect(spans.map((span) => span.name)).toEqual(['plan.propose', 'plan.propose', 'plan.list', 'plan.get', 'plan.approve', 'plan.reject']);
    for (const span of spans) {
      const sessionId = ['plan.propose', 'plan.approve', 'plan.reject'].includes(span.name) ? grant.sessionId : 'none';
      expect(span.attributes).toEqual({ workspace_id: fx.workspaceId, session_id: sessionId, feature: 'plans' });
      for (const attribute of Object.keys(span.attributes)) expect(ALLOWED_ATTRIBUTES.has(attribute)).toBe(true);
      for (const content of [TITLE, PLAN_TITLE, LIST_NAME, 'Zephyrus', 'Andromeda', 'Orion', one.ref, two.ref, one.id, target.list.id]) {
        expect(exported(span)).not.toContain(content);
      }
    }
    const result = await testDb.pool.query<{ trace_id: string }>(`SELECT trace_id FROM activity WHERE workspace_id = $1 AND operation = 'approve_plan'`, [fx.workspaceId]);
    expect(result.rows[0]?.trace_id).toBe(spans[4]?.spanContext().traceId);
  });

  it('[core:plan-spans] the refused proposal leaves the span with an error, without the request\'s content', async () => {
    const one = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title: TITLE });
    exporter.reset();

    await expect(core.proposePlan(fx.ctx, { kind: 'archive', title: PLAN_TITLE, taskIds: [one.id] }, randomUUID(), NOW)).rejects.toThrow();

    const [span] = planSpans();
    if (span === undefined) throw new Error('the proposal span is missing');
    expect(span.status.code).toBe(SpanStatusCode.ERROR);
    expect(exported(span)).not.toContain(PLAN_TITLE);
  });
});
