import {
  addStatus,
  createCoreFixture,
  createList,
  createTaskViaCore,
  insertTaskRow,
  openTestDb,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { getMyWork } from './my-work.ts';
import { updateTask } from './update-task.ts';

let testDb: TestDb;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb();
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'My work workspace');
});

async function domainErrorOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should have refused with a domain error');
}

type Extra = Parameters<typeof createTaskViaCore>[1];

function create(title: string, extra: Partial<Extra> = {}) {
  return createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title, ...extra });
}

const TODAY = '2026-11-10';
const WEEK_START = '2026-11-08';
const titlesOf = (group: { items: { title: string }[] }): string[] => group.items.map((item) => item.title);

describe('[core:my-work] "My work": overdue and due in the week', () => {
  it('[core:my-work] separates overdue (before the week), the week\'s tasks (the due-today one included) and leaves out those without a due date', async () => {
    await create('Last Saturday', { dueDate: '2026-11-07' });
    await create('Today', { dueDate: TODAY });
    await create('Tomorrow', { dueDate: '2026-11-11' });
    await create('No date');
    await create('Very old', { dueDate: '0001-01-01' });

    const work = await getMyWork(testDb.db, fx.ctx, TODAY, WEEK_START);

    expect(titlesOf(work.overdue)).toEqual(['Very old', 'Last Saturday']);
    expect(titlesOf(work.week)).toEqual(['Today', 'Tomorrow']);
    expect(work.done.items).toEqual([]);
    expect([work.overdue.total, work.week.total, work.done.total]).toEqual([2, 2, 0]);
  });

  it('[core:my-work] the overdue cut follows the "today" of the caller: before the week it ends today, inside it the week start', async () => {
    await create('Day 5', { dueDate: '2026-11-05' });
    await create('Day 8', { dueDate: '2026-11-08' });
    await create('Day 12', { dueDate: '2026-11-12' });

    const beforeTheFifth = await getMyWork(testDb.db, fx.ctx, '2026-11-04', WEEK_START);
    const onTheSixth = await getMyWork(testDb.db, fx.ctx, '2026-11-06', WEEK_START);
    const onTheTenth = await getMyWork(testDb.db, fx.ctx, TODAY, WEEK_START);

    expect([titlesOf(beforeTheFifth.overdue), titlesOf(beforeTheFifth.week)]).toEqual([[], ['Day 8', 'Day 12']]);
    expect([titlesOf(onTheSixth.overdue), titlesOf(onTheSixth.week)]).toEqual([['Day 5'], ['Day 8', 'Day 12']]);
    expect([titlesOf(onTheTenth.overdue), titlesOf(onTheTenth.week)]).toEqual([['Day 5'], ['Day 8', 'Day 12']]);
  });

  it('[core:my-work] the closed group stays out of overdue and of the open week, in any list; it is in the done group of the week', async () => {
    const extraClosed = await addStatus(testDb.db, { workspaceId: fx.workspaceId, listId: fx.listId, group: 'closed', position: 'a9', name: 'Canceled' });
    const other = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Another list' });
    await create('Open overdue', { dueDate: '2026-11-01' });
    await create('Active one due today', { dueDate: TODAY, statusId: fx.statusIds.active });
    await create('Closed one overdue', { dueDate: '2026-11-01', statusId: fx.statusIds.closed });
    await create('Canceled due today', { dueDate: TODAY, statusId: extraClosed.id });
    await createTaskViaCore(testDb.db, { ...fx.ctx, listId: other.list.id, title: 'Closed one in another', dueDate: TODAY, statusId: other.closed.id });
    await createTaskViaCore(testDb.db, { ...fx.ctx, listId: other.list.id, title: 'Open one in another', dueDate: TODAY });

    const work = await getMyWork(testDb.db, fx.ctx, TODAY, WEEK_START);

    expect(titlesOf(work.overdue)).toEqual(['Open overdue']);
    expect(titlesOf(work.week).sort()).toEqual(['Active one due today', 'Open one in another']);
    expect(titlesOf(work.done).sort()).toEqual(['Canceled due today', 'Closed one in another']);
    expect([work.overdue.total, work.week.total, work.done.total]).toEqual([1, 2, 2]);
  });

  it('[core:my-work] the subtask comes in, from any assignee, with the parent and the count of its own subtasks', async () => {
    const parent = await create('Parent due today', { dueDate: TODAY });
    const child = await create('Overdue subtask', { parentTaskId: parent.id, dueDate: '2026-11-07', assigneeActorId: fx.agentActorId });
    await create('Sibling due today', { parentTaskId: parent.id, dueDate: TODAY });

    const work = await getMyWork(testDb.db, fx.ctx, TODAY, WEEK_START);

    expect(work.overdue.items).toHaveLength(1);
    expect(work.overdue.items[0]).toMatchObject({
      id: child.id,
      parentTaskId: parent.id,
      assigneeActorId: fx.agentActorId,
      subtasks: { total: 0, closed: 0 },
    });
    expect(titlesOf(work.week)).toEqual(['Parent due today', 'Sibling due today']);
    expect(work.week.items[0]).toMatchObject({ id: parent.id, subtasks: { total: 2, closed: 0 } });
  });

  it('[core:my-work] by due date, priority and id, in the overdue and in the week', async () => {
    await create('A-week', { dueDate: '2026-11-05' });
    await create('B-normal', { dueDate: '2026-11-05', priority: 'normal' });
    await create('C-urgent', { dueDate: '2026-11-05', priority: 'urgent' });
    await create('D-high', { dueDate: '2026-11-05', priority: 'high' });
    await create('E-urgent-after', { dueDate: '2026-11-05', priority: 'urgent' });
    await create('F-more-old', { dueDate: '2026-11-01' });
    await create('G-recent', { dueDate: '2026-11-07', priority: 'urgent' });
    await create('H-week', { dueDate: TODAY });
    await create('I-normal', { dueDate: TODAY, priority: 'normal' });
    await create('J-urgent', { dueDate: TODAY, priority: 'urgent' });
    await create('K-urgent-after', { dueDate: TODAY, priority: 'urgent' });
    await create('L-high', { dueDate: TODAY, priority: 'high' });
    await create('M-Sunday', { dueDate: WEEK_START });
    await create('N-saturday', { dueDate: '2026-11-14', priority: 'urgent' });

    const work = await getMyWork(testDb.db, fx.ctx, TODAY, WEEK_START);

    expect(titlesOf(work.overdue)).toEqual([
      'F-more-old',
      'C-urgent',
      'E-urgent-after',
      'D-high',
      'B-normal',
      'A-week',
      'G-recent',
    ]);
    expect(titlesOf(work.week)).toEqual(['M-Sunday', 'J-urgent', 'K-urgent-after', 'L-high', 'I-normal', 'H-week', 'N-saturday']);
  });

  it('[core:my-work] returns up to 200 tasks in each group, the first ones in the order, and the total is that of the whole group', async () => {
    const base = { workspaceId: fx.workspaceId, listId: fx.listId, statusId: fx.statusIds.notStarted, authorActorId: fx.actorId };
    const overdue: { title: string; dueDate: string }[] = [];
    for (let index = 0; index < 205; index += 1) {
      const title = `Late ${String(index).padStart(3, '0')}`;
      const dueDate = `2026-10-${String(1 + (index % 28)).padStart(2, '0')}`;
      overdue.push({ title, dueDate });
      await insertTaskRow(testDb.db, {
        ...base,
        title,
        dueDate,
        ref: `TASK-${String(1_000 + index)}`,
        position: `a${String(index).padStart(3, '0')}`,
      });
    }
    await create('Today only', { dueDate: TODAY });

    const work = await getMyWork(testDb.db, fx.ctx, TODAY, WEEK_START);

    const expected = overdue
      .map((task, index) => ({ ...task, index }))
      .sort((a, b) => (a.dueDate === b.dueDate ? a.index - b.index : a.dueDate < b.dueDate ? -1 : 1))
      .slice(0, 200)
      .map((task) => task.title);
    expect(titlesOf(work.overdue)).toEqual(expected);
    expect(work.overdue.total).toBe(205);
    expect(work.week.total).toBe(1);
  });

  it('[core:my-work] follows the update: the task that changes due date changes group, and the one that closes goes to the done group', async () => {
    const task = await create('Silent', { dueDate: '2026-11-01' });
    expect(titlesOf((await getMyWork(testDb.db, fx.ctx, TODAY, WEEK_START)).overdue)).toEqual(['Silent']);

    await updateTask(testDb.db, fx.ctx, { taskId: task.id, expectedRevision: 1, changes: { dueDate: TODAY } }, 'mw-1');
    const moved = await getMyWork(testDb.db, fx.ctx, TODAY, WEEK_START);
    expect([titlesOf(moved.overdue), titlesOf(moved.week), titlesOf(moved.done)]).toEqual([[], ['Silent'], []]);

    await updateTask(testDb.db, fx.ctx, { taskId: task.id, expectedRevision: 2, changes: { statusId: fx.statusIds.closed } }, 'mw-2');
    const closed = await getMyWork(testDb.db, fx.ctx, TODAY, WEEK_START);
    expect([titlesOf(closed.overdue), titlesOf(closed.week), titlesOf(closed.done)]).toEqual([[], [], ['Silent']]);
  });

  it('[core:my-work] a workspace without tasks with a due date returns the week and three empty groups', async () => {
    await create('No date');

    expect(await getMyWork(testDb.db, fx.ctx, TODAY, WEEK_START)).toEqual({
      weekStart: WEEK_START,
      weekEnd: '2026-11-14',
      overdue: { items: [], total: 0 },
      week: { items: [], total: 0 },
      done: { items: [], total: 0 },
    });
  });

  it('[core:my-work] a today value that is not a YYYY-MM-DD date is a validation error on today', async () => {
    for (const today of ['today', '10/11/2026', '2026-02-30', '']) {
      expect(await domainErrorOf(getMyWork(testDb.db, fx.ctx, today, WEEK_START)), today).toMatchObject({
        kind: 'validation',
        issues: [{ path: ['today'] }],
      });
    }
  });
});

