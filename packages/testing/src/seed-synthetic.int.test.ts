import { getTask, searchTasks, verifyPassword } from '@physalis/core/testing';
import {
  activity,
  actors,
  folders,
  idempotencyKeys,
  items,
  lists,
  migrate,
  refCounters,
  spaces,
  statuses,
  tasks,
  users,
  workspaceMembers,
  workspaces,
} from '@physalis/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedSynthetic } from './seed-synthetic.ts';
import { TEST_USER_PASSWORD } from './test-credentials.ts';
import { openTestDb, type TestDb } from './test-db.ts';

let testDb: TestDb;

beforeAll(async () => {
  testDb = await openTestDb();
});

afterAll(async () => {
  await testDb.dispose();
});

describe('[db:seed-two-workspaces] synthetic seed', () => {
  it('[db:seed-two-workspaces] the test template already comes with two fictional workspaces', async () => {
    const rows = await testDb.db.select({ name: workspaces.name }).from(workspaces).orderBy(workspaces.name);
    expect(rows).toEqual([{ name: 'Aurora Studio' }, { name: 'Breeze Cooperative' }]);
  });

  it('[db:seed-two-workspaces] a dev user, with the seed password, is a member of both workspaces', async () => {
    const devUsers = await testDb.db.select().from(users);
    expect(devUsers).toHaveLength(1);
    expect(devUsers[0]).toMatchObject({ email: 'dev@physalis.local', timezone: 'America/Sao_Paulo', locale: 'en' });
    expect(await verifyPassword(TEST_USER_PASSWORD, devUsers[0]?.passwordHash ?? null)).toBe(true);
    const members = await testDb.db.select().from(workspaceMembers);
    expect(members.map((member) => member.userId)).toEqual([devUsers[0]?.id, devUsers[0]?.id]);
    expect(new Set(members.map((member) => member.workspaceId)).size).toBe(2);
    expect(members.map((member) => member.role)).toEqual(['owner', 'owner']);
  });

  it('[db:seed-two-workspaces] each workspace has a user actor and an agent actor', async () => {
    const all = await testDb.db.select().from(actors);
    expect(all).toHaveLength(4);
    for (const workspace of await testDb.db.select().from(workspaces)) {
      const own = all.filter((actor) => actor.workspaceId === workspace.id);
      expect(own.map((actor) => actor.kind).sort()).toEqual(['agent', 'user']);
      expect(own.find((actor) => actor.kind === 'user')?.userId).not.toBeNull();
      expect(own.find((actor) => actor.kind === 'agent')?.userId).toBeNull();
    }
  });

  it('[db:seed-two-workspaces] each workspace has spaces, a folder and lists, all of them its own', async () => {
    for (const workspace of await testDb.db.select().from(workspaces)) {
      const ownSpaces = await testDb.db.select().from(spaces).where(eq(spaces.workspaceId, workspace.id));
      const ownFolders = await testDb.db.select().from(folders).where(eq(folders.workspaceId, workspace.id));
      const ownLists = await testDb.db.select().from(lists).where(eq(lists.workspaceId, workspace.id));
      expect(ownSpaces.map((space) => space.name).sort()).toEqual(['Operations', 'Product']);
      expect(ownFolders.map((folder) => folder.name)).toEqual(['Releases']);
      expect(ownLists.map((list) => list.name).sort()).toEqual(['Backlog', 'Current sprint', 'Routine']);
      expect(ownLists.filter((list) => list.folderId !== null).map((list) => list.name)).toEqual(['Current sprint']);
    }
  });

  it('[db:seed-two-workspaces] every list has the three default statuses, one per group', async () => {
    const allLists = await testDb.db.select().from(lists);
    expect(allLists).toHaveLength(6);
    for (const list of allLists) {
      const own = await testDb.db.select().from(statuses).where(eq(statuses.listId, list.id)).orderBy(statuses.position);
      expect(own.map((status) => [status.name, status.group, status.isDefault])).toEqual([
        ['To do', 'not_started', true],
        ['In progress', 'active', true],
        ['Done', 'closed', true],
      ]);
    }
  });

  it('[db:seed-two-workspaces] each workspace has tasks created by the core: with accents, one subtask and one archived', async () => {
    const seed = await seedSynthetic(testDb);
    for (const workspace of seed.workspaces) {
      const ctx = { workspaceId: workspace.id, actorId: workspace.userActorId };
      expect(workspace.tasks.map((task) => task.ref)).toEqual(['TASK-1', 'TASK-2', 'TASK-3', 'TASK-4']);
      expect(workspace.tasks.some((task) => /[áéíóúâêôãõç]/i.test(task.title))).toBe(true);
      const [, parent, child, archived] = workspace.tasks;
      expect(child?.parentTaskId).toBe(parent?.id);
      expect((await getTask(testDb.db, ctx, child?.ref ?? '')).parentTaskId).toBe(parent?.id);
      expect(archived?.archived).toBe(true);
      expect((await getTask(testDb.db, ctx, archived?.ref ?? '')).archivedAt).toBe('2026-10-01T12:00:00.000Z');
      expect((await searchTasks(testDb.db, ctx, { q: archived?.title ?? '' })).items).toEqual([]);
      const log = await testDb.db.select().from(activity).where(eq(activity.workspaceId, workspace.id));
      expect(log.map((entry) => entry.operation)).toEqual(['create_task', 'create_task', 'create_task', 'create_task']);
      const keys = await testDb.db.select().from(idempotencyKeys).where(eq(idempotencyKeys.workspaceId, workspace.id));
      expect(keys.map((key) => key.key).sort()).toEqual(['seed-1', 'seed-2', 'seed-3', 'seed-4']);
    }
  });

  it('[db:seed-two-workspaces] the seed tasks have varied types and only the architecture priorities (none low)', async () => {
    const rows = await testDb.db.select({ taskType: tasks.taskType, priority: tasks.priority }).from(tasks);

    expect(new Set(rows.map((row) => row.taskType))).toEqual(new Set(['task', 'bug', 'improvement', 'research', 'milestone']));
    const priorities = new Set(rows.map((row) => row.priority));
    expect(priorities).toEqual(new Set(['urgent', 'high', 'normal', null]));
  });

  it('[db:seed-two-workspaces] returns the stored IDs and running again duplicates nothing', async () => {
    const before = await countRows();

    const seed = await seedSynthetic(testDb);

    expect(await countRows()).toEqual(before);
    expect(seed.workspaces.map((workspace) => workspace.name)).toEqual(['Aurora Studio', 'Breeze Cooperative']);
    const stored = await testDb.db.select({ id: workspaces.id }).from(workspaces);
    expect(stored.map((row) => row.id).sort()).toEqual(seed.workspaces.map((workspace) => workspace.id).sort());
    const [firstList] = seed.workspaces[0].lists;
    const [status] = await testDb.db
      .select({ name: statuses.name })
      .from(statuses)
      .where(eq(statuses.id, firstList?.statusIds.active ?? ''));
    expect(status?.name).toBe('In progress');
  });

  it('[db:seed-two-workspaces] running the seed with another password does not replace a password already set', async () => {
    const [before] = await testDb.db.select({ hash: users.passwordHash }).from(users);

    await seedSynthetic(testDb, { userPassword: 'another-very-long-password' });

    const [after] = await testDb.db.select({ hash: users.passwordHash }).from(users);
    expect(after?.hash).toBe(before?.hash);
  });

  it('[db:seed-two-workspaces] with no password given, the dev user has no password (cannot log in)', async () => {
    const empty = await openTestDb({ template: 'template0' });
    try {
      await migrate(empty);
      await seedSynthetic(empty);

      const [devUser] = await empty.db.select({ hash: users.passwordHash }).from(users);
      expect(devUser?.hash).toBeNull();
    } finally {
      await empty.dispose();
    }
  });

  async function countRows(): Promise<number[]> {
    const counts = await Promise.all(
      [users, workspaces, workspaceMembers, actors, spaces, folders, lists, statuses, items, tasks, activity, idempotencyKeys, refCounters].map(async (table) => {
        const rows = await testDb.db.select().from(table);
        return rows.length;
      }),
    );
    return counts;
  }
});
