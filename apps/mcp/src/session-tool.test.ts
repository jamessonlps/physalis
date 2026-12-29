import { forbidden, McpSessionView, type ExecutionContextInput } from '@physalis/contracts';
import { DomainFailure } from '@physalis/core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AGENT_ACTOR_ID, MCP_TOKEN_ID, SPACE_ID, WORKSPACE_ID } from '../test-kit/fake-core.ts';
import { callTool, createTestMcp, errorOf, listTools, T0 } from '../test-kit/harness.ts';

const PERSON_ID = '019a0000-0000-7000-8000-000000001005';
const PERIOD_ID = '019a0000-0000-7000-8000-000000001401';
const LIST_ID = '019a0000-0000-7000-8000-000000001100';

const view = (overrides: Record<string, unknown> = {}) =>
  McpSessionView.parse({
    workspaceId: WORKSPACE_ID,
    agent: { actorId: AGENT_ACTOR_ID, name: 'Claude Code' },
    connection: {
      id: MCP_TOKEN_ID,
      name: 'Claude Code',
      scopes: ['tasks:write', 'docs:write'],
      places: [
        { kind: 'space', id: SPACE_ID, path: ['Work'] },
        { kind: 'list', id: LIST_ID, path: ['Personal', 'Home', 'Shopping'] },
      ],
      expiresAt: '2027-02-06T12:00:00.000Z',
    },
    person: { actorId: PERSON_ID, name: 'John', timezone: 'America/Sao_Paulo' },
    now: T0.toISOString(),
    today: '2026-11-08',
    period: { id: PERIOD_ID, startedAt: '2026-11-08T11:30:00.000Z', lastWriteAt: '2026-11-08T11:50:00.000Z' },
    ...overrides,
  });

async function description(): Promise<string> {
  return (await listTools(createTestMcp().app)).find((tool) => tool.name === 'get_session')?.description ?? '';
}

describe('[mcp:get-session-connection] get_session shows the connection', () => {
  it('[mcp:get-session-connection] the agent, the connection (id, name, scopes, places with the path, expiresAt), the person, the clock, today and the open period, in structuredContent and in its JSON text', async () => {
    const calls: { context: ExecutionContextInput; now: Date }[] = [];
    const { app } = createTestMcp({ core: { readAgentSessionView: (context, now) => (calls.push({ context, now }), Promise.resolve(view())) } });

    const result = await callTool(app, 'get_session');

    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      workspaceId: WORKSPACE_ID,
      agent: { actorId: AGENT_ACTOR_ID, name: 'Claude Code' },
      connection: {
        id: MCP_TOKEN_ID,
        name: 'Claude Code',
        scopes: ['tasks:write', 'docs:write'],
        places: [
          { kind: 'space', id: SPACE_ID, path: ['Work'] },
          { kind: 'list', id: LIST_ID, path: ['Personal', 'Home', 'Shopping'] },
        ],
        expiresAt: '2027-02-06T12:00:00.000Z',
      },
      person: { actorId: PERSON_ID, name: 'John', timezone: 'America/Sao_Paulo' },
      now: T0.toISOString(),
      today: '2026-11-08',
      period: { id: PERIOD_ID, startedAt: '2026-11-08T11:30:00.000Z', lastWriteAt: '2026-11-08T11:50:00.000Z' },
    });
    const traceId = z.string().regex(/^[0-9a-f]{32}$/).parse(result.structuredContent?.['trace_id']);
    expect(result.structuredContent).toEqual({ ...view(), trace_id: traceId });
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify({ ...view(), trace_id: traceId }) }]);
    expect(JSON.stringify(result.structuredContent)).not.toMatch(/"(token|session|quotas|operations|rootPath)":/);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.context).toMatchObject({ workspaceId: WORKSPACE_ID, actorId: AGENT_ACTOR_ID, tokenId: MCP_TOKEN_ID });
    expect(calls[0]?.now).toEqual(T0);
  });

  it('[mcp:get-session-connection] a read-only connection without a validity and without an open period: scopes empty, expiresAt and period null', async () => {
    const readOnly = view({ connection: { ...view().connection, scopes: [], expiresAt: null }, period: null });
    const { app } = createTestMcp({ core: { readAgentSessionView: () => Promise.resolve(readOnly) } });

    const result = await callTool(app, 'get_session');

    expect(result.structuredContent).toMatchObject({ connection: { scopes: [], expiresAt: null }, period: null });
  });

  it('[mcp:get-session-connection] the description explains the scopes, the places, the period and the day of the person', async () => {
    const text = await description();

    expect(text).toContain('your connection (id, name, the write permissions in scopes, the places with the names of each place and its ancestors as a path, and expiresAt)');
    expect(text).toContain('a write needs its permission (tasks:write, attachments:write, docs:write, docs:archive or structure:write) and a target inside the places');
    expect(text).toContain('or null when you have not written in the last 30 minutes: the next write opens one');
    expect(text).toContain('today (YYYY-MM-DD) in the time zone of that person');
    expect(text).not.toMatch(/quota|creation session/);
  });
});

describe('[mcp:session-tool] get_session', () => {
  it('[mcp:session-tool] today is the one the core worked out in the time zone of the person, never the one of the server clock: at 02:00 UTC the day before is still today for a person at UTC-3', async () => {
    const { app, clock } = createTestMcp({
      core: { readAgentSessionView: (_context, now) => Promise.resolve(view({ now: now.toISOString(), today: '2026-11-07' })) },
    });
    clock.set(new Date('2026-11-08T02:00:00.000Z'));

    const result = await callTool(app, 'get_session');

    expect(result.structuredContent).toMatchObject({ now: '2026-11-08T02:00:00.000Z', today: '2026-11-07', person: { timezone: 'America/Sao_Paulo' } });
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify(result.structuredContent) }]);
  });

  it('[mcp:session-tool] a place with an empty path (its space is "Local only") comes as it is, and the email of the person is never part of the response', async () => {
    const hidden = view({ connection: { ...view().connection, places: [{ kind: 'folder', id: SPACE_ID, path: [] }] } });
    const leaking = { ...hidden, person: { ...hidden.person, email: 'person@example.test' } };
    const { app } = createTestMcp({ core: { readAgentSessionView: () => Promise.resolve(leaking) } });

    const result = await callTool(app, 'get_session');

    expect(result.structuredContent?.['connection']).toMatchObject({ places: [{ kind: 'folder', id: SPACE_ID, path: [] }] });
    expect(JSON.stringify(result)).not.toContain('person@example.test');
    expect(await description()).toContain('A place in a "Local only" space shows an empty path and nothing in it is reachable');
  });

  it('[mcp:session-tool] a connection that the core no longer accepts (revoked in the meantime) is forbidden, with the trace_id', async () => {
    const { app } = createTestMcp({ core: { readAgentSessionView: () => Promise.reject(new DomainFailure(forbidden())) } });

    const error = errorOf(await callTool(app, 'get_session'));

    expect(error.code).toBe('forbidden');
    expect(error.traceId).toMatch(/^[0-9a-f]{32}$/);
  });
});
