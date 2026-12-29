import {
  AgentSessionId,
  ConnectionId,
  ListWorkPeriodsOutput,
  notFound,
  WorkPeriodOutput,
  type ExecutionContextInput,
  type ListWorkPeriodsInput,
  type WorkspaceId,
} from '@physalis/contracts';
import { actors, agentSessions, connections } from '@physalis/db';
import type { Database } from '@physalis/db';
import { SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, desc, eq, sql, type SQL } from 'drizzle-orm';
import { DomainFailure, encodeCursor, parseContext, parseOrFail } from '../../../shared/domain/index.ts';
import { normalizeWorkPeriodsInput } from '../domain/work-period-page.ts';
import { WorkPeriodCursorKey } from '../domain/cursor.ts';
import { periodTotals } from './period-totals.ts';
import {
  assertUserActor,
  FEATURES,
  inTransaction,
  SESSION_COLUMNS,
  spanAttributes,
  toWorkPeriodOutput,
  type Transaction,
} from '../../../shared/persistence/index.ts';

const STARTED_AT_MICROSECONDS = sql<string>`to_char(${agentSessions.startedAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

async function selectPeriods(tx: Transaction, workspaceId: WorkspaceId, where: SQL | undefined, lock: boolean, limit?: number) {
  const query = tx
    .select({ ...SESSION_COLUMNS, agentName: actors.name, connectionId: connections.id, startedAtMicros: STARTED_AT_MICROSECONDS })
    .from(agentSessions)
    .innerJoin(actors, and(eq(actors.workspaceId, agentSessions.workspaceId), eq(actors.id, agentSessions.agentActorId)))
    .leftJoin(connections, and(eq(connections.workspaceId, agentSessions.workspaceId), eq(connections.agentActorId, agentSessions.agentActorId)))
    .where(and(eq(agentSessions.workspaceId, workspaceId), where))
    .orderBy(desc(agentSessions.startedAt), desc(agentSessions.id));
  const limited = limit === undefined ? query : query.limit(limit);
  return lock ? limited.for('no key update', { of: agentSessions }) : limited;
}

export async function findSession(tx: Transaction, workspaceId: WorkspaceId, sessionId: AgentSessionId, lock: boolean) {
  const [row] = await selectPeriods(tx, workspaceId, eq(agentSessions.id, sessionId), lock);
  if (row === undefined) throw new DomainFailure(notFound('agent_session'));
  return row;
}

export async function listWorkPeriods(
  db: Database,
  context: ExecutionContextInput,
  connectionId: string,
  input: ListWorkPeriodsInput,
  now: Date,
): Promise<ListWorkPeriodsOutput> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.agentSessionList, spanAttributes(ctx, FEATURES.agents), async () => {
    const id = ConnectionId.safeParse(connectionId);
    return inTransaction(db, async (tx) => {
      await assertUserActor(tx, ctx);
      if (!id.success) throw new DomainFailure(notFound('connection'));
      const [connection] = await tx
        .select({ agentActorId: connections.agentActorId })
        .from(connections)
        .where(and(eq(connections.workspaceId, ctx.workspaceId), eq(connections.id, id.data)));
      if (connection === undefined) throw new DomainFailure(notFound('connection'));
      const query = normalizeWorkPeriodsInput(id.data, input);
      const after =
        query.after === null
          ? undefined
          : sql`(${agentSessions.startedAt}, ${agentSessions.id}) < (${query.after.c}::timestamptz, ${query.after.id}::uuid)`;
      const rows = await selectPeriods(tx, ctx.workspaceId, and(eq(agentSessions.agentActorId, connection.agentActorId), after), false, query.limit + 1);
      const page = rows.slice(0, query.limit);
      const totals = await periodTotals(
        tx,
        ctx.workspaceId,
        page.map((row) => row.id),
      );
      const last = page.at(-1);
      return ListWorkPeriodsOutput.parse({
        items: page.map((row) => toWorkPeriodOutput(row, { agentName: row.agentName, connectionId: row.connectionId, totals: totals.get(row.id) ?? [] }, now)),
        nextCursor:
          rows.length > query.limit && last !== undefined
            ? encodeCursor(query.queryHash, WorkPeriodCursorKey.parse({ c: last.startedAtMicros, id: last.id }))
            : null,
      });
    });
  });
}

export async function getWorkPeriod(db: Database, context: ExecutionContextInput, sessionId: string, now: Date): Promise<WorkPeriodOutput> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.agentSessionRead, spanAttributes(ctx, FEATURES.agents), async () => {
    const id = parseOrFail(AgentSessionId, sessionId, ['sessionId']);
    return inTransaction(db, async (tx) => {
      await assertUserActor(tx, ctx);
      const row = await findSession(tx, ctx.workspaceId, id, false);
      const totals = await periodTotals(tx, ctx.workspaceId, [row.id]);
      return toWorkPeriodOutput(row, { agentName: row.agentName, connectionId: row.connectionId, totals: totals.get(row.id) ?? [] }, now);
    });
  });
}
