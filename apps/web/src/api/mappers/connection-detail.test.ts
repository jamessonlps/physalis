import type { AgentSession, Connection } from '@physalis/ui';
import { describe, expect, it } from 'vitest';

import { connectionDetailOf } from './connection-detail';

const AGENT = { id: 'a-1', name: 'Claude Code', kind: 'agent' as const };
const YOU = { id: 'a-you', name: 'John', kind: 'human' as const };

function connection(id: string): Connection {
  return {
    id,
    name: `Connection ${id}`,
    kind: 'token',
    client: null,
    agent: AGENT,
    createdBy: YOU,
    scopes: [],
    places: [{ target: { kind: 'workspace' }, path: [] }],
    createdAt: '2026-12-01T10:00:00.000Z',
    lastUsedAt: null,
    expiresAt: null,
    revokedAt: null,
    openPeriod: null,
  };
}

function period(id: string, state: 'open' | 'closed', startedAt: string): AgentSession {
  return {
    id,
    connectionId: 'c1',
    name: 'Claude Code',
    agent: AGENT,
    authorizedBy: YOU,
    state,
    startedAt,
    lastWriteAt: startedAt,
    endedAt: state === 'open' ? null : startedAt,
    totals: [{ operation: 'create_task', count: 2 }],
  };
}

describe('[web:connection-detail] the page of a connection joins the connection and its periods', () => {
  it('[web:connection-detail] gives the connection of the address with its periods, each one with its totals', () => {
    const detail = connectionDetailOf([connection('c1'), connection('c2')], 'c2', [period('p1', 'closed', '2026-12-17T10:00:00.000Z')]);

    expect(detail?.connection.id).toBe('c2');
    expect(detail?.periods.map((item) => item.id)).toEqual(['p1']);
    expect(detail?.periods[0]?.totals).toEqual([{ operation: 'create_task', count: 2 }]);
  });

  it('[web:connection-detail] the period in progress comes first and the others keep their order', () => {
    const periods = [period('p3', 'closed', '2026-12-18T10:00:00.000Z'), period('p2', 'open', '2026-12-18T09:00:00.000Z'), period('p1', 'closed', '2026-12-17T10:00:00.000Z')];

    expect(connectionDetailOf([connection('c1')], 'c1', periods)?.periods.map((item) => item.id)).toEqual(['p2', 'p3', 'p1']);
  });

  it('[web:connection-detail] a connection the workspace does not have gives nothing, so the screen says it was not found', () => {
    expect(connectionDetailOf([connection('c1')], 'c9', [])).toBeNull();
  });
});
