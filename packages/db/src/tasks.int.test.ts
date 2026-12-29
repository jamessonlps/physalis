import {
  catchPostgresError,
  createAgentActor,
  createList,
  createSpace,
  createUserActor,
  createWorkspace,
  expectPostgresRefusal,
  insertItemRow,
  insertTaskRow,
  openTestDb,
  PG_ERROR,
  type TestDb,
} from '@physalis/testing';
import { TASK_TYPES } from '@physalis/contracts';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DESCRIPTION_MAX_LENGTH } from './schema/columns.ts';
import { items, tasks } from './schema/index.ts';

let testDb: TestDb;

interface Scope {
  workspaceId: string;
  authorId: string;
  agentId: string;
  listId: string;
  statusId: string;
  otherListId: string;
  otherListStatusId: string;
}

let a: Scope;
let b: Scope;

async function createScope(name: string): Promise<Scope> {
  const { db } = testDb;
  const workspace = await createWorkspace(db, { name });
  const { actor } = await createUserActor(db, { workspaceId: workspace.id });
  const agent = await createAgentActor(db, { workspaceId: workspace.id });
  const space = await createSpace(db, { workspaceId: workspace.id });
  const first = await createList(db, { workspaceId: workspace.id, spaceId: space.id, name: 'List 1' });
  const second = await createList(db, { workspaceId: workspace.id, spaceId: space.id, name: 'List 2', position: 'a1' });
  return {
    workspaceId: workspace.id,
    authorId: actor.id,
    agentId: agent.id,
    listId: first.list.id,
    statusId: first.notStarted.id,
    otherListId: second.list.id,
    otherListStatusId: second.notStarted.id,
  };
}

beforeAll(async () => {
  testDb = await openTestDb();
  a = await createScope('Workspace A');
  b = await createScope('Workspace B');
});

afterAll(async () => {
  await testDb.dispose();
});

function taskIn(scope: Scope, overrides: Partial<Parameters<typeof insertTaskRow>[1]> = {}) {
  return insertTaskRow(testDb.db, {
    workspaceId: scope.workspaceId,
    authorActorId: scope.authorId,
    listId: scope.listId,
    statusId: scope.statusId,
    ...overrides,
  });
}

describe('valid task', () => {
  it('stores all the task\'s fields and returns the values, with the schema defaults', async () => {
    const { item, task } = await taskIn(a, {
      title: 'Prepare the launch action',
      descriptionMd: 'Draft **in Markdown**',
      taskType: 'milestone',
      priority: 'urgent',
      startDate: '2026-11-09',
      dueDate: '2026-11-27',
      dueAt: new Date('2026-11-27T20:30:00.000Z'),
      assigneeActorId: a.agentId,
      estimateMinutes: 90,
      recurrence: { rule: 'FREQ=WEEKLY', from: 'due', anchorDay: 27 },
      position: 'a5',
    });

    expect(item).toMatchObject({ type: 'task', revision: 1, archivedAt: null, deletedAt: null, source: null });
    expect(task).toMatchObject({
      itemId: item.id,
      itemType: 'task',
      taskType: 'milestone',
      priority: 'urgent',
      startDate: '2026-11-09',
      dueDate: '2026-11-27',
      assigneeActorId: a.agentId,
      estimateMinutes: 90,
      recurrence: { rule: 'FREQ=WEEKLY', from: 'due', anchorDay: 27 },
      recurrenceSpawnedTaskId: null,
      position: 'a5',
      parentTaskId: null,
      tsv: '',
    });
    expect(task.dueAt?.toISOString()).toBe('2026-11-27T20:30:00.000Z');
  });

  it('the priority can be null and the description starts empty', async () => {
    const { task } = await taskIn(a);
    expect(task.priority).toBeNull();
    expect(task.descriptionMd).toBe('');
  });
});

