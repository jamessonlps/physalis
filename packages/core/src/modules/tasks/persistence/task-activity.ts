import {
  ActivityEntry,
  ListTaskActivityOutput,
  type ExecutionContextInput,
  type ListTaskActivityInput,
} from '@physalis/contracts';
import { activity, actors, agentSessions, type Database } from '@physalis/db';
import { SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, asc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { parseContext } from '../../../shared/domain/index.ts';
import { encodeCursor } from '../../../shared/domain/index.ts';
import { ActivityCursorKey } from '../domain/cursor.ts';
import { activityChanges, activityDetail, normalizeTaskActivityInput, taskActivityPage } from '../domain/task-activity.ts';
import { assertActorInWorkspace, assertTaskVisible } from '../../../shared/persistence/index.ts';
import { assertTaskInReadScope, readTokenScope } from '../../../shared/persistence/index.ts';
import { FEATURES, spanAttributes } from '../../../shared/persistence/index.ts';
import { inTransaction } from '../../../shared/persistence/index.ts';

export const CREATED_AT_MICROSECONDS = sql<string>`to_char(${activity.createdAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

const ActivityRow = z.object({
  id: z.uuid(),
  operation: z.string(),
  revision: z.int().nullable(),
  createdAt: z.date(),
  cursorAt: z.string(),
  before: z.unknown(),
  after: z.unknown(),
  actorId: z.uuid(),
  actorKind: z.string(),
  actorName: z.string(),
  sessionId: z.uuid().nullable(),
  sessionName: z.string().nullable(),
});

export async function listTaskActivity(
  db: Database,
  context: ExecutionContextInput,
  taskId: string,
  input: ListTaskActivityInput,
): Promise<ListTaskActivityOutput> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.taskActivity, spanAttributes(ctx, FEATURES.tasks), async () => {
    const query = normalizeTaskActivityInput(taskId, input);
    return inTransaction(db, async (tx) => {
      await assertActorInWorkspace(tx, ctx);
      const scope = await readTokenScope(tx, ctx);
      const taskId = await assertTaskVisible(tx, ctx.workspaceId, query.taskId);
      await assertTaskInReadScope(tx, ctx.workspaceId, scope, taskId);
      const page = taskActivityPage(taskId, query.cursor);
      const after =
        page.after === null
          ? undefined
          : sql`(${activity.createdAt}, ${activity.id}) > (${page.after.c}::timestamptz, ${page.after.id}::uuid)`;
      const rows = await tx
        .select({
          id: activity.id,
          operation: activity.operation,
          revision: activity.revision,
          createdAt: activity.createdAt,
          cursorAt: CREATED_AT_MICROSECONDS,
          before: activity.before,
          after: activity.after,
          actorId: actors.id,
          actorKind: actors.kind,
          actorName: actors.name,
          sessionId: activity.sessionId,
          sessionName: agentSessions.name,
        })
        .from(activity)
        .innerJoin(actors, and(eq(actors.workspaceId, activity.workspaceId), eq(actors.id, activity.actorId)))
        .leftJoin(agentSessions, and(eq(agentSessions.workspaceId, activity.workspaceId), eq(agentSessions.id, activity.sessionId)))
        .where(and(eq(activity.workspaceId, ctx.workspaceId), eq(activity.itemId, taskId), after))
        .orderBy(asc(activity.createdAt), asc(activity.id))
        .limit(query.limit + 1);
      const found = rows.slice(0, query.limit).map((row) => ActivityRow.parse(row));
      const last = found.at(-1);
      const nextCursor =
        rows.length > query.limit && last !== undefined
          ? encodeCursor(page.queryHash, ActivityCursorKey.parse({ c: last.cursorAt, id: last.id }))
          : null;
      return ListTaskActivityOutput.parse({
        items: found.map((row) =>
          ActivityEntry.parse({
            id: row.id,
            operation: row.operation,
            revision: row.revision,
            createdAt: row.createdAt.toISOString(),
            actor: { id: row.actorId, kind: row.actorKind, name: row.actorName },
            session: row.sessionId === null ? null : { id: row.sessionId, name: row.sessionName },
            changes: activityChanges(row.operation, row.before, row.after),
            detail: activityDetail(row.operation, row.before, row.after),
          }),
        ),
        nextCursor,
      });
    });
  });
}
