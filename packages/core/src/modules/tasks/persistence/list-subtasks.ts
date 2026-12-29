import { ListSubtasksOutput, type ExecutionContextInput } from '@physalis/contracts';
import { items, tasks, type Database } from '@physalis/db';
import { SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, asc, eq } from 'drizzle-orm';
import { parseContext } from '../../../shared/domain/index.ts';
import { normalizeSubtasksInput } from '../domain/task-activity.ts';
import { assertActorInWorkspace, assertTaskVisible } from '../../../shared/persistence/index.ts';
import { assertTaskInReadScope, readTokenScope } from '../../../shared/persistence/index.ts';
import { FEATURES, spanAttributes } from '../../../shared/persistence/index.ts';
import { enrichSummaries } from '../../../shared/persistence/index.ts';
import { summaryFrom, visibleTask } from '../../../shared/persistence/index.ts';
import { inTransaction } from '../../../shared/persistence/index.ts';

export async function listSubtasks(db: Database, context: ExecutionContextInput, taskId: string): Promise<ListSubtasksOutput> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.taskSubtasks, spanAttributes(ctx, FEATURES.tasks), async () => {
    const locator = normalizeSubtasksInput(taskId);
    return inTransaction(db, async (tx) => {
      await assertActorInWorkspace(tx, ctx);
      const scope = await readTokenScope(tx, ctx);
      const parentId = await assertTaskVisible(tx, ctx.workspaceId, locator);
      await assertTaskInReadScope(tx, ctx.workspaceId, scope, parentId);
      const rows = await summaryFrom(tx)
        .where(and(visibleTask(ctx.workspaceId), eq(tasks.parentTaskId, parentId)))
        .orderBy(asc(tasks.position), asc(items.id));
      return ListSubtasksOutput.parse({ items: await enrichSummaries(tx, ctx.workspaceId, rows) });
    });
  });
}
