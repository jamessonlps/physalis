import {
  AgentRoot,
  ConnectionAuth,
  ConnectionId,
  ConnectionSummary,
  notFound,
  OpenWorkPeriod,
  StoredCreateConnectionResponse,
  type CreateConnectionInput,
  type ExecutionContextInput,
  type UpdateConnectionInput,
  type WorkspaceId,
} from '@physalis/contracts';
import { actors, agentSessions, connectionPlaces, connections, oauthClients, oauthGrants, workspaceMembers, type Database } from '@physalis/db';
import { ATTRIBUTES, NO_SESSION, SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, desc, eq, gt, isNull, lte, or, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import {
  connectionExpiresAt,
  CREATE_CONNECTION_OPERATION,
  generateMcpToken,
  hashMcpToken,
  isMcpToken,
  normalizeCreateConnectionInput,
  normalizeUpdateConnectionInput,
  REVOKE_CONNECTION_OPERATION,
  UPDATE_CONNECTION_OPERATION,
} from '../domain/agents.ts';
import { canonicalRoots, type LocatedRoot } from '../domain/connection-places.ts';
import { redirectHostOf } from '../domain/oauth.ts';
import { revokeConnectionOauthTokens } from './oauth-tokens.ts';
import { DomainFailure, parseContext, parseOrFail, periodLastWriteAt, rootContainers } from '../../../shared/domain/index.ts';
import type { ConnectionResult, CreateConnectionResult } from '../domain/results.ts';
import {
  assertUserActor,
  connectionPlaceRoots,
  FEATURES,
  inTransaction,
  isoOrNull,
  SESSION_COLUMNS,
  SessionColumnsRow,
  spanAttributes,
  writeAdmin,
  type Transaction,
} from '../../../shared/persistence/index.ts';
import { locateRoot, placesWithPaths } from '../../hierarchy/index.ts';

const CONNECTION_COLUMNS = {
  id: connections.id,
  name: connections.name,
  kind: connections.kind,
  agentActorId: connections.agentActorId,
  scopes: connections.scopes,
  createdAt: connections.createdAt,
  lastUsedAt: connections.lastUsedAt,
  expiresAt: connections.expiresAt,
  revokedAt: connections.revokedAt,
};

const ConnectionRow = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.string(),
  agentActorId: z.string(),
  scopes: z.array(z.string()),
  createdAt: z.date(),
  lastUsedAt: z.date().nullable(),
  expiresAt: z.date().nullable(),
  revokedAt: z.date().nullable(),
  agentName: z.string(),
  createdById: z.uuid(),
  createdByName: z.string(),
  clientName: z.string().nullable(),
  redirectUri: z.string().nullable(),
});

async function openPeriodOf(tx: Transaction, workspaceId: WorkspaceId, agentActorId: string, now: Date): Promise<OpenWorkPeriod | null> {
  const [row] = await tx
    .select(SESSION_COLUMNS)
    .from(agentSessions)
    .where(
      and(
        eq(agentSessions.workspaceId, workspaceId),
        eq(agentSessions.agentActorId, agentActorId),
        isNull(agentSessions.endedAt),
        gt(agentSessions.expiresAt, now),
      ),
    );
  if (row === undefined) return null;
  const period = SessionColumnsRow.parse(row);
  return OpenWorkPeriod.parse({ id: period.id, startedAt: period.startedAt.toISOString(), lastWriteAt: periodLastWriteAt(period).toISOString() });
}

async function toSummary(tx: Transaction, workspaceId: WorkspaceId, value: unknown, now: Date): Promise<ConnectionSummary> {
  const row = ConnectionRow.parse(value);
  const places = await placesWithPaths(tx, workspaceId, await connectionPlaceRoots(tx, workspaceId, row.id), false);
  return ConnectionSummary.parse({
    id: row.id,
    name: row.name,
    kind: row.kind,
    client: row.clientName === null || row.redirectUri === null ? null : { name: row.clientName, redirectHost: redirectHostOf(row.redirectUri) },
    agent: { id: row.agentActorId, name: row.agentName },
    createdBy: { id: row.createdById, name: row.createdByName },
    scopes: row.scopes,
    places,
    createdAt: row.createdAt.toISOString(),
    lastUsedAt: isoOrNull(row.lastUsedAt),
    expiresAt: isoOrNull(row.expiresAt),
    revokedAt: isoOrNull(row.revokedAt),
    openPeriod: await openPeriodOf(tx, workspaceId, row.agentActorId, now),
  });
}