describe('[db:cross-workspace] no relation crosses workspaces', () => {
  it('[db:cross-workspace] refuses a task in a list from another workspace', async () => {
    await expectPostgresRefusal(taskIn(a, { listId: b.listId }), {
      code: PG_ERROR.foreignKeyViolation,
      constraint: 'tasks_list_fk',
    });
  });

  it('[db:cross-workspace] refuses a task with a status from another workspace', async () => {
    await expectPostgresRefusal(taskIn(a, { statusId: b.statusId }), {
      code: PG_ERROR.foreignKeyViolation,
      constraint: 'tasks_status_fk',
    });
  });

  it('[db:cross-workspace] refuses an assignee from another workspace', async () => {
    await expectPostgresRefusal(taskIn(a, { assigneeActorId: b.agentId }), {
      code: PG_ERROR.foreignKeyViolation,
      constraint: 'tasks_assignee_fk',
    });
  });

  it('[db:cross-workspace] refuses a parent task from another workspace', async () => {
    const { task: foreignParent } = await taskIn(b);
    await expectPostgresRefusal(taskIn(a, { parentTaskId: foreignParent.itemId }), {
      code: PG_ERROR.foreignKeyViolation,
      constraint: 'tasks_parent_fk',
    });
  });

  it('[db:cross-workspace] refuses an author from another workspace on the item', async () => {
    await expectPostgresRefusal(taskIn(a, { authorActorId: b.authorId }), {
      code: PG_ERROR.foreignKeyViolation,
      constraint: 'items_author_fk',
    });
  });

  it('[db:cross-workspace] refuses linking a task of one workspace to an item of another', async () => {
    const foreignItem = await insertItemRow(testDb.db, { workspaceId: b.workspaceId, authorActorId: b.authorId });
    await expectPostgresRefusal(
      testDb.db.insert(tasks).values({
        itemId: foreignItem.id,
        workspaceId: a.workspaceId,
        listId: a.listId,
        statusId: a.statusId,
        position: 'a0',
      }),
      { code: PG_ERROR.foreignKeyViolation, constraint: 'tasks_item_fk' },
    );
  });

  it('a refused task leaves no orphan item: the item and the task go in together or neither does', async () => {
    const title = 'Item that must not be orphaned';
    await catchPostgresError(taskIn(a, { title, listId: b.listId }));
    const orphans = await testDb.db.select({ id: items.id }).from(items).where(eq(items.title, title));
    expect(orphans).toEqual([]);
  });
});

describe('[db:item-type] a task only references an item of type task', () => {
  it.each(['doc', 'meeting', 'file', 'chat'] as const)(
    '[db:item-type] refuses a task linked to an item of type %s',
    async (type) => {
      const other = await insertItemRow(testDb.db, { workspaceId: a.workspaceId, authorActorId: a.authorId, type });
      await expectPostgresRefusal(
        testDb.db.insert(tasks).values({
          itemId: other.id,
          workspaceId: a.workspaceId,
          listId: a.listId,
          statusId: a.statusId,
          position: 'a0',
        }),
        { code: PG_ERROR.foreignKeyViolation, constraint: 'tasks_item_fk' },
      );
    },
  );

  it('[db:item-type] refuses writing the task with an item_type other than task, even when linked to a doc', async () => {
    const doc = await insertItemRow(testDb.db, { workspaceId: a.workspaceId, authorActorId: a.authorId, type: 'doc' });
    await expectPostgresRefusal(
      testDb.db.insert(tasks).values({
        itemId: doc.id,
        workspaceId: a.workspaceId,
        itemType: 'doc',
        listId: a.listId,
        statusId: a.statusId,
        position: 'a0',
      }),
      { code: PG_ERROR.checkViolation, constraint: 'tasks_item_type_check' },
    );
  });

  it('[db:item-type] refuses changing the type of an item that already has a task', async () => {
    const { item } = await taskIn(a);
    await expectPostgresRefusal(testDb.db.update(items).set({ type: 'doc' }).where(eq(items.id, item.id)), {
      code: PG_ERROR.foreignKeyViolation,
      constraint: 'tasks_item_fk',
    });
  });
});

