import { SESSION_WRITE_OPERATIONS, SessionWriteOperation, type SessionWriteTotal, type WorkspaceId } from '@physalis/contracts';
import { activity, agentSessions } from '@physalis/db';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { MOVE_DOC_OPERATION } from '../../docs/index.ts';
import type { Transaction } from '../../../shared/persistence/index.ts';
import { totalsByPeriod } from '../domain/work-period-page.ts';

export const PURGED_DOC_MOVE = sql`not (${activity.operation} = ${MOVE_DOC_OPERATION} and ${activity.itemId} is null)`;

const CountRow = z.object({ sessionId: z.uuid(), operation: SessionWriteOperation, count: z.number() });

export async function periodTotals(tx: Transaction, workspaceId: WorkspaceId, sessionIds: readonly string[]): Promise<ReadonlyMap<string, SessionWriteTotal[]>> {
  if (sessionIds.length === 0) return new Map();
  const rows = await tx
    .select({ sessionId: activity.sessionId, operation: activity.operation, count: sql<number>`(count(*))::int` })
    .from(activity)
    .innerJoin(agentSessions, and(eq(agentSessions.workspaceId, activity.workspaceId), eq(agentSessions.id, activity.sessionId)))
    .where(
      and(
        eq(activity.workspaceId, workspaceId),
        inArray(activity.sessionId, [...sessionIds]),
        eq(activity.actorId, agentSessions.agentActorId),
        inArray(activity.operation, [...SESSION_WRITE_OPERATIONS]),
        PURGED_DOC_MOVE,
      ),
    )
    .groupBy(activity.sessionId, activity.operation);
  return totalsByPeriod(rows.map((row) => CountRow.parse(row)));
}
