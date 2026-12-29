import type { FindTasksInput, FindTasksOutput } from '@physalis/contracts';
import { actors, items, lists, spaces, statuses } from '@physalis/db';
import { createCoreFixture, createTag, createTaskViaCore, openTestDb, tagItem, type CoreFixture, type TestDb } from '@physalis/testing';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findTasks } from './find-tasks.ts';
import type { ReadScope } from '../../../shared/domain/index.ts';

const TODAY = '2026-11-23';
const EVERYTHING: ReadScope = { roots: [{ kind: 'workspace' }], hideLocalOnly: true };

let testDb: TestDb;
let fx: CoreFixture;
const task: Record<string, { id: string; ref: string }> = {};
let tag1 = '';
let tag2 = '';
let names = { space: '', list: '', statusOf: new Map<string, string>(), actorOf: new Map<string, string>() };

const at = (day: string) => sql`${`2026-${day}T10:00:00.000Z`}::timestamptz`;

beforeAll(async () => {
  testDb = await openTestDb();
  const { db } = testDb;
  fx = await createCoreFixture(db, 'Workspace of the find_tasks');
  tag1 = (await createTag(db, { workspaceId: fx.workspaceId, name: 'T1' })).id;
  tag2 = (await createTag(db, { workspaceId: fx.workspaceId, name: 'T2' })).id;
  const make = async (letter: string, extra: Partial<Parameters<typeof createTaskViaCore>[1]>) => {
    const created = await createTaskViaCore(db, { ...fx.ctx, listId: fx.listId, title: `Task ${letter}`, ...extra });
    task[letter] = { id: created.id, ref: created.ref };
    return created;
  };
  const { notStarted, active, closed } = fx.statusIds;
  await make('A', { statusId: notStarted, dueDate: '2026-11-20', priority: 'normal', assigneeActorId: fx.actorId, taskType: 'task' });
  await make('B', { statusId: active, dueDate: '2026-11-23', priority: 'high', assigneeActorId: fx.agentActorId, taskType: 'bug' });
  const c = await make('C', { statusId: active, dueDate: '2026-11-25', priority: 'urgent', taskType: 'task' });
  await make('D', { statusId: notStarted, taskType: 'research' });
  await make('E', { statusId: closed, dueDate: '2026-11-10', priority: 'urgent', assigneeActorId: fx.actorId, taskType: 'task' });
  await make('F', { statusId: active, dueDate: '2026-11-21', priority: 'high', assigneeActorId: fx.actorId, taskType: 'task', parentTaskId: c.id });
  await make('G', { statusId: active, dueDate: '2026-11-30', assigneeActorId: fx.agentActorId, taskType: 'improvement' });
  await tagItem(db, { workspaceId: fx.workspaceId, itemId: task['A']?.id ?? '', tagId: tag1 });
  await tagItem(db, { workspaceId: fx.workspaceId, itemId: task['G']?.id ?? '', tagId: tag1 });
  await tagItem(db, { workspaceId: fx.workspaceId, itemId: task['B']?.id ?? '', tagId: tag2 });
  const when: Record<string, [string, string]> = { A: ['11-01', '10-05'], B: ['11-05', '10-04'], C: ['11-10', '10-03'], D: ['11-15', '10-02'], E: ['11-18', '10-01'], F: ['11-20', '10-06'], G: ['11-22', '10-07'] };
  for (const [letter, [updated, created]] of Object.entries(when)) {
    await db.update(items).set({ updatedAt: at(updated), createdAt: at(created) }).where(eq(items.id, task[letter]?.id ?? ''));
  }
  const [space] = await db.select({ name: spaces.name }).from(spaces).where(eq(spaces.id, fx.spaceId));
  const [list] = await db.select({ name: lists.name }).from(lists).where(eq(lists.id, fx.listId));
  const statusRows = await db.select({ id: statuses.id, name: statuses.name }).from(statuses).where(eq(statuses.listId, fx.listId));
  const actorRows = await db.select({ id: actors.id, name: actors.name }).from(actors).where(eq(actors.workspaceId, fx.workspaceId));
  names = {
    space: space?.name ?? '',
    list: list?.name ?? '',
    statusOf: new Map(statusRows.map((row) => [row.id, row.name])),
    actorOf: new Map(actorRows.map((row) => [row.id, row.name])),
  };
});

afterAll(async () => {
  await testDb.dispose();
});

const find = (input: Omit<FindTasksInput, 'today'> & { today?: string } = {}): Promise<FindTasksOutput> =>
  findTasks(testDb.db, fx.ctx, { today: TODAY, ...input }, EVERYTHING);

const lettersOf = (page: FindTasksOutput): string[] =>
  page.items.map((item) => Object.entries(task).find(([, found]) => found.id === item.id)?.[0] ?? '?');

