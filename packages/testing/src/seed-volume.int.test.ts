import { activity, actors, items, lists, statuses, tasks, workspaces } from '@physalis/db';
import { and, eq, like, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { VOLUME_SPACE, VOLUME_PREFIX, planVolume, seedVolume, VOLUME_TERMS, volumeDescription, type SeedVolumeResult } from './seed-volume.ts';
import { createTaskViaCore } from './task-factory.ts';
import { openTestDb, type TestDb } from './test-db.ts';

const SMALL = { tasks: 60, lists: 5, activities: 250, seed: 7 } as const;

let testDb: TestDb;
let target: string;
let other: string;

async function countsOf(workspaceId: string): Promise<{ items: number; tasks: number; lists: number; statuses: number; activity: number }> {
  const one = async (query: Promise<{ n: number }[]>): Promise<number> => (await query)[0]?.n ?? 0;
  const n = sql<number>`count(*)::int`;
  return {
    items: await one(testDb.db.select({ n }).from(items).where(eq(items.workspaceId, workspaceId))),
    tasks: await one(testDb.db.select({ n }).from(tasks).where(eq(tasks.workspaceId, workspaceId))),
    lists: await one(testDb.db.select({ n }).from(lists).where(eq(lists.workspaceId, workspaceId))),
    statuses: await one(testDb.db.select({ n }).from(statuses).where(eq(statuses.workspaceId, workspaceId))),
    activity: await one(testDb.db.select({ n }).from(activity).where(eq(activity.workspaceId, workspaceId))),
  };
}

beforeAll(async () => {
  testDb = await openTestDb();
  const rows = await testDb.db.select({ id: workspaces.id, name: workspaces.name }).from(workspaces).orderBy(workspaces.name);
  target = rows.find((row) => row.name === 'Aurora Studio')?.id ?? '';
  other = rows.find((row) => row.name === 'Breeze Cooperative')?.id ?? '';
});

afterAll(async () => {
  await testDb.dispose();
});

describe('[bench:volume-written] the volume database', () => {
  let before: Awaited<ReturnType<typeof countsOf>>;
  let otherBefore: Awaited<ReturnType<typeof countsOf>>;
  let result: SeedVolumeResult;

  beforeAll(async () => {
    before = await countsOf(target);
    otherBefore = await countsOf(other);
    result = await seedVolume(testDb, { workspaceId: target, ...SMALL, batchSize: 25 });
  });

  it('[bench:volume-written] writes the plan counts to the workspace: tasks, lists with the three statuses and activity', async () => {
    const plan = planVolume(SMALL);
    expect(result).toMatchObject({ workspaceId: target, tasksCreated: 60, tasksExisting: 0, activityCreated: 250 });
    expect(result.listIds).toHaveLength(5);
    const after = await countsOf(target);
    expect(after.items - before.items).toBe(60);
    expect(after.tasks - before.tasks).toBe(60);
    expect(after.lists - before.lists).toBe(5);
    expect(after.statuses - before.statuses).toBe(15);
    expect(after.activity - before.activity).toBe(250);
    const rows = await testDb.db
      .select({ title: items.title, revision: items.revision, ref: items.ref, length: sql<number>`char_length(${tasks.descriptionMd})::int`, listId: tasks.listId })
      .from(items)
      .innerJoin(tasks, and(eq(tasks.workspaceId, items.workspaceId), eq(tasks.itemId, items.id)))
      .where(and(eq(items.workspaceId, target), like(items.title, `${VOLUME_PREFIX} %`)));
    const byTitle = new Map(rows.map((row) => [row.title, row]));
    for (const task of plan.tasks) {
      expect(byTitle.get(task.title)).toMatchObject({ revision: task.activities, length: task.descriptionLength, listId: result.listIds[task.listIndex] });
    }
    expect(new Set(rows.map((row) => row.ref)).size).toBe(60);
  });

  it('[bench:volume-written] the activity rows belong to the workspace person actor, on the same count, with the creation and the changes', async () => {
    const [person] = await testDb.db.select({ id: actors.id }).from(actors).where(and(eq(actors.workspaceId, target), eq(actors.kind, 'user')));
    const rows = await testDb.db
      .select({ actorId: activity.actorId, operation: activity.operation, n: sql<number>`count(*)::int` })
      .from(activity)
      .innerJoin(items, and(eq(items.workspaceId, activity.workspaceId), eq(items.id, activity.itemId)))
      .where(and(eq(activity.workspaceId, target), like(items.title, `${VOLUME_PREFIX} %`)))
      .groupBy(activity.actorId, activity.operation);
    expect(rows.every((row) => row.actorId === person?.id)).toBe(true);
    expect(Object.fromEntries(rows.map((row) => [row.operation, row.n]))).toEqual({ create_task: 60, update_task: 190 });
  });

  it('[bench:volume-written] the composite keys are accepted by the database: list, status and item in the same workspace and in the volume space', async () => {
    const crossing = await testDb.db
      .select({ n: sql<number>`count(*)::int` })
      .from(tasks)
      .innerJoin(statuses, eq(statuses.id, tasks.statusId))
      .innerJoin(lists, eq(lists.id, tasks.listId))
      .where(and(eq(tasks.workspaceId, target), sql`(${statuses.listId} <> ${tasks.listId} or ${lists.workspaceId} <> ${tasks.workspaceId})`));
    expect(crossing[0]?.n).toBe(0);
    const spaceNames = await testDb.db.execute<{ name: string }>(sql`select distinct s.name from lists l join spaces s on s.workspace_id = l.workspace_id and s.id = l.space_id where l.id in ${result.listIds}`);
    expect(spaceNames.rows.map((row) => row.name)).toEqual([VOLUME_SPACE]);
  });

  it('[bench:volume-written] the search finds the tasks by the description text (the term at the end of the long descriptions) and by the rare title term', async () => {
    const plan = planVolume(SMALL);
    const search = (term: string) =>
      testDb.db
        .select({ title: items.title })
        .from(tasks)
        .innerJoin(items, and(eq(items.workspaceId, tasks.workspaceId), eq(items.id, tasks.itemId)))
        .where(and(eq(tasks.workspaceId, target), sql`${tasks.tsv} @@ plainto_tsquery('physalis_pt'::regconfig, ${term})`));
    const long = plan.tasks.filter((task) => task.descriptionLength > 500).map((task) => task.title).sort();
    expect(long.length).toBeGreaterThan(0);
    expect((await search(VOLUME_TERMS.long)).map((row) => row.title).sort()).toEqual(long);
    expect((await search(VOLUME_TERMS.rare)).map((row) => row.title)).toEqual(plan.tasks.filter((task) => task.title.includes(VOLUME_TERMS.rare)).map((task) => task.title));
  });

  it('[bench:volume-written] the other seed workspace does not change', async () => {
    expect(await countsOf(other)).toEqual(otherBefore);
  });
});

describe('[bench:repeated-volume-no-duplicates] repeating the volume', () => {
  it('[bench:repeated-volume-no-duplicates] running again with the same seed and the same workspace leaves the counts equal', async () => {
    await seedVolume(testDb, { workspaceId: target, ...SMALL, batchSize: 25 });
    const first = await countsOf(target);
    const again = await seedVolume(testDb, { workspaceId: target, ...SMALL, batchSize: 25 });
    expect(again).toMatchObject({ tasksCreated: 0, tasksExisting: 60, activityCreated: 0 });
    expect(await countsOf(target)).toEqual(first);
  });
});

describe('[testing:seed-tsv-same-as-core] the seed tsv is the core one', () => {
  it('[testing:seed-tsv-same-as-core] the tsv written by the seed is identical to that of the same task created by the core, with a description above 10,000 characters', async () => {
    const plan = planVolume(SMALL);
    const long = plan.tasks.find((task) => task.descriptionLength > 10_000);
    if (long === undefined) throw new Error('the small volume has no task with a description above 10,000 characters');
    const description = volumeDescription(plan, long);
    const [person] = await testDb.db.select({ id: actors.id }).from(actors).where(and(eq(actors.workspaceId, target), eq(actors.kind, 'user')));
    const [list] = await testDb.db.select({ id: lists.id }).from(lists).where(eq(lists.workspaceId, target)).limit(1);
    const tsvOf = async (itemId: string): Promise<string> => {
      const rows = await testDb.db.select({ tsv: sql<string>`${tasks.tsv}::text` }).from(tasks).where(and(eq(tasks.workspaceId, target), eq(tasks.itemId, itemId)));
      return rows[0]?.tsv ?? '';
    };
    const [seeded] = await testDb.db.select({ id: items.id }).from(items).where(and(eq(items.workspaceId, target), eq(items.title, long.title)));
    const created = await createTaskViaCore(testDb.db, { workspaceId: target, actorId: person?.id ?? '', listId: list?.id ?? '', title: long.title, descriptionMd: description });

    const seededTsv = await tsvOf(seeded?.id ?? '');
    expect(seededTsv.length).toBeGreaterThan(0);
    expect(await tsvOf(created.id)).toBe(seededTsv);
    const found = await testDb.db
      .select({ n: sql<number>`count(*)::int` })
      .from(tasks)
      .where(and(eq(tasks.workspaceId, target), eq(tasks.itemId, seeded?.id ?? ''), sql`${tasks.tsv} @@ plainto_tsquery('physalis_pt'::regconfig, ${VOLUME_TERMS.long})`));
    expect(found[0]?.n).toBe(1);
  });
});
