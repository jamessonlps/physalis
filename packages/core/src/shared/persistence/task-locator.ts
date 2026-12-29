import { notFound, TaskId, type WorkspaceId } from '@physalis/contracts';
import { items, tasks } from '@physalis/db';
import { and, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { DomainFailure } from '../domain/errors.ts';
import type { ReadScope } from '../domain/read-scope.ts';
import { parseTaskLocator } from '../domain/task-ref.ts';
import { assertTasksInScope } from './read-scope.ts';
import type { Transaction } from './transaction.ts';

export function taskLocatorCondition(locator: string): SQL {
  const parsed = parseTaskLocator(locator);
  return parsed.by === 'id' ? eq(items.id, parsed.id) : eq(items.ref, parsed.ref);
}

export function itemLocatorCondition(locator: string): SQL {
  return z.uuid().safeParse(locator).success ? eq(items.id, locator.toLowerCase()) : eq(items.ref, locator);
}

const LocatedTask = z.object({ id: TaskId, archived: z.boolean() });

export type LocatedTask = z.infer<typeof LocatedTask>;

export async function locateTaskBy(tx: Transaction, workspaceId: WorkspaceId, locator: string): Promise<LocatedTask | undefined> {
  const [row] = await tx
    .select({ id: items.id, archived: sql<boolean>`${items.archivedAt} is not null` })
    .from(items)
    .innerJoin(tasks, and(eq(tasks.workspaceId, items.workspaceId), eq(tasks.itemId, items.id)))
    .where(and(eq(items.workspaceId, workspaceId), isNull(items.deletedAt), taskLocatorCondition(locator)));
  return row === undefined ? undefined : LocatedTask.parse(row);
}

const RefRow = z.object({ id: TaskId, ref: z.string() });

export async function resolveTaskLocators(tx: Transaction, workspaceId: WorkspaceId, locators: readonly string[]): Promise<TaskId[]> {
  const parsed = locators.map((locator) => parseTaskLocator(locator));
  const refs = [...new Set(parsed.flatMap((locator) => (locator.by === 'ref' ? [locator.ref] : [])))];
  const idOfRef = new Map<string, TaskId>();
  if (refs.length > 0) {
    const rows = await tx
      .select({ id: items.id, ref: items.ref })
      .from(items)
      .innerJoin(tasks, and(eq(tasks.workspaceId, items.workspaceId), eq(tasks.itemId, items.id)))
      .where(and(eq(items.workspaceId, workspaceId), isNull(items.deletedAt), inArray(items.ref, refs)));
    for (const row of rows.map((found) => RefRow.parse(found))) idOfRef.set(row.ref, row.id);
  }
  return parsed.map((locator) => {
    if (locator.by === 'id') return TaskId.parse(locator.id.toLowerCase());
    const id = idOfRef.get(locator.ref);
    if (id === undefined) throw new DomainFailure(notFound('task'));
    return id;
  });
}

export async function assertTaskLocatorsInScope(tx: Transaction, workspaceId: WorkspaceId, scope: ReadScope, locators: readonly string[]): Promise<void> {
  await assertTasksInScope(tx, workspaceId, scope, await resolveTaskLocators(tx, workspaceId, locators));
}