async function lettersFor(input: Omit<FindTasksInput, 'today'> & { today?: string } = {}): Promise<string[]> {
  const page = await find({ limit: 100, ...input });
  expect(page.total).toBe(page.items.length);
  expect(page.nextCursor).toBeNull();
  return lettersOf(page);
}

describe('[core:find-tasks-filters] with no filter', () => {
  it('[core:find-tasks-filters] the open tasks of the reach, subtasks included, by due date with no date last', async () => {
    expect(await lettersFor()).toEqual(['A', 'F', 'B', 'C', 'G', 'D']);
  });

  it('[core:find-tasks-filters] each task carries the summary of the list (tags, subtasks), where it lives, the status name and the assignee name', async () => {
    const page = await find({ limit: 100 });
    const byLetter = new Map(lettersOf(page).map((letter, index) => [letter, page.items[index]] as const));

    expect(byLetter.get('A')).toMatchObject({
      id: task['A']?.id,
      ref: task['A']?.ref,
      listId: fx.listId,
      listPath: `${names.space} › ${names.list}`,
      statusGroup: 'not_started',
      statusName: names.statusOf.get(fx.statusIds.notStarted),
      assigneeActorId: fx.actorId,
      assigneeName: names.actorOf.get(fx.actorId),
      tags: [{ id: tag1, name: 'T1' }],
      subtasks: { total: 0, closed: 0 },
    });
    expect(byLetter.get('C')).toMatchObject({ subtasks: { total: 1, closed: 0 }, assigneeActorId: null, assigneeName: null });
    expect(byLetter.get('F')).toMatchObject({ parentTaskId: task['C']?.id });
  });
});

describe('[core:find-tasks-filters] each filter alone', () => {
  it('[core:find-tasks-filters] statusGroups: the groups named decide alone, closed included when named', async () => {
    expect(await lettersFor({ statusGroups: ['not_started'] })).toEqual(['A', 'D']);
    expect(await lettersFor({ statusGroups: ['closed'] })).toEqual(['E']);
    expect(await lettersFor({ statusGroups: ['active', 'closed'] })).toEqual(['E', 'F', 'B', 'C', 'G']);
    expect(await lettersFor({ statusGroups: ['active'], includeClosed: true })).toEqual(['F', 'B', 'C', 'G']);
  });

  it('[core:find-tasks-filters] includeClosed brings the closed group back; without it, and without groups, it stays out', async () => {
    expect(await lettersFor({ includeClosed: true })).toEqual(['E', 'A', 'F', 'B', 'C', 'G', 'D']);
    expect(await lettersFor({ includeClosed: false })).toEqual(['A', 'F', 'B', 'C', 'G', 'D']);
  });

  it('[core:find-tasks-filters] assigneeActorIds: one actor, another, "no assignee" with null, and the actor with null together', async () => {
    expect(await lettersFor({ assigneeActorIds: [fx.actorId] })).toEqual(['A', 'F']);
    expect(await lettersFor({ assigneeActorIds: [fx.agentActorId] })).toEqual(['B', 'G']);
    expect(await lettersFor({ assigneeActorIds: [null] })).toEqual(['C', 'D']);
    expect(await lettersFor({ assigneeActorIds: [fx.actorId, null] })).toEqual(['A', 'F', 'C', 'D']);
    expect(await lettersFor({ assigneeActorIds: [fx.actorId, fx.agentActorId] })).toEqual(['A', 'F', 'B', 'G']);
  });

  it('[core:find-tasks-filters] priorities: named ones, "none" for no priority, and both', async () => {
    expect(await lettersFor({ priorities: ['urgent'] })).toEqual(['C']);
    expect(await lettersFor({ priorities: ['high'] })).toEqual(['F', 'B']);
    expect(await lettersFor({ priorities: ['none'] })).toEqual(['G', 'D']);
    expect(await lettersFor({ priorities: ['urgent', 'none'] })).toEqual(['C', 'G', 'D']);
  });

  it('[core:find-tasks-filters] tagIds: any of the tags', async () => {
    expect(await lettersFor({ tagIds: [tag1] })).toEqual(['A', 'G']);
    expect(await lettersFor({ tagIds: [tag2] })).toEqual(['B']);
    expect(await lettersFor({ tagIds: [tag1, tag2] })).toEqual(['A', 'B', 'G']);
  });

  it('[core:find-tasks-filters] taskTypes: one type and two types', async () => {
    expect(await lettersFor({ taskTypes: ['bug'] })).toEqual(['B']);
    expect(await lettersFor({ taskTypes: ['task'] })).toEqual(['A', 'F', 'C']);
    expect(await lettersFor({ taskTypes: ['research', 'improvement'] })).toEqual(['G', 'D']);
  });

  it('[core:find-tasks-filters] topLevelOnly leaves the subtasks out; by default they come in', async () => {
    expect(await lettersFor({ topLevelOnly: true })).toEqual(['A', 'B', 'C', 'G', 'D']);
    expect(await lettersFor({ topLevelOnly: false })).toEqual(['A', 'F', 'B', 'C', 'G', 'D']);
  });

  it('[core:find-tasks-filters] due: an inclusive range, a start alone, an end alone, and a range over the closed group', async () => {
    expect(await lettersFor({ due: { from: '2026-11-21', to: '2026-11-25' } })).toEqual(['F', 'B', 'C']);
    expect(await lettersFor({ due: { from: '2026-11-25' } })).toEqual(['C', 'G']);
    expect(await lettersFor({ due: { to: '2026-11-20' } })).toEqual(['A']);
    expect(await lettersFor({ due: { to: '2026-11-20' }, includeClosed: true })).toEqual(['E', 'A']);
  });

  it('[core:find-tasks-filters] due.overdue: before today and outside the closed group, whatever the group filter says', async () => {
    expect(await lettersFor({ due: { overdue: true } })).toEqual(['A', 'F']);
    expect(await lettersFor({ due: { overdue: true }, includeClosed: true })).toEqual(['A', 'F']);
    expect(await lettersFor({ due: { overdue: true }, statusGroups: ['closed'] })).toEqual([]);
    expect(await lettersFor({ due: { overdue: false } })).toEqual(['A', 'F', 'B', 'C', 'G', 'D']);
  });

  it('[core:find-tasks-filters] due.none: only the tasks with no due date', async () => {
    expect(await lettersFor({ due: { none: true } })).toEqual(['D']);
    expect(await lettersFor({ due: { none: true }, includeClosed: true })).toEqual(['D']);
  });

  it('[core:find-tasks-filters] updatedFrom and updatedTo: inclusive at both ends, alone and together', async () => {
    expect(await lettersFor({ updatedFrom: '2026-11-15T10:00:00.000Z' })).toEqual(['F', 'G', 'D']);
    expect(await lettersFor({ updatedTo: '2026-11-05T10:00:00.000Z' })).toEqual(['A', 'B']);
    expect(await lettersFor({ updatedFrom: '2026-11-05T10:00:00.000Z', updatedTo: '2026-11-15T10:00:00.000Z' })).toEqual(['B', 'C', 'D']);
    expect(await lettersFor({ updatedFrom: '2026-11-05T10:00:00.001Z', updatedTo: '2026-11-15T09:59:59.999Z' })).toEqual(['C']);
  });
});

