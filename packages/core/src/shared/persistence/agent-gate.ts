import { AgentRoot, ConnectionScope, forbidden, missingScope, notFound, type ActorKind, type ExecutionContext } from '@physalis/contracts';
import { agentSessions, connections, spaces, workspaceMembers } from '@physalis/db';
import { ATTRIBUTES } from '@physalis/telemetry';
import { and, eq, gt, inArray, isNull, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { chainIds, missingScopeOf, placesContain, type TargetChain, type WriteScopes } from '../domain/agent-scope.ts';
import { DomainFailure } from '../domain/errors.ts';
import { periodExpiresAt, periodStep } from '../domain/work-period.ts';
import { SESSION_COLUMNS, SessionColumnsRow, type SessionRow } from './agent-session-row.ts';
import { connectionPlaceRoots } from './read-scope.ts';
import type { Transaction } from './transaction.ts';

export interface SessionSpan {
  setAttribute(key: string, value: string): unknown;
}

export interface ConnectionGrant {
  readonly id: string;
  readonly workspaceId: string;
  readonly agentActorId: string;
  readonly name: string;
  readonly createdByUserId: string;
  readonly scopes: readonly ConnectionScope[];
  readonly places: readonly AgentRoot[];
}

export type AgentLock = { readonly grant: ConnectionGrant; readonly period: SessionRow } | null;

export interface AgentWrite {
  readonly grant: ConnectionGrant;
  readonly period: SessionRow;
  readonly scopes: WriteScopes;
}

const ConnectionRow = z.object({
  id: z.string(),
  workspaceId: z.string(),
  agentActorId: z.string(),
  name: z.string(),
  createdByUserId: z.string(),
  scopes: z.array(ConnectionScope),
});

export async function readConnectionGrant(tx: Transaction, ctx: ExecutionContext, now: Date): Promise<ConnectionGrant> {
  if (ctx.tokenId === undefined) throw new DomainFailure(forbidden());
  const [row] = await tx
    .select({
      id: connections.id,
      workspaceId: connections.workspaceId,
      agentActorId: connections.agentActorId,
      name: connections.name,
      createdByUserId: connections.createdByUserId,
      scopes: connections.scopes,
    })
    .from(connections)
    .innerJoin(
      workspaceMembers,
      and(eq(workspaceMembers.workspaceId, connections.workspaceId), eq(workspaceMembers.userId, connections.createdByUserId)),
    )
    .where(
      and(
        eq(connections.workspaceId, ctx.workspaceId),
        eq(connections.id, ctx.tokenId),
        eq(connections.agentActorId, ctx.actorId),
        isNull(connections.revokedAt),
        or(isNull(connections.expiresAt), gt(connections.expiresAt, now)),
      ),
    );
  if (row === undefined) throw new DomainFailure(forbidden());
  const connection = ConnectionRow.parse(row);
  return { ...connection, places: await connectionPlaceRoots(tx, ctx.workspaceId, connection.id) };
}

async function upsertOpenPeriod(tx: Transaction, grant: ConnectionGrant, now: Date): Promise<SessionRow> {
  const [row] = await tx
    .insert(agentSessions)
    .values({
      workspaceId: grant.workspaceId,
      agentActorId: grant.agentActorId,
      authorizedByUserId: grant.createdByUserId,
      name: grant.name,
      startedAt: now,
      expiresAt: periodExpiresAt(now),
    })
    .onConflictDoUpdate({
      target: [agentSessions.workspaceId, agentSessions.agentActorId],
      targetWhere: sql`ended_at is null`,
      set: { expiresAt: sql`${agentSessions.expiresAt}` },
    })
    .returning(SESSION_COLUMNS);
  return SessionColumnsRow.parse(row);
}

export async function enterWorkPeriod(tx: Transaction, grant: ConnectionGrant, now: Date): Promise<SessionRow> {
  let open = await upsertOpenPeriod(tx, grant, now);
  const step = periodStep(open, now);
  if (step.kind === 'rotate') {
    await tx
      .update(agentSessions)
      .set({ endedAt: step.closeAt })
      .where(and(eq(agentSessions.workspaceId, grant.workspaceId), eq(agentSessions.id, open.id)));
    open = await upsertOpenPeriod(tx, grant, now);
  }
  const expiresAt = new Date(Math.max(open.expiresAt.getTime(), periodExpiresAt(now).getTime()));
  const [row] = await tx
    .update(agentSessions)
    .set({ expiresAt })
    .where(and(eq(agentSessions.workspaceId, grant.workspaceId), eq(agentSessions.id, open.id)))
    .returning(SESSION_COLUMNS);
  return SessionColumnsRow.parse(row);
}

export async function lockAgentSession(tx: Transaction, ctx: ExecutionContext, kind: 'agent', now: Date): Promise<NonNullable<AgentLock>>;
export async function lockAgentSession(tx: Transaction, ctx: ExecutionContext, kind: ActorKind, now: Date): Promise<AgentLock>;
export async function lockAgentSession(tx: Transaction, ctx: ExecutionContext, kind: ActorKind, now: Date): Promise<AgentLock> {
  if (kind === 'user') return null;
  const grant = await readConnectionGrant(tx, ctx, now);
  return { grant, period: await enterWorkPeriod(tx, grant, now) };
}

export function authorizeAgentWrite(lock: NonNullable<AgentLock>, scopes: WriteScopes, span: SessionSpan): AgentWrite;
export function authorizeAgentWrite(lock: AgentLock, scopes: WriteScopes, span: SessionSpan): AgentWrite | null;
export function authorizeAgentWrite(lock: AgentLock, scopes: WriteScopes, span: SessionSpan): AgentWrite | null {
  if (lock === null) return null;
  const missing = missingScopeOf(lock.grant.scopes, scopes);
  if (missing !== null) throw new DomainFailure(missingScope(missing));
  span.setAttribute(ATTRIBUTES.sessionId, lock.period.id);
  return { grant: lock.grant, period: lock.period, scopes };
}

export type AgentDestinationScope = Pick<AgentWrite, 'grant'>;

function outsideResource(chain: TargetChain): 'list' | 'folder' | 'space' {
  if (chain.listId !== null) return 'list';
  if (chain.folderIds.length > 0) return 'folder';
  return 'space';
}

async function anyLocalOnly(tx: Transaction, workspaceId: string, chains: readonly TargetChain[]): Promise<boolean> {
  const spaceIds = [...new Set(chains.map((chain) => chain.spaceId).filter((id) => id !== null))];
  if (spaceIds.length === 0) return false;
  const policies = await tx
    .select({ aiPolicy: spaces.aiPolicy })
    .from(spaces)
    .where(and(eq(spaces.workspaceId, workspaceId), inArray(spaces.id, spaceIds)));
  return policies.some((space) => space.aiPolicy === 'local_only');
}

export async function agentDestinationAllows(tx: Transaction, scope: AgentDestinationScope, chains: readonly TargetChain[]): Promise<boolean> {
  if (!chains.every((chain) => placesContain(scope.grant.places, chain))) return false;
  return !(await anyLocalOnly(tx, scope.grant.workspaceId, chains));
}

export async function assertAgentDestination(tx: Transaction, write: AgentDestinationScope | null, chains: readonly TargetChain[]): Promise<void> {
  if (write === null) return;
  for (const chain of chains) {
    if (placesContain(write.grant.places, chain)) continue;
    if (chainIds(chain).length === 0) throw new DomainFailure(forbidden());
    throw new DomainFailure(notFound(outsideResource(chain)));
  }
  if (await anyLocalOnly(tx, write.grant.workspaceId, chains)) throw new DomainFailure(forbidden());
}

export async function chargeAgentWrite(tx: Transaction, write: AgentWrite | null, locate: () => Promise<TargetChain>): Promise<string | null> {
  return chargeAgentWriteChains(tx, write, async () => [await locate()]);
}

export async function chargeAgentWriteChains(
  tx: Transaction,
  write: AgentWrite | null,
  locate: () => Promise<readonly TargetChain[]>,
): Promise<string | null> {
  if (write === null) return null;
  await assertAgentDestination(tx, write, await locate());
  return write.period.id;
}