describe('[core:my-work-week] "My work": the week, Sunday to Saturday', () => {
  it('[core:my-work-week] has three groups with no task in two: overdue and week (open), done (closed in the week)', async () => {
    await create('Open overdue', { dueDate: '2026-11-03' });
    await create('Open one of the week', { dueDate: '2026-11-12' });
    await create('Closed one of the week', { dueDate: '2026-11-12', statusId: fx.statusIds.closed });
    await create('Old closed one', { dueDate: '2026-11-03', statusId: fx.statusIds.closed });
    await create('Future open one', { dueDate: '2026-12-01' });

    const work = await getMyWork(testDb.db, fx.ctx, TODAY, WEEK_START);

    expect([work.weekStart, work.weekEnd]).toEqual([WEEK_START, '2026-11-14']);
    expect(titlesOf(work.overdue)).toEqual(['Open overdue']);
    expect(titlesOf(work.week)).toEqual(['Open one of the week']);
    expect(titlesOf(work.done)).toEqual(['Closed one of the week']);
    const ids = [...work.overdue.items, ...work.week.items, ...work.done.items].map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('[core:my-work-week] the limits are inclusive: Sunday and Saturday are in the week, the Saturday before and the Sunday after are out', async () => {
    for (const [title, dueDate] of [
      ['Open one, Saturday before', '2026-11-07'],
      ['Open one Sunday', '2026-11-08'],
      ['Open one Saturday', '2026-11-14'],
      ['Open one Sunday after', '2026-11-15'],
    ] as const) {
      await create(title, { dueDate });
      await create(title.replace('Open one', 'Closed one'), { dueDate, statusId: fx.statusIds.closed });
    }

    const work = await getMyWork(testDb.db, fx.ctx, TODAY, WEEK_START);

    expect(titlesOf(work.overdue)).toEqual(['Open one, Saturday before']);
    expect(titlesOf(work.week)).toEqual(['Open one Sunday', 'Open one Saturday']);
    expect(titlesOf(work.done)).toEqual(['Closed one Sunday', 'Closed one Saturday']);
  });

  it('[core:my-work-week] the overdue cut is the earlier of the week start and today: current, future and past week', async () => {
    await create('Day 1', { dueDate: '2026-11-01' });
    await create('Day 5', { dueDate: '2026-11-05' });
    await create('Day 9', { dueDate: '2026-11-09' });
    await create('Day 12', { dueDate: '2026-11-12' });
    await create('Day 24', { dueDate: '2026-11-24' });

    const current = await getMyWork(testDb.db, fx.ctx, TODAY, WEEK_START);
    expect([titlesOf(current.overdue), titlesOf(current.week)]).toEqual([['Day 1', 'Day 5'], ['Day 9', 'Day 12']]);

    const future = await getMyWork(testDb.db, fx.ctx, TODAY, '2026-11-22');
    expect([titlesOf(future.overdue), titlesOf(future.week)]).toEqual([['Day 1', 'Day 5', 'Day 9'], ['Day 24']]);

    const past = await getMyWork(testDb.db, fx.ctx, TODAY, '2026-11-01');
    expect([titlesOf(past.overdue), titlesOf(past.week)]).toEqual([[], ['Day 1', 'Day 5']]);
  });

  it('[core:my-work-week] every group comes by due date, priority and id, also the done one', async () => {
    await create('Open one week 1', { dueDate: '2026-11-12' });
    await create('Open one urgent', { dueDate: '2026-11-12', priority: 'urgent' });
    await create('Open one week 2', { dueDate: '2026-11-12' });
    await create('Open one early', { dueDate: '2026-11-09', priority: 'normal' });
    await create('Closed one normal', { dueDate: '2026-11-10', priority: 'normal', statusId: fx.statusIds.closed });
    await create('Closed one high', { dueDate: '2026-11-10', priority: 'high', statusId: fx.statusIds.closed });
    await create('Closed one early', { dueDate: '2026-11-09', statusId: fx.statusIds.closed });

    const work = await getMyWork(testDb.db, fx.ctx, TODAY, WEEK_START);

    expect(titlesOf(work.week)).toEqual(['Open one early', 'Open one urgent', 'Open one week 1', 'Open one week 2']);
    expect(titlesOf(work.done)).toEqual(['Closed one early', 'Closed one high', 'Closed one normal']);
  });

  it('[core:my-work-week] returns up to 200 tasks in the week, the first ones in the order, and the total is that of the whole group', async () => {
    const base = { workspaceId: fx.workspaceId, listId: fx.listId, statusId: fx.statusIds.notStarted, authorActorId: fx.actorId };
    const inserted: { title: string; dueDate: string }[] = [];
    for (let index = 0; index < 203; index += 1) {
      const title = `Of the week ${String(index).padStart(3, '0')}`;
      const dueDate = `2026-11-${String(8 + (index % 7)).padStart(2, '0')}`;
      inserted.push({ title, dueDate });
      await insertTaskRow(testDb.db, {
        ...base,
        title,
        dueDate,
        ref: `TASK-${String(2_000 + index)}`,
        position: `b${String(index).padStart(3, '0')}`,
      });
    }

    const work = await getMyWork(testDb.db, fx.ctx, TODAY, WEEK_START);

    const expected = inserted
      .map((task, index) => ({ ...task, index }))
      .sort((a, b) => (a.dueDate === b.dueDate ? a.index - b.index : a.dueDate < b.dueDate ? -1 : 1))
      .slice(0, 200)
      .map((task) => task.title);
    expect(titlesOf(work.week)).toEqual(expected);
    expect(work.week.total).toBe(203);
    expect([work.overdue.total, work.done.total]).toEqual([0, 0]);
  });

  it('[core:my-work-week] the task that closes goes from the week to the done group, and reopening brings it back', async () => {
    const task = await create('Closes', { dueDate: '2026-11-12' });
    const open = await getMyWork(testDb.db, fx.ctx, TODAY, WEEK_START);
    expect([titlesOf(open.week), titlesOf(open.done)]).toEqual([['Closes'], []]);

    await updateTask(testDb.db, fx.ctx, { taskId: task.id, expectedRevision: 1, changes: { statusId: fx.statusIds.closed } }, 'mws-1');
    const closed = await getMyWork(testDb.db, fx.ctx, TODAY, WEEK_START);
    expect([titlesOf(closed.week), titlesOf(closed.done)]).toEqual([[], ['Closes']]);

    await updateTask(testDb.db, fx.ctx, { taskId: task.id, expectedRevision: 2, changes: { statusId: fx.statusIds.notStarted } }, 'mws-2');
    const reopened = await getMyWork(testDb.db, fx.ctx, TODAY, WEEK_START);
    expect([titlesOf(reopened.week), titlesOf(reopened.done)]).toEqual([['Closes'], []]);
  });

  it('[core:my-work-week] a week start that is not a Sunday is a validation error on weekStart', async () => {
    expect(await domainErrorOf(getMyWork(testDb.db, fx.ctx, TODAY, '2026-11-09'))).toMatchObject({
      kind: 'validation',
      issues: [{ path: ['weekStart'] }],
    });
  });
});