describe('[core:find-tasks-filters] filters combined', () => {
  it('[core:find-tasks-filters] AND across the filters and OR inside each one', async () => {
    expect(await lettersFor({ assigneeActorIds: [fx.actorId], priorities: ['high'], due: { overdue: true } })).toEqual(['F']);
    expect(await lettersFor({ statusGroups: ['active'], tagIds: [tag1], taskTypes: ['improvement'] })).toEqual(['G']);
    expect(await lettersFor({ assigneeActorIds: [fx.actorId], includeClosed: true, priorities: ['urgent'] })).toEqual(['E']);
    expect(await lettersFor({ due: { from: '2026-11-21', to: '2026-11-23', overdue: true } })).toEqual(['F']);
    expect(await lettersFor({ topLevelOnly: true, assigneeActorIds: [null, fx.agentActorId], updatedFrom: '2026-11-05T10:00:00.000Z' })).toEqual(['B', 'C', 'G', 'D']);
    expect(await lettersFor({ listIds: [fx.listId], taskTypes: ['task'], priorities: ['normal', 'high'] })).toEqual(['A', 'F']);
    expect(await lettersFor({ tagIds: [tag1], priorities: ['urgent'] })).toEqual([]);
  });
});

describe('[core:find-tasks-filters] the four orders', () => {
  it('[core:find-tasks-filters] due: due date ascending, no due date last', async () => {
    expect(await lettersFor({ sort: 'due', includeClosed: true })).toEqual(['E', 'A', 'F', 'B', 'C', 'G', 'D']);
  });

  it('[core:find-tasks-filters] priority: urgent first, then high, normal and none, each by due date with no date last', async () => {
    expect(await lettersFor({ sort: 'priority' })).toEqual(['C', 'F', 'B', 'A', 'G', 'D']);
  });

  it('[core:find-tasks-filters] updated: the last change first', async () => {
    expect(await lettersFor({ sort: 'updated' })).toEqual(['G', 'F', 'D', 'C', 'B', 'A']);
    expect(await lettersFor({ sort: 'updated', includeClosed: true })).toEqual(['G', 'F', 'E', 'D', 'C', 'B', 'A']);
  });

  it('[core:find-tasks-filters] created: the newest first', async () => {
    expect(await lettersFor({ sort: 'created' })).toEqual(['G', 'F', 'A', 'B', 'C', 'D']);
    expect(await lettersFor({ sort: 'created', includeClosed: true })).toEqual(['G', 'F', 'A', 'B', 'C', 'D', 'E']);
  });
});
