import { describe, expect, it } from 'vitest';
import {
  AgentRoot,
  CONFLICT_REASONS,
  CONNECTION_EXPIRY_DAYS,
  CONNECTION_EXPIRY_DEFAULT_DAYS,
  CONNECTION_KINDS,
  CONNECTION_PLACES_MAX,
  CONNECTION_SCOPES,
  ConnectionAuth,
  ConnectionSummary,
  CreateConnectionInput,
  CreateConnectionResponse,
  DOMAIN_RESOURCES,
  DomainError,
  ErrorBody,
  ExecutionContext,
  ListConnectionsOutput,
  ListWorkPeriodsInput,
  ListWorkPeriodsOutput,
  McpTokenText,
  StoredCreateConnectionResponse,
  UpdateConnectionInput,
  WORK_PERIOD_STATES,
  WorkPeriodOutput,
  conflict,
  missingScope,
} from './index.ts';

const ID = '019a0000-0000-7000-8000-000000004301';
const OTHER = '019a0000-0000-7000-8000-000000004302';
const TOKEN = `psp_${'A'.repeat(43)}`;
const AT = '2026-12-18T12:00:00.000Z';

const summary = {
  id: ID,
  name: 'Claude Code',
  kind: 'token',
  client: null,
  agent: { id: OTHER, name: 'Claude Code' },
  createdBy: { id: ID, name: 'Dev' },
  scopes: ['tasks:write', 'docs:write'],
  places: [
    { kind: 'space', id: ID, path: ['Work'] },
    { kind: 'list', id: OTHER, path: ['Personal', 'Home'] },
  ],
  createdAt: AT,
  lastUsedAt: null,
  expiresAt: '2027-03-18T12:00:00.000Z',
  revokedAt: null,
  openPeriod: { id: OTHER, startedAt: AT, lastWriteAt: AT },
};

const period = {
  id: ID,
  connectionId: OTHER,
  name: 'Claude Code',
  agent: { id: OTHER, name: 'Claude Code' },
  authorizedByUserId: OTHER,
  state: 'open',
  startedAt: AT,
  lastWriteAt: AT,
  endedAt: null,
  totals: [
    { operation: 'create_task', count: 3 },
    { operation: 'add_comment', count: 1 },
  ],
};

