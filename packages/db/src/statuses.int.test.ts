import { CATEGORY_COLORS } from '@physalis/contracts';
import { createList, createSpace, createWorkspace, expectPostgresRefusal, openTestDb, PG_ERROR, type TestDb } from '@physalis/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { statuses } from './schema/index.ts';

let testDb: TestDb;

beforeAll(async () => {
  testDb = await openTestDb();
});

afterAll(async () => {
  await testDb.dispose();
});

async function freshList() {
  const workspace = await createWorkspace(testDb.db);
  const space = await createSpace(testDb.db, { workspaceId: workspace.id });
  const { list } = await createList(testDb.db, { workspaceId: workspace.id, spaceId: space.id });
  return { workspaceId: workspace.id, listId: list.id };
}

describe('[db:status-categorical-color] the status color is a palette key', () => {
  it('[db:status-categorical-color] the check accepts the ten keys and refuses hex and any free text', async () => {
    const { workspaceId, listId } = await freshList();
    const base = { workspaceId, listId, group: 'active', position: 'b0' } as const;

    for (const color of ['#abcdef', '#94a3b8', 'reddish', 'GRAY', '']) {
      await expectPostgresRefusal(testDb.db.insert(statuses).values({ ...base, name: `Color ${color}`, color }), {
        code: PG_ERROR.checkViolation,
        constraint: 'statuses_color_check',
      });
    }
    for (const [index, color] of CATEGORY_COLORS.entries()) {
      await testDb.db.insert(statuses).values({ ...base, name: `Color ${color}`, color, position: `c${String(index)}` });
    }
    const colors = await testDb.db.select({ color: statuses.color }).from(statuses).where(eq(statuses.listId, listId));
    expect(colors.map((row) => row.color).sort()).toEqual([...CATEGORY_COLORS, 'blue', 'gray', 'green'].sort());
  });
});

describe('[db:unique-status-name] the status name is unique within the list, regardless of case', () => {
  it('[db:unique-status-name] refuses the same name in a different case in the same list, even in another group, and accepts it in another list', async () => {
    const first = await freshList();
    const second = await freshList();
    const base = { color: 'purple', position: 'b0' } as const;

    await expectPostgresRefusal(testDb.db.insert(statuses).values({ ...base, ...first, name: 'TO DO', group: 'closed' }), {
      code: PG_ERROR.uniqueViolation,
      constraint: 'statuses_name_unique_idx',
    });
    await testDb.db.insert(statuses).values({ ...base, ...first, name: 'Script', group: 'active' });
    await expectPostgresRefusal(testDb.db.insert(statuses).values({ ...base, ...first, name: 'script', group: 'active' }), {
      code: PG_ERROR.uniqueViolation,
      constraint: 'statuses_name_unique_idx',
    });
    await testDb.db.insert(statuses).values({ ...base, ...second, name: 'script', group: 'active' });
    await testDb.db.insert(statuses).values({ ...base, ...first, name: 'Finished', group: 'closed' });

    const names = await testDb.db.select({ name: statuses.name }).from(statuses).where(eq(statuses.listId, first.listId));
    expect(names.map((row) => row.name).sort()).toEqual(['Done', 'Finished', 'In progress', 'Script', 'To do']);
  });
});