describe('[db:subtask-same-list] the subtask stays in the parent\'s list', () => {
  it('[db:subtask-same-list] accepts a subtask in the parent\'s list, including with another status from that list', async () => {
    const { task: parent } = await taskIn(a);
    const { task: child } = await taskIn(a, { parentTaskId: parent.itemId });
    expect(child.parentTaskId).toBe(parent.itemId);
    expect(child.listId).toBe(parent.listId);
  });

  it('[db:subtask-same-list] refuses a subtask in a list different from the parent\'s, even in the same workspace', async () => {
    const { task: parent } = await taskIn(a);
    await expectPostgresRefusal(
      taskIn(a, { parentTaskId: parent.itemId, listId: a.otherListId, statusId: a.otherListStatusId }),
      { code: PG_ERROR.foreignKeyViolation, constraint: 'tasks_parent_fk' },
    );
  });

  it('[db:subtask-same-list] refuses moving the subtask to another list without its parent', async () => {
    const { task: parent } = await taskIn(a);
    const { task: child } = await taskIn(a, { parentTaskId: parent.itemId });
    await expectPostgresRefusal(
      testDb.db
        .update(tasks)
        .set({ listId: a.otherListId, statusId: a.otherListStatusId })
        .where(eq(tasks.itemId, child.itemId)),
      { code: PG_ERROR.foreignKeyViolation, constraint: 'tasks_parent_fk' },
    );
  });

  it('[db:subtask-same-list] refuses moving the parent to another list while it has subtasks', async () => {
    const { task: parent } = await taskIn(a);
    await taskIn(a, { parentTaskId: parent.itemId });
    await expectPostgresRefusal(
      testDb.db
        .update(tasks)
        .set({ listId: a.otherListId, statusId: a.otherListStatusId })
        .where(eq(tasks.itemId, parent.itemId)),
      { code: PG_ERROR.foreignKeyViolation, constraint: 'tasks_parent_fk' },
    );
  });

  it('[db:subtask-same-list] allows moving the whole tree in a single command', async () => {
    const { task: parent } = await taskIn(a);
    const { task: child } = await taskIn(a, { parentTaskId: parent.itemId });
    await testDb.db
      .update(tasks)
      .set({ listId: a.otherListId, statusId: a.otherListStatusId })
      .where(sql`${tasks.itemId} in (${parent.itemId}, ${child.itemId})`);
    const moved = await testDb.db.select({ listId: tasks.listId }).from(tasks).where(eq(tasks.itemId, child.itemId));
    expect(moved).toEqual([{ listId: a.otherListId }]);
  });

  it('[db:subtask-same-list] refuses a task that is its own parent', async () => {
    const item = await insertItemRow(testDb.db, { workspaceId: a.workspaceId, authorActorId: a.authorId });
    await expectPostgresRefusal(
      testDb.db.insert(tasks).values({
        itemId: item.id,
        workspaceId: a.workspaceId,
        listId: a.listId,
        statusId: a.statusId,
        parentTaskId: item.id,
        position: 'a0',
      }),
      { code: PG_ERROR.checkViolation, constraint: 'tasks_parent_not_self_check' },
    );
  });
});