async function selectConnections(tx: Transaction, workspaceId: WorkspaceId, now: Date, where?: SQL): Promise<ConnectionSummary[]> {
  const creators = alias(actors, 'creators');
  const rows = await tx
    .select({
      ...CONNECTION_COLUMNS,
      agentName: actors.name,
      createdById: creators.id,
      createdByName: creators.name,
      clientName: oauthClients.clientName,
      redirectUri: oauthGrants.redirectUri,
    })
    .from(connections)
    .innerJoin(actors, and(eq(actors.workspaceId, connections.workspaceId), eq(actors.id, connections.agentActorId)))
    .innerJoin(creators, and(eq(creators.workspaceId, connections.workspaceId), eq(creators.userId, connections.createdByUserId)))
    .leftJoin(oauthClients, eq(oauthClients.id, connections.oauthClientId))
    .leftJoin(oauthGrants, and(eq(oauthGrants.workspaceId, connections.workspaceId), eq(oauthGrants.connectionId, connections.id)))
    .where(and(eq(connections.workspaceId, workspaceId), where))
    .orderBy(desc(connections.createdAt), desc(connections.id));
  const summaries: ConnectionSummary[] = [];
  for (const row of rows) summaries.push(await toSummary(tx, workspaceId, row, now));
  return summaries;
}

export async function findConnection(tx: Transaction, workspaceId: WorkspaceId, id: ConnectionId, now: Date): Promise<ConnectionSummary> {
  const [found] = await selectConnections(tx, workspaceId, now, eq(connections.id, id));
  if (found === undefined) throw new DomainFailure(notFound('connection'));
  return found;
}

export async function canonicalPlaces(tx: Transaction, workspaceId: WorkspaceId, places: readonly AgentRoot[], held: readonly AgentRoot[]): Promise<AgentRoot[]> {
  const located: LocatedRoot[] = [];
  const isHeld = (place: AgentRoot) => held.some((current) => JSON.stringify(rootContainers(current)) === JSON.stringify(rootContainers(place)));
  for (const place of places) located.push({ root: place, chain: await locateRoot(tx, workspaceId, place, isHeld(place)) });
  return canonicalRoots(located);
}

export async function writePlaces(tx: Transaction, workspaceId: WorkspaceId, connectionId: string, places: readonly AgentRoot[]): Promise<void> {
  await tx.delete(connectionPlaces).where(and(eq(connectionPlaces.workspaceId, workspaceId), eq(connectionPlaces.connectionId, connectionId)));
  await tx.insert(connectionPlaces).values(places.map((place, position) => ({ workspaceId, connectionId, position, ...rootContainers(place) })));
}

const CreatedActor = z.object({ id: z.uuid() });
const ConnectionIdRow = z.object({ id: z.uuid() });

export async function createConnection(
  db: Database,
  context: ExecutionContextInput,
  input: CreateConnectionInput,
  idempotencyKey: string,
  now: Date,
): Promise<CreateConnectionResult> {
  const outcome = await writeAdmin(db, context, input, idempotencyKey, {
    span: SPAN_NAMES.mcpTokenCreate,
    operation: CREATE_CONNECTION_OPERATION,
    storedSchema: StoredCreateConnectionResponse,
    normalize: normalizeCreateConnectionInput,
    hash: (request) => ({ name: request.name, scopes: [...request.scopes], places: [...request.places], expiresInDays: request.expiresInDays }),
    run: async (tx, ctx, userId, request) => {
      const places = await canonicalPlaces(tx, ctx.workspaceId, request.places, []);
      const token = generateMcpToken();
      const [actor] = await tx.insert(actors).values({ workspaceId: ctx.workspaceId, kind: 'agent', name: request.name }).returning({ id: actors.id });
      const [row] = await tx
        .insert(connections)
        .values({
          workspaceId: ctx.workspaceId,
          agentActorId: CreatedActor.parse(actor).id,
          name: request.name,
          kind: 'token',
          tokenHash: hashMcpToken(token),
          scopes: [...request.scopes],
          createdByUserId: userId,
          createdAt: now,
          expiresAt: connectionExpiresAt(now, request.expiresInDays),
        })
        .returning({ id: connections.id });
      const id = ConnectionIdRow.parse(row).id;
      await writePlaces(tx, ctx.workspaceId, id, places);
      const connection = await findConnection(tx, ctx.workspaceId, ConnectionId.parse(id), now);
      return { stored: { connection }, fresh: { token, connection }, before: null, after: connection };
    },
  });
  if (outcome.replayed) return { response: outcome.stored, replayed: true };
  return { response: outcome.fresh, replayed: false };
}

