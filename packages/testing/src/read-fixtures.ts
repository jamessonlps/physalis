import { items, statuses, tasks, type Database } from '@physalis/db';
import { eq, sql } from 'drizzle-orm';

type Status = typeof statuses.$inferSelect;

export async function archiveTask(db: Database, taskId: string): Promise<void> {
  await db.update(items).set({ archivedAt: sql`now()` }).where(eq(items.id, taskId));
}

export async function deleteTask(db: Database, taskId: string): Promise<void> {
  await db.update(items).set({ deletedAt: sql`now()` }).where(eq(items.id, taskId));
}

export async function setTaskPosition(db: Database, taskId: string, position: string): Promise<void> {
  await db.update(tasks).set({ position }).where(eq(tasks.itemId, taskId));
}

export async function addStatus(
  db: Database,
  input: { workspaceId: string; listId: string; group: Status['group']; position: string; name?: string },
): Promise<Status> {
  const [created] = await db
    .insert(statuses)
    .values({
      workspaceId: input.workspaceId,
      listId: input.listId,
      name: input.name ?? 'Status extra',
      color: 'purple',
      group: input.group,
      position: input.position,
    })
    .returning();
  if (created === undefined) throw new Error('The INSERT did not return the created status.');
  return created;
}
