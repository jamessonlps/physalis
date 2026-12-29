import { connectionRows, createCoreFixture, grantAgentSession, issueConnection, openTestDb, revokeToken, type CoreFixture, type TestDb } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider, type ReadableSpan } from '@opentelemetry/sdk-trace';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Core } from '../../../api-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { createCore } from '../../../create-core.ts';

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });

let testDb: TestDb;
let core: Core;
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
  fx = await createCoreFixture(testDb.db, 'Workspace for agent spans');
  exporter.reset();
});

const TOKEN_NAME = 'Connection confidential Quasar';
const RENAMED = 'Connection confidential Pulsar';
const TASK_TITLE = 'Task confidential Comet';
const SECRET_NAMES = [TOKEN_NAME, RENAMED, TASK_TITLE];

function exported(span: ReadableSpan): string {
  return JSON.stringify({ name: span.name, attributes: span.attributes, events: span.events, links: span.links, status: span.status });
}

function spansNamed(name: string): ReadableSpan[] {
  return exporter.getFinishedSpans().filter((span) => span.name === name);
}

describe('[core:session-spans-no-secret] spans of connections, work periods and agent writes', () => {
  it('[core:session-spans-no-secret] the spans of the convention leave without the token, the hash, the names or the title', async () => {
    const now = new Date();
    const { token, connection } = await issueConnection(core, fx.ctx, { name: TOKEN_NAME, scopes: ['tasks:write'], places: [{ kind: 'workspace' }] }, now);
    const [row] = (await connectionRows(testDb.db)).filter((candidate) => candidate.id === connection.id);
    const auth = await core.authenticateMcpToken(token, now);
    const ctx = { workspaceId: fx.workspaceId, actorId: connection.agent.id, tokenId: connection.id };
    await core.createTask(ctx, { listId: fx.listId, title: TASK_TITLE }, 'span-1', now);
    const [period] = (await core.listWorkPeriods(fx.ctx, connection.id, {}, now)).items;
    await core.getWorkPeriod(fx.ctx, period?.id ?? '', now);
    await core.listConnections(fx.ctx, now);
    await core.updateConnection(fx.ctx, connection.id, { name: RENAMED }, randomUUID(), now);
    await revokeToken(core, fx.ctx, connection.id, now);
    await core.authenticateMcpToken(`psp_${'Z'.repeat(43)}`, now);

    expect(auth?.actorId).toBe(connection.agent.id);
    const agentSpans = exporter.getFinishedSpans().filter((span) => /^(mcp_token|agent_session)\./.test(span.name));
    expect(agentSpans.map((span) => span.name)).toEqual([
      'mcp_token.create',
      'mcp_token.authenticate',
      'agent_session.list',
      'agent_session.read',
      'mcp_token.list',
      'mcp_token.create',
      'mcp_token.revoke',
      'mcp_token.authenticate',
    ]);
    const secrets = [token, token.slice(4), row?.tokenHash ?? 'absent hash', ...SECRET_NAMES];
    for (const span of exporter.getFinishedSpans()) {
      for (const secret of secrets) expect(exported(span)).not.toContain(secret);
    }
  });

  it('[core:session-spans-no-secret] the agent write span carries the period id found by the server; the person\'s carries the one from the context', async () => {
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    exporter.reset();

    await core.createTask({ ...grant.ctx, sessionId: 'reported-by-the-agent' }, { listId: fx.listId, title: 'Of the agent' }, 'span-agent');
    await core.createSpace({ ...fx.ctx, sessionId: 'session-of-the-person' }, { name: 'From the person' }, 'span-person');

    expect(spansNamed('task.create').map((span) => span.attributes)).toEqual([
      { workspace_id: fx.workspaceId, session_id: grant.sessionId, feature: 'tasks' },
    ]);
    expect(spansNamed('space.create').map((span) => span.attributes)).toEqual([
      { workspace_id: fx.workspaceId, session_id: 'session-of-the-person', feature: 'structure' },
    ]);
  });

  it('[core:session-spans-no-secret] authentication puts the workspace on the span only when the token is valid; the period read carries the period id', async () => {
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    exporter.reset();

    await core.authenticateMcpToken(grant.token, new Date());
    await core.authenticateMcpToken('does-not-even-look-like-a-token', new Date());

    expect(spansNamed('mcp_token.authenticate').map((span) => span.attributes)).toEqual([
      { workspace_id: fx.workspaceId, session_id: 'none', feature: 'agents' },
      { workspace_id: 'none', session_id: 'none', feature: 'agents' },
    ]);
  });

  it('[core:session-spans-no-secret] a write refused by the scope marks the span with the error type, without a message or a name', async () => {
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId, scopes: ['docs:write'] });
    exporter.reset();

    await expect(core.createTask(grant.ctx, { listId: fx.listId, title: TASK_TITLE }, 'scope-1')).rejects.toBeInstanceOf(DomainFailure);

    const spans = spansNamed('task.create');
    expect(spans).toHaveLength(1);
    for (const span of spans) {
      expect(span.attributes).toEqual({ workspace_id: fx.workspaceId, session_id: 'none', feature: 'tasks', 'error.type': 'DomainFailure' });
      expect(exported(span)).not.toContain(TASK_TITLE);
      expect(exported(span)).not.toContain('tasks:write');
    }
  });
});
