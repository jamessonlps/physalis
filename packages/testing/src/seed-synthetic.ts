import type { TaskPriority, TaskType } from '@physalis/contracts';
import { createTask, DEFAULT_STATUSES, hashPassword } from '@physalis/core/testing';
import {
  actors,
  folders,
  items,
  lists,
  spaces,
  statuses,
  users,
  workspaceMembers,
  workspaces,
  type DbConnection,
} from '@physalis/db';
import { and, eq, isNull } from 'drizzle-orm';

function syntheticId(n: number): string {
  return `019a0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
}

export interface SyntheticList {
  id: string;
  name: string;
  spaceId: string;
  folderId: string | null;
  statusIds: { notStarted: string; active: string; closed: string };
}

export interface SyntheticTask {
  key: string;
  id: string;
  ref: string;
  title: string;
  listId: string;
  parentTaskId: string | null;
  archived: boolean;
}

export interface SyntheticWorkspace {
  id: string;
  name: string;
  userActorId: string;
  agentActorId: string;
  spaceIds: [string, string];
  folderId: string;
  lists: SyntheticList[];
}

export interface SeededWorkspace extends SyntheticWorkspace {
  tasks: SyntheticTask[];
}

export interface SyntheticSeed {
  devUser: { id: string; email: string };
  workspaces: [SeededWorkspace, SeededWorkspace];
}

const DEV_USER = { id: syntheticId(1), email: 'dev@physalis.local' } as const;

const WORKSPACE_NAMES = ['Aurora Studio', 'Breeze Cooperative'] as const;

const LIST_SHAPES = [
  { name: 'Backlog', space: 0, inFolder: false },
  { name: 'Current sprint', space: 0, inFolder: true },
  { name: 'Routine', space: 1, inFolder: false },
] as const;

interface TaskShape {
  key: string;
  title: string;
  description: string;
  list: 0 | 1 | 2;
  parent?: string;
  archived?: true;
  taskType?: TaskType;
  priority?: TaskPriority;
}

const TASK_SHAPES: readonly [readonly TaskShape[], readonly TaskShape[]] = [
  [
    { key: 'seed-1', title: 'Review the launch action', description: 'Check the final version with the production team.', list: 0, taskType: 'milestone', priority: 'urgent' },
    { key: 'seed-2', title: 'Prepare production report', description: 'Numbers of October and November.', list: 1, taskType: 'improvement', priority: 'high' },
    { key: 'seed-3', title: 'Check numbers in the report', description: 'Compare with the spreadsheet.', list: 1, parent: 'seed-2', priority: 'normal' },
    { key: 'seed-4', title: 'Old winter café campaign', description: 'Closed last year.', list: 0, archived: true },
  ],
  [
    { key: 'seed-1', title: 'Organize the cooperation meeting', description: 'Agenda, invitation and minutes.', list: 0, taskType: 'research', priority: 'high' },
    { key: 'seed-2', title: 'Update the price quotes', description: 'Suppliers of the region.', list: 2, taskType: 'bug', priority: 'urgent' },
    { key: 'seed-3', title: 'Check prices of the quote', description: 'Three budgets per item.', list: 2, parent: 'seed-2' },
    { key: 'seed-4', title: 'Past winter soirée', description: 'Archived after the balance.', list: 0, archived: true, taskType: 'improvement' },
  ],
];

const SEED_ARCHIVED_AT = new Date('2026-10-01T12:00:00.000Z');

const STATUS_KEY = { not_started: 'notStarted', active: 'active', closed: 'closed' } as const;

function planWorkspace(index: 0 | 1): SyntheticWorkspace {
  const base = (index + 1) * 1000;
  const folderId = syntheticId(base + 10);
  const spaceIds: [string, string] = [syntheticId(base + 4), syntheticId(base + 5)];
  return {
    id: syntheticId(base + 1),
    name: WORKSPACE_NAMES[index],
    userActorId: syntheticId(base + 2),
    agentActorId: syntheticId(base + 3),
    spaceIds,
    folderId,
    lists: LIST_SHAPES.map((shape, listIndex) => {
      const listBase = base + 100 + listIndex * 10;
      return {
        id: syntheticId(listBase),
        name: shape.name,
        spaceId: spaceIds[shape.space],
        folderId: shape.inFolder ? folderId : null,
        statusIds: {
          notStarted: syntheticId(listBase + 1),
          active: syntheticId(listBase + 2),
          closed: syntheticId(listBase + 3),
        },
      };
    }),
  };
}

async function seedTasks(connection: DbConnection, workspace: SyntheticWorkspace, shapes: readonly TaskShape[]): Promise<SyntheticTask[]> {
  const created: SyntheticTask[] = [];
  const ctx = { workspaceId: workspace.id, actorId: workspace.userActorId };
  for (const shape of shapes) {
    const list = workspace.lists[shape.list];
    if (list === undefined) throw new Error(`List ${String(shape.list)} missing from the seed.`);
    const parent = created.find((task) => task.key === shape.parent);
    const response = await createTask(
      connection.db,
      ctx,
      {
        listId: list.id,
        title: shape.title,
        descriptionMd: shape.description,
        parentTaskId: parent?.id ?? null,
        taskType: shape.taskType ?? null,
        priority: shape.priority ?? null,
      },
      shape.key,
    );
    if (shape.archived === true) {
      await connection.db
        .update(items)
        .set({ archivedAt: SEED_ARCHIVED_AT })
        .where(and(eq(items.workspaceId, workspace.id), eq(items.id, response.id), isNull(items.archivedAt)));
    }
    created.push({
      key: shape.key,
      id: response.id,
      ref: response.ref,
      title: shape.title,
      listId: list.id,
      parentTaskId: parent?.id ?? null,
      archived: shape.archived === true,
    });
  }
  return created;
}

export interface SeedOptions {
  userPassword?: string;
}

export async function seedSynthetic(connection: DbConnection, options: SeedOptions = {}): Promise<SyntheticSeed> {
  const planned = [planWorkspace(0), planWorkspace(1)] as const;
  await connection.db.transaction(async (tx) => {
    await tx.insert(users).values({ id: DEV_USER.id, email: DEV_USER.email, locale: 'en' }).onConflictDoNothing();
    for (const workspace of planned) {
      await tx.insert(workspaces).values({ id: workspace.id, name: workspace.name }).onConflictDoNothing();
      await tx
        .insert(workspaceMembers)
        .values({ workspaceId: workspace.id, userId: DEV_USER.id })
        .onConflictDoNothing();
      await tx
        .insert(actors)
        .values([
          { id: workspace.userActorId, workspaceId: workspace.id, kind: 'user', userId: DEV_USER.id, name: 'Dev Physalis' },
          { id: workspace.agentActorId, workspaceId: workspace.id, kind: 'agent', name: 'Synthetic agent' },
        ])
        .onConflictDoNothing();
      const [firstSpaceId, secondSpaceId] = workspace.spaceIds;
      await tx
        .insert(spaces)
        .values([
          { id: firstSpaceId, workspaceId: workspace.id, name: 'Product', position: 'a0' },
          { id: secondSpaceId, workspaceId: workspace.id, name: 'Operations', position: 'a1' },
        ])
        .onConflictDoNothing();
      await tx
        .insert(folders)
        .values({ id: workspace.folderId, workspaceId: workspace.id, spaceId: firstSpaceId, pathIds: [workspace.folderId], name: 'Releases', position: 'a0' })
        .onConflictDoNothing();
      await tx
        .insert(lists)
        .values(
          workspace.lists.map((list, position) => ({
            id: list.id,
            workspaceId: workspace.id,
            spaceId: list.spaceId,
            folderId: list.folderId,
            name: list.name,
            position: `a${String(position)}`,
          })),
        )
        .onConflictDoNothing();
      await tx
        .insert(statuses)
        .values(
          workspace.lists.flatMap((list) =>
            DEFAULT_STATUSES.map((status) => ({
              id: list.statusIds[STATUS_KEY[status.group]],
              workspaceId: workspace.id,
              listId: list.id,
              isDefault: true,
              ...status,
            })),
          ),
        )
        .onConflictDoNothing();
    }
  });
  if (options.userPassword !== undefined) {
    await connection.db
      .update(users)
      .set({ passwordHash: await hashPassword(options.userPassword) })
      .where(and(eq(users.id, DEV_USER.id), isNull(users.passwordHash)));
  }
  const [first, second] = planned;
  return {
    devUser: DEV_USER,
    workspaces: [
      { ...first, tasks: await seedTasks(connection, first, TASK_SHAPES[0]) },
      { ...second, tasks: await seedTasks(connection, second, TASK_SHAPES[1]) },
    ],
  };
}
