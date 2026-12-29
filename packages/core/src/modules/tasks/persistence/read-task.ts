import { notFound, TaskId, type ExecutionContextInput, type TaskOutput } from '@physalis/contracts';
import { items, tasks, type Database } from '@physalis/db';
import { SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, eq, inArray, isNull, or } from 'drizzle-orm';
import type { ResolvedTaskRef } from '../domain/results.ts';
import { parseContext } from '../../../shared/domain/index.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { parseTaskLocator } from '../../../shared/domain/index.ts';
import { assertActorInWorkspace } from '../../../shared/persistence/index.ts';
import { FEATURES, spanAttributes } from '../../../shared/persistence/index.ts';
import { findTask } from '../../../shared/persistence/index.ts';
import { assertTaskInReadScope, inTransaction, readTokenScope, rootOnly, taskInScope } from '../../../shared/persistence/index.ts';

export async function getTask(db: Database, context: ExecutionContextInput, idOrRef: string): Promise<TaskOutput> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.taskRead, spanAttributes(ctx, FEATURES.tasks), async () => {
    const locator = parseTaskLocator(idOrRef);
    return inTransaction(db, async (tx) => {
      await assertActorInWorkspace(tx, ctx);
      const scope = await readTokenScope(tx, ctx);
      const condition = locator.by === 'id' ? eq(items.id, locator.id) : eq(items.ref, locator.ref);
      const task = await findTask(tx, ctx.workspaceId, condition);
      if (task === undefined) throw new DomainFailure(notFound('task'));
      await assertTaskInReadScope(tx, ctx.workspaceId, scope, task.id);
      return task;
    });
  });
}

export async function resolveTaskRefs(db: Database, context: ExecutionContextInput, refs: readonly string[]): Promise<ResolvedTaskRef[]> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.taskRead, spanAttributes(ctx, FEATURES.tasks), async () => {
    const locators = refs.map((value) => parseTaskLocator(value));
    return inTransaction(db, async (tx) => {
      await assertActorInWorkspace(tx, ctx);
      const scope = await readTokenScope(tx, ctx);
      const ids = locators.flatMap((locator) => (locator.by === 'id' ? [locator.id] : []));
      const byRef = locators.flatMap((locator) => (locator.by === 'ref' ? [locator.ref] : []));
      const rows =
        locators.length === 0
          ? []
          : await tx
              .select({ id: items.id, ref: items.ref })
              .from(items)
              .innerJoin(tasks, and(eq(tasks.workspaceId, items.workspaceId), eq(tasks.itemId, items.id)))
              .where(
                and(
                  eq(items.workspaceId, ctx.workspaceId),
                  isNull(items.deletedAt),
                  or(ids.length === 0 ? undefined : inArray(items.id, ids), byRef.length === 0 ? undefined : inArray(items.ref, byRef)),
                  taskInScope(ctx.workspaceId, scope === null ? null : rootOnly(scope)),
                ),
              );
      const found = rows.map((row) => ({ id: TaskId.parse(row.id), ref: row.ref }));
      return locators.map((locator) => {
        const task = found.find((row) => (locator.by === 'id' ? row.id === locator.id.toLowerCase() : row.ref === locator.ref));
        if (task === undefined) throw new DomainFailure(notFound('task'));
        return task;
      });
    });
  });
}