describe('[contracts:connections] the connection, its scopes, places and validity, and the work periods', () => {
  it('[contracts:connections] the five write scopes in the resource:action format, the token kind and the validity options', () => {
    expect(CONNECTION_SCOPES).toEqual(['tasks:write', 'attachments:write', 'docs:write', 'docs:archive', 'structure:write']);
    expect(CONNECTION_KINDS).toEqual(['token', 'oauth']);
    expect(CONNECTION_EXPIRY_DAYS).toEqual([30, 90, 365]);
    expect(CONNECTION_EXPIRY_DEFAULT_DAYS).toBe(90);
    expect(WORK_PERIOD_STATES).toEqual(['open', 'closed']);
    expect(CONNECTION_PLACES_MAX).toBe(20);
  });

  it('[contracts:connections] the creation takes name, scopes (may be empty, never repeated), places and the validity, 90 days by default', () => {
    const input = { name: '  Claude Code  ', scopes: ['tasks:write'], places: [{ kind: 'workspace' }] };
    expect(CreateConnectionInput.parse(input)).toEqual({ name: 'Claude Code', scopes: ['tasks:write'], places: [{ kind: 'workspace' }], expiresInDays: 90 });
    expect(CreateConnectionInput.parse({ ...input, scopes: [], expiresInDays: null }).expiresInDays).toBeNull();
    for (const days of CONNECTION_EXPIRY_DAYS) expect(CreateConnectionInput.parse({ ...input, expiresInDays: days }).expiresInDays).toBe(days);
    for (const broken of [
      { ...input, expiresInDays: 60 },
      { ...input, scopes: ['tasks:write', 'tasks:write'] },
      { ...input, scopes: ['tasks:read'] },
      { ...input, places: [] },
      { ...input, places: Array.from({ length: CONNECTION_PLACES_MAX + 1 }, () => ({ kind: 'workspace' })) },
      { ...input, name: '   ' },
    ]) {
      expect(CreateConnectionInput.safeParse(broken).success).toBe(false);
    }
    expect(CreateConnectionInput.safeParse({ ...input, scopes: ['tasks:write', 'tasks:write'] }).error?.issues[0]?.message).toBe('duplicate_scope');
  });

  it('[contracts:connections] the place is the workspace or a space, folder or list with a UUID', () => {
    expect(AgentRoot.parse({ kind: 'folder', id: ID })).toEqual({ kind: 'folder', id: ID });
    expect(AgentRoot.safeParse({ kind: 'space' }).success).toBe(false);
    expect(AgentRoot.safeParse({ kind: 'task', id: ID }).success).toBe(false);
  });

  it('[contracts:connections] the edit changes the name, the scopes or the places, at least one of them, and never the validity', () => {
    expect(UpdateConnectionInput.parse({ name: 'New name' })).toEqual({ name: 'New name' });
    expect(UpdateConnectionInput.parse({ scopes: [] })).toEqual({ scopes: [] });
    expect(UpdateConnectionInput.parse({ places: [{ kind: 'list', id: ID }] })).toEqual({ places: [{ kind: 'list', id: ID }] });
    expect(UpdateConnectionInput.safeParse({}).error?.issues[0]?.message).toBe('nothing_to_update');
    expect(UpdateConnectionInput.parse({ name: 'A', expiresInDays: 30 })).toEqual({ name: 'A' });
  });

  it('[contracts:connections] the summary never carries the token text; only the first creation response does, and what idempotency stores is strict', () => {
    expect(ConnectionSummary.parse({ ...summary, token: TOKEN, tokenHash: 'x' })).toEqual(summary);
    expect(ConnectionSummary.safeParse({ ...summary, places: [] }).success).toBe(false);
    expect(ConnectionSummary.parse({ ...summary, openPeriod: null }).openPeriod).toBeNull();
    expect(ListConnectionsOutput.parse({ items: [summary] }).items).toHaveLength(1);
    expect(CreateConnectionResponse.parse({ token: TOKEN, connection: summary }).token).toBe(TOKEN);
    expect(CreateConnectionResponse.parse({ connection: summary }).token).toBeUndefined();
    expect(StoredCreateConnectionResponse.safeParse({ token: TOKEN, connection: summary }).success).toBe(false);
    expect(McpTokenText.safeParse(`psp_${'A'.repeat(42)}`).success).toBe(false);
  });

  it('[contracts:connections] the authentication brings workspace, agent and connection, and the context accepts the connection id as tokenId', () => {
    expect(ConnectionAuth.parse({ workspaceId: ID, actorId: OTHER, connectionId: ID, scopes: ['tasks:write'] })).toEqual({ workspaceId: ID, actorId: OTHER, connectionId: ID });
    expect(ExecutionContext.parse({ workspaceId: ID, actorId: OTHER, tokenId: ID }).tokenId).toBe(ID);
    expect(ExecutionContext.safeParse({ workspaceId: ID, actorId: OTHER, tokenId: 'token' }).success).toBe(false);
  });

  it('[contracts:connections] the work period is open or closed, with the start, the last write and the end', () => {
    expect(WorkPeriodOutput.parse(period)).toEqual(period);
    expect(WorkPeriodOutput.parse({ ...period, state: 'closed', endedAt: AT }).endedAt).toBe(AT);
    expect(WorkPeriodOutput.safeParse({ ...period, state: 'active' }).success).toBe(false);
    expect(ListWorkPeriodsOutput.parse({ items: [period], nextCursor: null }).items).toHaveLength(1);
  });

  it('[contracts:work-periods-page] the page takes 1 to 100 periods (20 by default) and an opaque cursor; the new fields are required', () => {
    expect(ListWorkPeriodsInput.parse({})).toEqual({ limit: 20 });
    expect(ListWorkPeriodsInput.parse({ limit: 100, cursor: 'abc' })).toEqual({ limit: 100, cursor: 'abc' });
    expect(ListWorkPeriodsInput.parse({ cursor: null }).cursor).toBeNull();
    for (const limit of [0, 101, 1.5, -1]) expect(ListWorkPeriodsInput.safeParse({ limit }).success).toBe(false);
    expect(ListWorkPeriodsInput.safeParse({ cursor: '' }).success).toBe(false);
    expect(ListWorkPeriodsInput.safeParse({ cursor: 'x'.repeat(1001) }).success).toBe(false);
    expect(ListWorkPeriodsOutput.parse({ items: [], nextCursor: 'next' }).nextCursor).toBe('next');
    expect(ListWorkPeriodsOutput.safeParse({ items: [period] }).success).toBe(false);
    const without = (value: Record<string, unknown>, key: string) => Object.fromEntries(Object.entries(value).filter(([name]) => name !== key));
    expect(WorkPeriodOutput.safeParse(without(period, 'connectionId')).success).toBe(false);
    expect(WorkPeriodOutput.safeParse(without(period, 'totals')).success).toBe(false);
    expect(WorkPeriodOutput.safeParse({ ...period, totals: [{ operation: 'create_task', count: 0 }] }).success).toBe(false);
    expect(WorkPeriodOutput.safeParse({ ...period, totals: [{ operation: 'nope', count: 1 }] }).success).toBe(false);
    expect(ConnectionSummary.safeParse(without(summary, 'createdBy')).success).toBe(false);
  });

  it('[contracts:connections] a missing scope is a forbidden that names it; the quota and session conflicts no longer exist', () => {
    expect(missingScope('docs:write')).toEqual({ kind: 'forbidden', scope: 'docs:write' });
    expect(DomainError.parse(missingScope('structure:write'))).toEqual({ kind: 'forbidden', scope: 'structure:write' });
    expect(DomainError.safeParse({ kind: 'forbidden', scope: 'tasks:read' }).success).toBe(false);
    expect(DOMAIN_RESOURCES).toContain('connection');
    expect(DOMAIN_RESOURCES).not.toContain('mcp_token');
    for (const gone of ['quota', 'session_active', 'session_closed']) expect(CONFLICT_REASONS).not.toContain(gone);
    expect(conflict('idempotency')).toEqual({ kind: 'conflict', reason: 'idempotency' });
    const body = { code: 'forbidden', message: 'No permission.', traceId: 'a'.repeat(32), details: { scope: 'docs:write' } };
    expect(ErrorBody.parse(body)).toEqual(body);
    expect(ErrorBody.safeParse({ ...body, details: { scope: 'docs:read' } }).success).toBe(false);
  });
});
