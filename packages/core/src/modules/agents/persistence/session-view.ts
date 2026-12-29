import { ConnectionScope, forbidden, McpSessionView, OpenWorkPeriod, type ExecutionContextInput } from '@physalis/contracts';
import { actors, agentSessions, connections, users, workspaceMembers, type Database } from '@physalis/db';
import { and, eq, gt, isNull, or } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import { DomainFailure, parseContext, periodLastWriteAt } from '../../../shared/domain/index.ts';
import { assertActorInWorkspace, connectionPlaceRoots, inTransaction, isoOrNull, SESSION_COLUMNS, SessionColumnsRow } from '../../../shared/persistence/index.ts';
import { placesWithPaths } from '../../hierarchy/index.ts';
import { todayInTimezone } from '../domain/session-view.ts';

export async function readAgentSessionView(db: Database, context: ExecutionContextInput, now: Date): Promise<McpSessionView> {
  const ctx = parseContext(context);
  return inTransaction(db, async (tx) => {
    await assertActorInWorkspace(tx, ctx);
    if (ctx.tokenId === undefined) throw new DomainFailure(forbidden());
    const agent = alias(actors, 'session_view_agent');
    const person = alias(actors, 'session_view_person');
    const [connection] = await tx
      .select({
        id: connections.id,
        name: connections.name,
        scopes: connections.scopes,
        expiresAt: connections.expiresAt,
        agentName: agent.name,
        personId: person.id,
        personName: person.name,
        timezone: users.timezone,
      })
      .from(connections)
      .innerJoin(agent, and(eq(agent.workspaceId, connections.workspaceId), eq(agent.id, connections.agentActorId)))
      .innerJoin(workspaceMembers, and(eq(workspaceMembers.workspaceId, connections.workspaceId), eq(workspaceMembers.userId, connections.createdByUserId)))
      .innerJoin(users, eq(users.id, connections.createdByUserId))
      .innerJoin(person, and(eq(person.workspaceId, connections.workspaceId), eq(person.userId, connections.createdByUserId)))
      .where(
        and(
          eq(connections.workspaceId, ctx.workspaceId),
          eq(connections.id, ctx.tokenId),
          eq(connections.agentActorId, ctx.actorId),
          isNull(connections.revokedAt),
          or(isNull(connections.expiresAt), gt(connections.expiresAt, now)),
        ),
      );
    if (connection === undefined) throw new DomainFailure(forbidden());
    const roots = await connectionPlaceRoots(tx, ctx.workspaceId, connection.id);
    const [open] = await tx
      .select(SESSION_COLUMNS)
      .from(agentSessions)
      .where(
        and(
          eq(agentSessions.workspaceId, ctx.workspaceId),
          eq(agentSessions.agentActorId, ctx.actorId),
          isNull(agentSessions.endedAt),
          gt(agentSessions.expiresAt, now),
        ),
      );
    const period = open === undefined ? null : SessionColumnsRow.parse(open);
    return McpSessionView.parse({
      workspaceId: ctx.workspaceId,
      agent: { actorId: ctx.actorId, name: connection.agentName },
      connection: {
        id: connection.id,
        name: connection.name,
        scopes: z.array(ConnectionScope).parse(connection.scopes),
        places: await placesWithPaths(tx, ctx.workspaceId, roots, true),
        expiresAt: isoOrNull(connection.expiresAt),
      },
      person: { actorId: connection.personId, name: connection.personName, timezone: connection.timezone },
      now: now.toISOString(),
      today: todayInTimezone(now, connection.timezone),
      period:
        period === null
          ? null
          : OpenWorkPeriod.parse({ id: period.id, startedAt: period.startedAt.toISOString(), lastWriteAt: periodLastWriteAt(period).toISOString() }),
    });
  });
}