describe('task status and fields', () => {
  it('the status must belong to the task\'s list, even within the same workspace', async () => {
    await expectPostgresRefusal(taskIn(a, { statusId: a.otherListStatusId }), {
      code: PG_ERROR.foreignKeyViolation,
      constraint: 'tasks_status_fk',
    });
  });

  it('accepts a description at the maximum size and refuses one character more', async () => {
    const { task } = await taskIn(a, { descriptionMd: 'x'.repeat(DESCRIPTION_MAX_LENGTH) });
    expect(task.descriptionMd).toHaveLength(DESCRIPTION_MAX_LENGTH);
    await expectPostgresRefusal(taskIn(a, { descriptionMd: 'x'.repeat(DESCRIPTION_MAX_LENGTH + 1) }), {
      code: PG_ERROR.checkViolation,
      constraint: 'tasks_description_check',
    });
  });

  it('refuses a negative estimate, but accepts zero', async () => {
    const { task } = await taskIn(a, { estimateMinutes: 0 });
    expect(task.estimateMinutes).toBe(0);
    await expectPostgresRefusal(taskIn(a, { estimateMinutes: -1 }), {
      code: PG_ERROR.checkViolation,
      constraint: 'tasks_estimate_check',
    });
  });

  it('refuses an empty position', async () => {
    await expectPostgresRefusal(taskIn(a, { position: '' }), {
      code: PG_ERROR.checkViolation,
      constraint: 'tasks_position_check',
    });
  });

  it('[db:priorities] refuses a priority outside urgent, high and normal, including the old low', async () => {
    const { task } = await taskIn(a);
    for (const value of ['critical', 'low']) {
      const error = await catchPostgresError(
        testDb.db.execute(sql`UPDATE tasks SET priority = ${value} WHERE item_id = ${task.itemId}`),
      );
      expect(error.code).toBe('22P02');
    }
    const [unchanged] = await testDb.db.select({ priority: tasks.priority }).from(tasks).where(eq(tasks.itemId, task.itemId));
    expect(unchanged?.priority).toBeNull();
  });

  it('[db:priorities] accepts urgent, high and normal, and also null ("No priority"), and goes back to null after having a value', async () => {
    for (const priority of ['urgent', 'high', 'normal'] as const) {
      const { task } = await taskIn(a, { priority });
      expect(task.priority).toBe(priority);
    }
    const { task } = await taskIn(a, { priority: 'high' });
    await testDb.db.update(tasks).set({ priority: null }).where(eq(tasks.itemId, task.itemId));
    const [cleared] = await testDb.db.select({ priority: tasks.priority }).from(tasks).where(eq(tasks.itemId, task.itemId));
    expect(cleared?.priority).toBeNull();
  });

  it('[db:priorities] the database\'s priority list has urgent, high and normal, in that order', async () => {
    const result = await testDb.pool.query<{ label: string }>(
      `SELECT enumlabel AS label FROM pg_enum WHERE enumtypid = 'task_priority'::regtype ORDER BY enumsortorder`,
    );
    expect(result.rows.map((row) => row.label)).toEqual(['urgent', 'high', 'normal']);
  });

  it('[db:task-type] with no type given, the task starts as task', async () => {
    const { task } = await taskIn(a);
    expect(task.taskType).toBe('task');
  });

  it('[db:task-type] stores each of the five types', async () => {
    for (const taskType of ['task', 'bug', 'improvement', 'research', 'milestone'] as const) {
      const { task } = await taskIn(a, { taskType });
      expect(task.taskType).toBe(taskType);
    }
  });

  it('[db:task-type] refuses a value outside the enum, and a null type', async () => {
    const { task } = await taskIn(a, { taskType: 'bug' });
    const unknown = await catchPostgresError(
      testDb.db.execute(sql`UPDATE tasks SET task_type = 'epico' WHERE item_id = ${task.itemId}`),
    );
    expect(unknown.code).toBe('22P02');
    await expectPostgresRefusal(
      testDb.db.execute(sql`UPDATE tasks SET task_type = NULL WHERE item_id = ${task.itemId}`),
      { code: PG_ERROR.notNullViolation },
    );
    const [unchanged] = await testDb.db.select({ taskType: tasks.taskType }).from(tasks).where(eq(tasks.itemId, task.itemId));
    expect(unchanged?.taskType).toBe('bug');
  });

  it('[db:task-type] the database\'s type list is the contracts\' one, in the same order', async () => {
    const result = await testDb.pool.query<{ label: string }>(
      `SELECT enumlabel AS label FROM pg_enum WHERE enumtypid = 'task_type'::regtype ORDER BY enumsortorder`,
    );
    expect(result.rows.map((row) => row.label)).toEqual([...TASK_TYPES]);
  });

  it('the position sorts by bytes, not by the cluster\'s collation', async () => {
    const list = await createList(testDb.db, {
      workspaceId: a.workspaceId,
      spaceId: (await createSpace(testDb.db, { workspaceId: a.workspaceId })).id,
    });
    for (const position of ['a', 'B', 'a1', 'Z']) {
      await taskIn(a, { listId: list.list.id, statusId: list.notStarted.id, position });
    }
    const ordered = await testDb.db
      .select({ position: tasks.position })
      .from(tasks)
      .where(eq(tasks.listId, list.list.id))
      .orderBy(tasks.position);
    expect(ordered.map((row) => row.position)).toEqual(['B', 'Z', 'a', 'a1']);
  });
});