export async function updateConnection(
  db: Database,
  context: ExecutionContextInput,
  connectionId: string,
  input: UpdateConnectionInput,
  idempotencyKey: string,
  now: Date,
): Promise<ConnectionResult> {
  const outcome = await writeAdmin(db, context, { connectionId, input }, idempotencyKey, {
    span: SPAN_NAMES.mcpTokenCreate,
    operation: UPDATE_CONNECTION_OPERATION,
    storedSchema: ConnectionSummary,
    normalize: (value) => {
      const request = z.object({ connectionId: z.unknown(), input: z.unknown() }).parse(value);
      return { id: parseOrFail(ConnectionId, request.connectionId, ['connectionId']), ...normalizeUpdateConnectionInput(request.input) };
    },
    hash: (request) => ({
      connectionId: request.id,
      name: request.name,
      scopes: request.scopes === null ? null : [...request.scopes],
      places: request.places === null ? null : [...request.places],
    }),
    run: async (tx, ctx, _userId, request) => {
      const where = and(eq(connections.workspaceId, ctx.workspaceId), eq(connections.id, request.id));
      const [locked] = await tx.select({ agentActorId: connections.agentActorId }).from(connections).where(where).for('no key update');
      if (locked === undefined) throw new DomainFailure(notFound('connection'));
      const before = await findConnection(tx, ctx.workspaceId, request.id, now);
      if (request.name !== null) {
        await tx.update(connections).set({ name: request.name }).where(where);
        await tx
          .update(actors)
          .set({ name: request.name })
          .where(and(eq(actors.workspaceId, ctx.workspaceId), eq(actors.id, locked.agentActorId)));
      }
      if (request.scopes !== null) await tx.update(connections).set({ scopes: [...request.scopes] }).where(where);
      if (request.places !== null) {
        const held = await connectionPlaceRoots(tx, ctx.workspaceId, request.id);
        await writePlaces(tx, ctx.workspaceId, request.id, await canonicalPlaces(tx, ctx.workspaceId, request.places, held));
      }
      const after = await findConnection(tx, ctx.workspaceId, request.id, now);
      return { stored: after, fresh: after, before, after };
    },
  });
  return outcome.replayed ? { response: outcome.stored, replayed: true } : { response: outcome.fresh, replayed: false };
}

export async function listConnections(db: Database, context: ExecutionContextInput, now: Date): Promise<ConnectionSummary[]> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.mcpTokenList, spanAttributes(ctx, FEATURES.agents), () =>
    inTransaction(db, async (tx) => {
      await assertUserActor(tx, ctx);
      return selectConnections(tx, ctx.workspaceId, now);
    }),
  );
}

export async function getConnection(db: Database, context: ExecutionContextInput, connectionId: string, now: Date): Promise<ConnectionSummary> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.mcpTokenList, spanAttributes(ctx, FEATURES.agents), async () => {
    const id = ConnectionId.safeParse(connectionId);
    return inTransaction(db, async (tx) => {
      await assertUserActor(tx, ctx);
      if (!id.success) throw new DomainFailure(notFound('connection'));
      return findConnection(tx, ctx.workspaceId, id.data, now);
    });
  });
}

export async function revokeConnection(
  db: Database,
  context: ExecutionContextInput,
  connectionId: string,
  idempotencyKey: string,
  now: Date,
): Promise<ConnectionResult> {
  const outcome = await writeAdmin(db, context, connectionId, idempotencyKey, {
    span: SPAN_NAMES.mcpTokenRevoke,
    operation: REVOKE_CONNECTION_OPERATION,
    storedSchema: ConnectionSummary,
    normalize: (value) => parseOrFail(ConnectionId, value, ['connectionId']),
    hash: (id) => ({ connectionId: id }),
    run: async (tx, ctx, _userId, id) => {
      const before = await findConnection(tx, ctx.workspaceId, id, now);
      await tx
        .update(connections)
        .set({ revokedAt: sql`coalesce(${connections.revokedAt}, ${now.toISOString()}::timestamptz)` })
        .where(and(eq(connections.workspaceId, ctx.workspaceId), eq(connections.id, id)));
      await revokeConnectionOauthTokens(tx, ctx.workspaceId, id, now);
      const after = await findConnection(tx, ctx.workspaceId, id, now);
      return { stored: after, fresh: after, before, after };
    },
  });
  if (outcome.replayed) return { response: outcome.stored, replayed: true };
  return { response: outcome.fresh, replayed: false };
}

const LAST_USED_STEP_MS = 60 * 1000;

export async function authenticateMcpToken(db: Database, token: string, now: Date): Promise<ConnectionAuth | null> {
  return withSpan(
    SPAN_NAMES.mcpTokenAuthenticate,
    { workspace_id: 'none', session_id: NO_SESSION, feature: FEATURES.agents },
    async (span) => {
      if (!isMcpToken(token)) return null;
      return inTransaction(db, async (tx) => {
        const [row] = await tx
          .select({ id: connections.id, workspaceId: connections.workspaceId, agentActorId: connections.agentActorId })
          .from(connections)
          .innerJoin(
            workspaceMembers,
            and(eq(workspaceMembers.workspaceId, connections.workspaceId), eq(workspaceMembers.userId, connections.createdByUserId)),
          )
          .where(
            and(
              eq(connections.tokenHash, hashMcpToken(token)),
              isNull(connections.revokedAt),
              or(isNull(connections.expiresAt), gt(connections.expiresAt, now)),
            ),
          );
        if (row === undefined) return null;
        span.setAttribute(ATTRIBUTES.workspaceId, row.workspaceId);
        await tx
          .update(connections)
          .set({ lastUsedAt: now })
          .where(
            and(
              eq(connections.workspaceId, row.workspaceId),
              eq(connections.id, row.id),
              or(isNull(connections.lastUsedAt), lte(connections.lastUsedAt, new Date(now.getTime() - LAST_USED_STEP_MS))),
            ),
          );
        return ConnectionAuth.parse({ workspaceId: row.workspaceId, actorId: row.agentActorId, connectionId: row.id });
      });
    },
  );
}
