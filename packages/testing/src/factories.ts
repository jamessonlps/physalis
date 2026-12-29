import { DEFAULT_STATUSES, insertFolder } from '@physalis/core/testing';
import { and, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import {
  actors,
  folders,
  lists,
  spaces,
  statuses,
  users,
  workspaceMembers,
  workspaces,
  type Database,
} from '@physalis/db';

type User = typeof users.$inferSelect;
type Workspace = typeof workspaces.$inferSelect;
type Actor = typeof actors.$inferSelect;
type Space = typeof spaces.$inferSelect;
type Folder = typeof folders.$inferSelect;
type List = typeof lists.$inferSelect;
type Status = typeof statuses.$inferSelect;

function onlyRow<T>(rows: readonly T[]): T {
  const [row] = rows;
  if (row === undefined) throw new Error('The INSERT did not return the created row.');
  return row;
}

export async function createUser(db: Database, overrides: { email?: string; timezone?: string; locale?: 'en' | 'pt-BR' } = {}): Promise<User> {
  return onlyRow(
    await db
      .insert(users)
      .values({
        email: overrides.email ?? `user-${randomUUID()}@example.test`,
        ...(overrides.timezone === undefined ? {} : { timezone: overrides.timezone }),
        ...(overrides.locale === undefined ? {} : { locale: overrides.locale }),
      })
      .returning(),
  );
}

export async function createWorkspace(db: Database, overrides: { name?: string } = {}): Promise<Workspace> {
  return onlyRow(await db.insert(workspaces).values({ name: overrides.name ?? 'Workspace of test' }).returning());
}

export async function createAgentActor(
  db: Database,
  input: { workspaceId: string; name?: string; systemKey?: 'brain' },
): Promise<Actor> {
  return onlyRow(
    await db
      .insert(actors)
      .values({ workspaceId: input.workspaceId, kind: 'agent', name: input.name ?? 'Test agent', systemKey: input.systemKey ?? null })
      .returning(),
  );
}

export async function createUserActor(
  db: Database,
  input: { workspaceId: string; name?: string },
): Promise<{ user: User; actor: Actor }> {
  const user = await createUser(db);
  await db.insert(workspaceMembers).values({ workspaceId: input.workspaceId, userId: user.id });
  const actor = onlyRow(
    await db
      .insert(actors)
      .values({ workspaceId: input.workspaceId, kind: 'user', userId: user.id, name: input.name ?? 'Test person' })
      .returning(),
  );
  return { user, actor };
}

export async function createSpace(
  db: Database,
  input: { workspaceId: string; name?: string; position?: string },
): Promise<Space> {
  return onlyRow(
    await db
      .insert(spaces)
      .values({ workspaceId: input.workspaceId, name: input.name ?? 'Test space', position: input.position ?? 'a0' })
      .returning(),
  );
}

export async function createFolder(
  db: Database,
  input: { workspaceId: string; spaceId: string; parentFolderId?: string; name?: string; position?: string },
): Promise<Folder> {
  const parentPath =
    input.parentFolderId === undefined
      ? []
      : onlyRow(
          await db
            .select({ pathIds: folders.pathIds })
            .from(folders)
            .where(and(eq(folders.workspaceId, input.workspaceId), eq(folders.id, input.parentFolderId))),
        ).pathIds;
  const id = await insertFolder(db, {
    workspaceId: input.workspaceId,
    spaceId: input.spaceId,
    parentPath,
    name: input.name ?? 'Folder of test',
    position: input.position ?? 'a0',
  });
  return onlyRow(await db.select().from(folders).where(eq(folders.id, id)));
}

export async function createList(
  db: Database,
  input: { workspaceId: string; spaceId: string; folderId?: string; name?: string; position?: string },
): Promise<{ list: List; notStarted: Status; active: Status; closed: Status }> {
  const list = onlyRow(
    await db
      .insert(lists)
      .values({
        workspaceId: input.workspaceId,
        spaceId: input.spaceId,
        ...(input.folderId === undefined ? {} : { folderId: input.folderId }),
        name: input.name ?? 'Test list',
        position: input.position ?? 'a0',
      })
      .returning(),
  );
  const created = await db
    .insert(statuses)
    .values(DEFAULT_STATUSES.map((status) => ({ ...status, workspaceId: input.workspaceId, listId: list.id, isDefault: true })))
    .returning();
  const notStarted = created.find((status) => status.group === 'not_started');
  const active = created.find((status) => status.group === 'active');
  const closed = created.find((status) => status.group === 'closed');
  if (!notStarted || !active || !closed) throw new Error('The list should have been created with three statuses.');
  return { list, notStarted, active, closed };
}
