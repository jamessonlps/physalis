import type { FilterCondition, FilterFieldId, FilterGroup, FilterNode, FilterOperator, FilterValue, ListTasksInput, ListTasksOutput } from '@physalis/contracts';
import { createConnection, fieldDefs, fieldLists, tasks } from '@physalis/db';
import {
  archiveTask,
  createCoreFixture,
  createField,
  createLink,
  createTag,
  createTaskViaCore,
  deleteTask,
  openTestDb,
  setFieldValue,
  tagItem,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { listTasks } from './list-tasks.ts';

let testDb: TestDb;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb({ max: 10 });
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the advanced filter');
});

const TODAY = '2026-11-18';
const UNKNOWN = '019a0000-0000-7000-8000-00000000dead';

let counter = 0;
function cond(field: FilterFieldId, operator: FilterOperator, value: FilterValue = null): FilterCondition {
  counter += 1;
  return { kind: 'condition', id: `c${String(counter)}`, field, operator, value };
}
function group(combinator: 'and' | 'or', ...children: FilterNode[]): FilterGroup {
  counter += 1;
  return { kind: 'group', id: `g${String(counter)}`, combinator, children };
}
const and1 = (...children: FilterNode[]): FilterGroup => group('and', ...children);

async function domainErrorOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should have refused with a domain error');
}

const validation = (path: (string | number)[], code: string) => ({ kind: 'validation', issues: [{ path, code }] });

type Extra = Parameters<typeof createTaskViaCore>[1];
const create = (title: string, extra: Partial<Extra> = {}, workspace: CoreFixture = fx) =>
  createTaskViaCore(testDb.db, { workspaceId: workspace.workspaceId, actorId: workspace.actorId, listId: workspace.listId, title, ...extra });

async function read(filter: FilterGroup | null, input: Partial<ListTasksInput> = {}, workspace: CoreFixture = fx): Promise<ListTasksOutput> {
  return listTasks(testDb.db, workspace.ctx, {
    listId: workspace.listId,
    today: TODAY,
    limit: 100,
    ...input,
    filters: { showClosed: true, ...input.filters, filter },
  });
}

async function titlesOf(filter: FilterGroup | null, input: Partial<ListTasksInput> = {}, workspace: CoreFixture = fx): Promise<string[]> {
  const page = await read(filter, input, workspace);
  expect(page.nextCursor).toBeNull();
  expect(page.total).toBe(page.items.length);
  return page.items.map((item) => item.title).sort();
}

const expectTitles = async (filter: FilterGroup, expected: string[], input: Partial<ListTasksInput> = {}): Promise<void> => {
  expect(await titlesOf(filter, input)).toEqual(expected);
};

describe('[core:filter-native] the native fields, one hand-written case per field', () => {
  beforeEach(async () => {
    await create('A', {
      statusId: fx.statusIds.active,
      priority: 'urgent',
      taskType: 'bug',
      assigneeActorId: fx.actorId,
      dueDate: '2026-11-10',
      startDate: '2026-11-01',
      estimateMinutes: 30,
    });
    await create('Café', { statusId: fx.statusIds.notStarted, dueDate: '2026-11-25', estimateMinutes: 120 });
    await create('Monthly report', {
      statusId: fx.statusIds.closed,
      priority: 'normal',
      taskType: 'improvement',
      assigneeActorId: fx.agentActorId,
      dueDate: '2026-11-05',
      startDate: '2026-11-02',
    });
    await create('Water and power', {
      statusId: fx.statusIds.active,
      priority: 'high',
      taskType: 'research',
      assigneeActorId: fx.actorId,
      startDate: '2026-12-01',
      estimateMinutes: 60,
    });
  });

  it('[core:filter-native] status and status group: is, is not, and the not-started group of the contract is the not_started of the database', async () => {
    await expectTitles(and1(cond('status', 'in', [fx.statusIds.active])), ['A', 'Water and power']);
    await expectTitles(and1(cond('status', 'not-in', [fx.statusIds.active])), ['Café', 'Monthly report']);
    await expectTitles(and1(cond('status-group', 'in', ['not-started'])), ['Café']);
    await expectTitles(and1(cond('status-group', 'in', ['active', 'closed'])), ['A', 'Monthly report', 'Water and power']);
    await expectTitles(and1(cond('status-group', 'not-in', ['closed'])), ['A', 'Café', 'Water and power']);
  });

  it('[core:filter-native] priority: the absence is the value none, in in and in not-in', async () => {
    await expectTitles(and1(cond('priority', 'in', ['none'])), ['Café']);
    await expectTitles(and1(cond('priority', 'in', ['urgent', 'none'])), ['A', 'Café']);
    await expectTitles(and1(cond('priority', 'not-in', ['none'])), ['A', 'Monthly report', 'Water and power']);
    await expectTitles(and1(cond('priority', 'not-in', ['urgent', 'high'])), ['Café', 'Monthly report']);
  });

  it('[core:filter-native] type and assignee: with it, without it, empty and not empty', async () => {
    await expectTitles(and1(cond('type', 'in', ['bug', 'research'])), ['A', 'Water and power']);
    await expectTitles(and1(cond('type', 'not-in', ['task'])), ['A', 'Monthly report', 'Water and power']);
    await expectTitles(and1(cond('assignee', 'in', [fx.actorId])), ['A', 'Water and power']);
    await expectTitles(and1(cond('assignee', 'not-in', [fx.actorId])), ['Café', 'Monthly report']);
    await expectTitles(and1(cond('assignee', 'empty')), ['Café']);
    await expectTitles(and1(cond('assignee', 'not-empty')), ['A', 'Monthly report', 'Water and power']);
  });

  it('[core:filter-native] due date and start: on the day, before, after, empty and not empty', async () => {
    await expectTitles(and1(cond('due', 'on', '2026-11-10')), ['A']);
    await expectTitles(and1(cond('due', 'before', '2026-11-10')), ['Monthly report']);
    await expectTitles(and1(cond('due', 'after', '2026-11-10')), ['Café']);
    await expectTitles(and1(cond('due', 'empty')), ['Water and power']);
    await expectTitles(and1(cond('due', 'not-empty')), ['A', 'Café', 'Monthly report']);
    await expectTitles(and1(cond('start', 'on', '2026-11-01')), ['A']);
    await expectTitles(and1(cond('start', 'before', '2026-11-02')), ['A']);
    await expectTitles(and1(cond('start', 'after', '2026-11-02')), ['Water and power']);
    await expectTitles(and1(cond('start', 'empty')), ['Café']);
    await expectTitles(and1(cond('start', 'not-empty')), ['A', 'Monthly report', 'Water and power']);
  });

  it('[core:filter-native] overdue: due date before today and status outside the closed group', async () => {
    await expectTitles(and1(cond('due', 'overdue')), ['A']);
  });

  it('[core:filter-native] estimate in minutes: equal, strictly greater and strictly less, empty and not empty', async () => {
    await expectTitles(and1(cond('estimate', 'eq', 30)), ['A']);
    await expectTitles(and1(cond('estimate', 'gt', 30)), ['Café', 'Water and power']);
    await expectTitles(and1(cond('estimate', 'lt', 60)), ['A']);
    await expectTitles(and1(cond('estimate', 'lt', 61)), ['A', 'Water and power']);
    await expectTitles(and1(cond('estimate', 'empty')), ['Monthly report']);
    await expectTitles(and1(cond('estimate', 'not-empty')), ['A', 'Café', 'Water and power']);
  });

  it('[core:filter-native] title without accent and without case sensitivity: contains, does not contain and equal, with the LIKE wildcards counting as text', async () => {
    await expectTitles(and1(cond('title', 'contains', 'CAFE')), ['Café']);
    await expectTitles(and1(cond('title', 'contains', '  wäter ')), ['Water and power']);
    await expectTitles(and1(cond('title', 'contains', 'WATER A')), ['Water and power']);
    await expectTitles(and1(cond('title', 'not-contains', 'zzz')), ['A', 'Café', 'Monthly report', 'Water and power']);
    await expectTitles(and1(cond('title', 'not-contains', 'water')), ['A', 'Café', 'Monthly report']);
    await expectTitles(and1(cond('title', 'equals', 'mönthly REPORT')), ['Monthly report']);
    await expectTitles(and1(cond('title', 'equals', 'monthly')), []);
    await create('100% go_ahead');
    await expectTitles(and1(cond('title', 'contains', '100%')), ['100% go_ahead']);
    await expectTitles(and1(cond('title', 'contains', 'o_a')), ['100% go_ahead']);
    await expectTitles(and1(cond('title', 'contains', '%')), ['100% go_ahead']);
    await expectTitles(and1(cond('title', 'contains', '\\')), []);
  });
});

describe('[core:filter-tag-and-field] tags and custom fields', () => {
  it('[core:filter-tag-and-field] tag: includes, does not include, without tags and with tags', async () => {
    const [one, two] = [await createTag(testDb.db, { workspaceId: fx.workspaceId }), await createTag(testDb.db, { workspaceId: fx.workspaceId })];
    const a = await create('A');
    const b = await create('B');
    await create('C');
    await tagItem(testDb.db, { workspaceId: fx.workspaceId, itemId: a.id, tagId: one.id });
    await tagItem(testDb.db, { workspaceId: fx.workspaceId, itemId: b.id, tagId: one.id });
    await tagItem(testDb.db, { workspaceId: fx.workspaceId, itemId: b.id, tagId: two.id, position: 1 });

    await expectTitles(and1(cond('tag', 'in', [one.id])), ['A', 'B']);
    await expectTitles(and1(cond('tag', 'in', [two.id])), ['B']);
    await expectTitles(and1(cond('tag', 'in', [two.id, one.id])), ['A', 'B']);
    await expectTitles(and1(cond('tag', 'not-in', [one.id])), ['C']);
    await expectTitles(and1(cond('tag', 'not-in', [two.id])), ['A', 'C']);
    await expectTitles(and1(cond('tag', 'empty')), ['C']);
    await expectTitles(and1(cond('tag', 'not-empty')), ['A', 'B']);
  });

  it('[core:filter-tag-and-field] field of each type: dropdown, number, date and text', async () => {
    const dropdown = await createField(testDb.db, { workspaceId: fx.workspaceId, type: 'dropdown', options: [{ label: 'One' }, { label: 'Two' }], listIds: [fx.listId] });
    const number = await createField(testDb.db, { workspaceId: fx.workspaceId, type: 'number', listIds: [fx.listId] });
    const date = await createField(testDb.db, { workspaceId: fx.workspaceId, type: 'date', listIds: [fx.listId] });
    const text = await createField(testDb.db, { workspaceId: fx.workspaceId, type: 'text', listIds: [fx.listId] });
    const [one, two] = dropdown.options;
    if (one === undefined || two === undefined) throw new Error('the dropdown should have two options');
    const a = await create('A');
    const b = await create('B');
    await create('C');
    const set = (itemId: string, fieldId: string, fieldType: 'dropdown' | 'number' | 'date' | 'text', value: Record<string, string>) =>
      setFieldValue(testDb.db, { workspaceId: fx.workspaceId, itemId, fieldId, fieldType, ...value });
    await set(a.id, dropdown.field.id, 'dropdown', { optionId: one.id });
    await set(b.id, dropdown.field.id, 'dropdown', { optionId: two.id });
    await set(a.id, number.field.id, 'number', { valueNumber: '10' });
    await set(b.id, number.field.id, 'number', { valueNumber: '20.5' });
    await set(a.id, date.field.id, 'date', { valueDate: '2026-11-01' });
    await set(b.id, date.field.id, 'date', { valueDate: '2026-12-01' });
    await set(a.id, text.field.id, 'text', { valueText: 'Client Action' });
    await set(b.id, text.field.id, 'text', { valueText: 'Another' });

    const ref = (field: { id: string }): FilterFieldId => `field:${field.id}`;
    await expectTitles(and1(cond(ref(dropdown.field), 'in', [one.id])), ['A']);
    await expectTitles(and1(cond(ref(dropdown.field), 'in', [one.id, two.id])), ['A', 'B']);
    await expectTitles(and1(cond(ref(dropdown.field), 'not-in', [one.id])), ['B', 'C']);
    await expectTitles(and1(cond(ref(dropdown.field), 'empty')), ['C']);
    await expectTitles(and1(cond(ref(dropdown.field), 'not-empty')), ['A', 'B']);
    await expectTitles(and1(cond(ref(number.field), 'eq', 10)), ['A']);
    await expectTitles(and1(cond(ref(number.field), 'gt', 10)), ['B']);
    await expectTitles(and1(cond(ref(number.field), 'lt', 20.5)), ['A']);
    await expectTitles(and1(cond(ref(number.field), 'empty')), ['C']);
    await expectTitles(and1(cond(ref(date.field), 'on', '2026-11-01')), ['A']);
    await expectTitles(and1(cond(ref(date.field), 'before', '2026-12-01')), ['A']);
    await expectTitles(and1(cond(ref(date.field), 'after', '2026-11-01')), ['B']);
    await expectTitles(and1(cond(ref(date.field), 'not-empty')), ['A', 'B']);
    await expectTitles(and1(cond(ref(text.field), 'contains', 'action')), ['A']);
    await expectTitles(and1(cond(ref(text.field), 'not-contains', 'action')), ['B', 'C']);
    await expectTitles(and1(cond(ref(text.field), 'equals', 'client ACTION')), ['A']);
    await expectTitles(and1(cond(ref(text.field), 'empty')), ['C']);
    await expectTitles(and1(cond(`field:${dropdown.field.id.toUpperCase()}`, 'in', [one.id])), ['A']);
  });

  it('[core:filter-tag-and-field] the value of a field inactive in the list does not count and comes back when it is reactivated', async () => {
    const field = await createField(testDb.db, { workspaceId: fx.workspaceId, type: 'text', listIds: [fx.listId] });
    const a = await create('A');
    await create('B');
    await setFieldValue(testDb.db, { workspaceId: fx.workspaceId, itemId: a.id, fieldId: field.field.id, fieldType: 'text', valueText: 'saved' });
    const filter = and1(cond(`field:${field.field.id}`, 'contains', 'ave'));
    const empty = and1(cond(`field:${field.field.id}`, 'empty'));
    await expectTitles(filter, ['A']);
    await expectTitles(empty, ['B']);

    await testDb.db.delete(fieldLists).where(and(eq(fieldLists.workspaceId, fx.workspaceId), eq(fieldLists.fieldId, field.field.id)));
    await expectTitles(filter, []);
    await expectTitles(empty, ['A', 'B']);

    await testDb.db.insert(fieldLists).values({ workspaceId: fx.workspaceId, fieldId: field.field.id, listId: fx.listId });
    await expectTitles(filter, ['A']);
    await expectTitles(empty, ['B']);
  });

  it('[core:filter-tag-and-field] an option from another list or from another field does not match or break, and the deleted field makes the condition leave', async () => {
    const dropdown = await createField(testDb.db, { workspaceId: fx.workspaceId, type: 'dropdown', options: [{}], listIds: [fx.listId] });
    const other = await createField(testDb.db, { workspaceId: fx.workspaceId, type: 'dropdown', options: [{}], listIds: [] });
    const option = dropdown.options[0];
    const foreign = other.options[0];
    if (option === undefined || foreign === undefined) throw new Error('the dropdowns should have one option');
    const a = await create('A', { priority: 'urgent' });
    await create('B');
    await setFieldValue(testDb.db, { workspaceId: fx.workspaceId, itemId: a.id, fieldId: dropdown.field.id, fieldType: 'dropdown', optionId: option.id });
    await setFieldValue(testDb.db, { workspaceId: fx.workspaceId, itemId: a.id, fieldId: other.field.id, fieldType: 'dropdown', optionId: foreign.id });

    await expectTitles(and1(cond(`field:${dropdown.field.id}`, 'in', [foreign.id])), []);
    await expectTitles(and1(cond(`field:${other.field.id}`, 'in', [foreign.id])), []);
    await expectTitles(and1(cond(`field:${dropdown.field.id}`, 'in', [option.id])), ['A']);

    await testDb.db.delete(fieldDefs).where(and(eq(fieldDefs.workspaceId, fx.workspaceId), eq(fieldDefs.id, dropdown.field.id)));
    await expectTitles(and1(cond(`field:${dropdown.field.id}`, 'in', [option.id]), cond('priority', 'in', ['urgent'])), ['A']);
    await expectTitles(group('or', cond(`field:${dropdown.field.id}`, 'in', [option.id]), cond('priority', 'in', ['normal'])), []);
    await expectTitles(and1(cond(`field:${dropdown.field.id}`, 'in', [option.id])), ['A', 'B']);
    await expectTitles(and1(group('or', cond(`field:${dropdown.field.id}`, 'empty'))), ['A', 'B']);
  });
});

describe('[core:filter-blocked] blocked by the blockCountsFor rule', () => {
  it('[core:filter-blocked] only an open, not archived and not deleted blocker counts; related and a closed blocker do not; "is not" is the negation; it changes when the blocker closes', async () => {
    const open = await create('Blocker open', { statusId: fx.statusIds.active });
    const closed = await create('Blocker closed', { statusId: fx.statusIds.closed });
    const archived = await create('Blocker archived');
    const deleted = await create('Blocker deleted');
    const targets = {
      opened: await create('Blocked by the open one'),
      closed: await create('Blocked by the closed'),
      archived: await create('Blocked by the archived'),
      deleted: await create('Blocked by the deleted'),
      related: await create('Only related'),
      free: await create('Free'),
    };
    const link = (from: string, to: string, kind: 'blocks' | 'related') =>
      createLink(testDb.db, { workspaceId: fx.workspaceId, fromItemId: from, toItemId: to, kind, category: 'manual', authorActorId: fx.actorId });
    await link(open.id, targets.opened.id, 'blocks');
    await link(closed.id, targets.closed.id, 'blocks');
    await link(archived.id, targets.archived.id, 'blocks');
    await link(deleted.id, targets.deleted.id, 'blocks');
    await link(open.id, targets.related.id, 'related');
    await archiveTask(testDb.db, archived.id);
    await deleteTask(testDb.db, deleted.id);

    const blockers = ['Blocker open', 'Blocker closed'];
    const others = ['Blocked by the closed', 'Blocked by the archived', 'Blocked by the deleted', 'Only related', 'Free'];
    await expectTitles(and1(cond('blocked', 'yes')), ['Blocked by the open one']);
    await expectTitles(and1(cond('blocked', 'no')), [...blockers, ...others].sort());

    await testDb.db.update(tasks).set({ statusId: fx.statusIds.closed }).where(eq(tasks.itemId, open.id));
    await expectTitles(and1(cond('blocked', 'yes')), []);
    await expectTitles(and1(cond('blocked', 'no')), [...blockers, ...others, 'Blocked by the open one'].sort());
    await testDb.db.update(tasks).set({ statusId: fx.statusIds.active }).where(eq(tasks.itemId, open.id));
    await expectTitles(and1(cond('blocked', 'yes')), ['Blocked by the open one']);
    const summary = (await read(and1(cond('blocked', 'yes')))).items[0];
    expect(summary?.blockedBy).toBe(1);
  });
});

describe('[core:filter-nested-groups] nested AND and OR in levels', () => {
  beforeEach(async () => {
    await create('Urgent with tag', { priority: 'urgent' });
    await create('Urgent bug', { priority: 'urgent', taskType: 'bug', assigneeActorId: fx.actorId });
    await create('Urgent alone', { priority: 'urgent' });
    await create('High bug', { priority: 'high', taskType: 'bug', assigneeActorId: fx.actorId });
    await create('Normal', { priority: 'normal' });
  });

  it('[core:filter-nested-groups] AND inside OR inside AND, in three levels, with an incomplete condition and an empty group ignored', async () => {
    const tag = await createTag(testDb.db, { workspaceId: fx.workspaceId });
    const tagged = (await read(and1(cond('title', 'equals', 'Urgent with tag')))).items[0];
    if (tagged === undefined) throw new Error('the task should exist');
    await tagItem(testDb.db, { workspaceId: fx.workspaceId, itemId: tagged.id, tagId: tag.id });

    const nested = and1(
      cond('priority', 'in', ['urgent']),
      group('or', cond('tag', 'in', [tag.id]), group('and', cond('type', 'in', ['bug']), cond('assignee', 'in', [fx.actorId]))),
    );
    await expectTitles(nested, ['Urgent bug', 'Urgent with tag']);

    const noisy = and1(
      cond('priority', 'in', ['urgent']),
      cond('title', 'contains', '   '),
      group('and'),
      group('or', cond('tag', 'in', [tag.id]), cond('estimate', 'gt', null), group('and', cond('type', 'in', ['bug']), cond('assignee', 'in', [fx.actorId]), group('or'))),
    );
    await expectTitles(noisy, ['Urgent bug', 'Urgent with tag']);

    await expectTitles(group('or', cond('priority', 'in', ['normal']), cond('type', 'in', ['bug'])), ['High bug', 'Normal', 'Urgent bug']);
    await expectTitles(and1(group('or', cond('tag', 'in', []))), ['High bug', 'Normal', 'Urgent alone', 'Urgent bug', 'Urgent with tag']);
  });

  it('[core:filter-nested-groups] three group levels inside the root pass; four are refused before any database query', async () => {
    const level = (inner: FilterGroup): FilterGroup => group('and', inner);
    const three = level(level(level(and1(cond('priority', 'in', ['urgent'])))));
    expect((await read(three)).total).toBe(3);
    const four = level(three);
    const connect = vi.spyOn(testDb.pool, 'connect');
    try {
      const path = ['filters', 'filter', 'children', 0, 'children', 0, 'children', 0, 'children', 0];
      expect(await domainErrorOf(read(four))).toEqual(validation(path, 'filter_too_deep'));
      expect(connect).not.toHaveBeenCalled();
    } finally {
      connect.mockRestore();
    }
  });
});

describe('[core:filter-explicit-today] today comes from the request', () => {
  it('[core:filter-explicit-today] overdue changes with the requested today, and the database time zone does not weigh', async () => {
    await create('Due Nov 10', { dueDate: '2026-11-10' });
    await create('Due Nov 20', { dueDate: '2026-11-20' });
    await create('No date');
    await create('Closed one overdue', { dueDate: '2026-11-01', statusId: fx.statusIds.closed });
    const overdue = and1(cond('due', 'overdue'));

    expect(await titlesOf(overdue, { today: '2000-01-01' })).toEqual([]);
    expect(await titlesOf(overdue, { today: '2026-11-10' })).toEqual([]);
    expect(await titlesOf(overdue, { today: '2026-11-11' })).toEqual(['Due Nov 10']);
    expect(await titlesOf(overdue, { today: '2026-11-21' })).toEqual(['Due Nov 10', 'Due Nov 20']);
    expect(await titlesOf(overdue, { today: '2099-01-01' })).toEqual(['Due Nov 10', 'Due Nov 20']);

    await testDb.pool.query(`DO $$ BEGIN EXECUTE format('ALTER DATABASE %I SET timezone = %L', current_database(), 'Pacific/Kiritimati'); END $$`);
    const other = createConnection(testDb.connectionString, { max: 2 });
    try {
      const shown = await other.pool.query<{ zone: string }>(`select current_setting('TimeZone') as zone`);
      expect(shown.rows[0]?.zone).toBe('Pacific/Kiritimati');
      const page = await listTasks(other.db, fx.ctx, { listId: fx.listId, today: '2026-11-11', filters: { showClosed: true, filter: overdue } });
      expect(page.items.map((item) => item.title)).toEqual(['Due Nov 10']);
    } finally {
      await other.close();
    }
  });

  it('[core:filter-explicit-today] without today it is today_required, and today without overdue is ignored', async () => {
    await create('Any', { dueDate: '2026-11-10' });
    expect(await domainErrorOf(listTasks(testDb.db, fx.ctx, { listId: fx.listId, filters: { filter: and1(cond('due', 'overdue')) } }))).toEqual(
      validation(['today'], 'today_required'),
    );
    expect(await domainErrorOf(listTasks(testDb.db, fx.ctx, { listId: fx.listId, today: null, filters: { filter: and1(cond('due', 'overdue')) } }))).toEqual(
      validation(['today'], 'today_required'),
    );
    const plain = and1(cond('due', 'on', '2026-11-10'));
    const without = await listTasks(testDb.db, fx.ctx, { listId: fx.listId, filters: { filter: plain } });
    const withToday = await listTasks(testDb.db, fx.ctx, { listId: fx.listId, today: '2099-12-31', filters: { filter: plain } });
    expect(without.items.map((item) => item.title)).toEqual(['Any']);
    expect(withToday).toEqual(without);
  });
});

describe('[core:filter-combines-with-simple-filters] the advanced filter and the simple filters, with AND', () => {
  it('[core:filter-combines-with-simple-filters] priorities, tagIds, q and showClosed restrict the result of the filter; pages and total agree', async () => {
    const tag = await createTag(testDb.db, { workspaceId: fx.workspaceId });
    const make = async (title: string, extra: Partial<Extra>, tagged: boolean) => {
      const created = await create(title, extra);
      if (tagged) await tagItem(testDb.db, { workspaceId: fx.workspaceId, itemId: created.id, tagId: tag.id });
    };
    await make('Tagged high résumé', { priority: 'high', taskType: 'bug' }, true);
    await make('Loose high résumé', { priority: 'high', taskType: 'bug' }, false);
    await make('Tagged normal résumé', { priority: 'normal', taskType: 'bug' }, true);
    await make('High task résumé', { priority: 'high' }, true);
    await make('Another high tagged', { priority: 'high', taskType: 'bug' }, true);
    await make('Closed résumé', { priority: 'high', taskType: 'bug', statusId: fx.statusIds.closed }, true);
    const filter = and1(cond('type', 'in', ['bug']));

    expect(await titlesOf(filter, { filters: { filter, showClosed: true } })).toHaveLength(5);
    const all = { filter, showClosed: false, priorities: ['high' as const], tagIds: [tag.id], q: 'resume' };
    expect(await titlesOf(filter, { filters: all })).toEqual(['Tagged high résumé']);
    expect(await titlesOf(filter, { filters: { ...all, showClosed: true } })).toEqual(['Closed résumé', 'Tagged high résumé']);
    expect(await titlesOf(filter, { filters: { ...all, q: undefined, showClosed: true } })).toEqual([
      'Another high tagged',
      'Closed résumé',
      'Tagged high résumé',
    ]);
    const first = await read(filter, { limit: 1, filters: { ...all, q: undefined, showClosed: true } });
    expect(first.items).toHaveLength(1);
    expect(first.total).toBe(3);
    expect(first.nextCursor).not.toBeNull();
  });
});

describe('[core:filter-field-operator] the operator must be of the family of the field type', () => {
  it('[core:filter-field-operator] contains on a dropdown, in on a number and eq on a text are invalid_operator on the operator path, without writing anything', async () => {
    const dropdown = await createField(testDb.db, { workspaceId: fx.workspaceId, type: 'dropdown', options: [{}], listIds: [fx.listId] });
    const number = await createField(testDb.db, { workspaceId: fx.workspaceId, type: 'number', listIds: [fx.listId] });
    const text = await createField(testDb.db, { workspaceId: fx.workspaceId, type: 'text', listIds: [fx.listId] });
    const date = await createField(testDb.db, { workspaceId: fx.workspaceId, type: 'date', listIds: [fx.listId] });
    await create('One item');
    const countRows = async () =>
      (await testDb.pool.query<{ total: number }>('select (select count(*) from items)::int + (select count(*) from activity)::int + (select count(*) from idempotency_keys)::int as total')).rows[0]?.total;
    const before = await countRows();
    const path = (index: number) => ['filters', 'filter', 'children', index, 'operator'];

    expect(await domainErrorOf(read(and1(cond(`field:${dropdown.field.id}`, 'contains', 'x'))))).toEqual(validation(path(0), 'invalid_operator'));
    expect(await domainErrorOf(read(and1(cond('priority', 'in', ['high']), cond(`field:${number.field.id}`, 'in', [UNKNOWN]))))).toEqual(
      validation(path(1), 'invalid_operator'),
    );
    expect(await domainErrorOf(read(and1(cond(`field:${text.field.id}`, 'eq', 5))))).toEqual(validation(path(0), 'invalid_operator'));
    expect(await domainErrorOf(read(and1(cond(`field:${date.field.id}`, 'contains', 'x'))))).toEqual(validation(path(0), 'invalid_operator'));
    expect(await domainErrorOf(read(and1(cond(`field:${dropdown.field.id}`, 'gt', 1), cond(`field:${text.field.id}`, 'lt', 1))))).toEqual({
      kind: 'validation',
      issues: [
        { path: path(0), code: 'invalid_operator' },
        { path: path(1), code: 'invalid_operator' },
      ],
    });
    expect(await countRows()).toBe(before);
    expect((await read(and1(cond(`field:${text.field.id}`, 'contains', 'x')))).total).toBe(0);
  });
});

describe('[core:filter-ids-other-workspace] ids from another workspace are ids that do not exist', () => {
  it('[core:filter-ids-other-workspace] a tag, status, assignee, option and field of B in the filter of A give the result of nonexistent ids, leaking no task nor total', async () => {
    const other = await createCoreFixture(testDb.db, 'Workspace B of the filter');
    const tagB = await createTag(testDb.db, { workspaceId: other.workspaceId });
    const fieldB = await createField(testDb.db, { workspaceId: other.workspaceId, type: 'dropdown', options: [{}], listIds: [other.listId] });
    const optionB = fieldB.options[0];
    if (optionB === undefined) throw new Error('the dropdown should have one option');
    const taskB = await create('Task of B', { priority: 'urgent', assigneeActorId: other.actorId, statusId: other.statusIds.active }, other);
    await tagItem(testDb.db, { workspaceId: other.workspaceId, itemId: taskB.id, tagId: tagB.id });
    await setFieldValue(testDb.db, { workspaceId: other.workspaceId, itemId: taskB.id, fieldId: fieldB.field.id, fieldType: 'dropdown', optionId: optionB.id });
    await create('Task of A');

    const pairs: [FilterCondition, FilterCondition][] = [
      [cond('tag', 'in', [tagB.id]), cond('tag', 'in', [UNKNOWN])],
      [cond('tag', 'not-in', [tagB.id]), cond('tag', 'not-in', [UNKNOWN])],
      [cond('status', 'in', [other.statusIds.active]), cond('status', 'in', [UNKNOWN])],
      [cond('status', 'not-in', [other.statusIds.active]), cond('status', 'not-in', [UNKNOWN])],
      [cond('assignee', 'in', [other.actorId]), cond('assignee', 'in', [UNKNOWN])],
      [cond('assignee', 'not-in', [other.actorId]), cond('assignee', 'not-in', [UNKNOWN])],
      [cond(`field:${fieldB.field.id}`, 'in', [optionB.id]), cond(`field:${UNKNOWN}`, 'in', [UNKNOWN])],
      [cond(`field:${fieldB.field.id}`, 'empty'), cond(`field:${UNKNOWN}`, 'empty')],
    ];
    for (const [foreign, unknown] of pairs) {
      const foreignPage = await read(and1(foreign));
      const unknownPage = await read(and1(unknown));
      expect(foreignPage.items.map((item) => item.title)).toEqual(unknownPage.items.map((item) => item.title));
      expect(foreignPage.total).toBe(unknownPage.total);
      expect(JSON.stringify(foreignPage)).not.toContain('Task of B');
    }
    expect((await read(and1(cond('tag', 'in', [tagB.id])))).total).toBe(0);
    expect(await titlesOf(and1(cond('tag', 'not-in', [tagB.id])))).toEqual(['Task of A']);
  });
});

describe('[core:filter-cursor] the cursor is bound to the filter', () => {
  const walk = async (filter: FilterGroup | null, input: Partial<ListTasksInput>, from: string | null, limit: number): Promise<ListTasksOutput[]> => {
    const pages: ListTasksOutput[] = [];
    let cursor = from;
    do {
      const page: ListTasksOutput = await read(filter, { ...input, limit, cursor });
      pages.push(page);
      cursor = page.nextCursor;
    } while (cursor !== null && pages.length < 30);
    return pages;
  };

  it('[core:filter-cursor] serves the same filter, even in an equivalent form; another filter or another today with overdue is refused; without a filter it keeps holding', async () => {
    for (let index = 0; index < 7; index += 1) await create(`Task ${String(index)}`, { priority: index % 2 === 0 ? 'high' : 'normal', dueDate: `2026-11-0${String(index + 1)}` });
    const filter = and1(cond('priority', 'in', ['high', 'normal']), cond('due', 'overdue'));
    const first = await read(filter, { limit: 3 });
    expect(first.items).toHaveLength(3);
    expect(first.nextCursor).not.toBeNull();
    const cursor = first.nextCursor;

    const sameInOtherForm = group('and', cond('priority', 'in', ['normal', 'high', 'normal']), cond('tag', 'in', []), cond('due', 'overdue'), group('or'));
    const rest = await read(sameInOtherForm, { limit: 3, cursor });
    expect(rest.items).toHaveLength(3);
    const all = [...first.items, ...rest.items, ...(await walk(sameInOtherForm, {}, rest.nextCursor, 3)).flatMap((page) => page.items)];
    expect(all.map((item) => item.title)).toEqual(['Task 0', 'Task 1', 'Task 2', 'Task 3', 'Task 4', 'Task 5', 'Task 6']);

    const mismatch = validation(['cursor'], 'cursor_query_mismatch');
    expect(await domainErrorOf(read(and1(cond('priority', 'in', ['high']), cond('due', 'overdue')), { limit: 3, cursor }))).toEqual(mismatch);
    expect(await domainErrorOf(read(null, { limit: 3, cursor }))).toEqual(mismatch);
    expect(await domainErrorOf(read(filter, { limit: 3, cursor, today: '2026-11-19' }))).toEqual(mismatch);

    const plain = await read(null, { limit: 3 });
    expect((await read(null, { limit: 3, cursor: plain.nextCursor })).items).toHaveLength(3);
    const noToday = and1(cond('priority', 'in', ['high']));
    const noTodayFirst = await read(noToday, { limit: 2 });
    expect((await read(noToday, { limit: 2, cursor: noTodayFirst.nextCursor, today: '2030-01-01' })).items).toHaveLength(2);
  });

  it('[core:filter-cursor] creating tasks between the pages neither duplicates nor skips (keyset)', async () => {
    for (let index = 0; index < 6; index += 1) await create(`Original ${String(index)}`, { priority: 'urgent' });
    const filter = and1(cond('priority', 'in', ['urgent']));
    const first = await read(filter, { limit: 2 });
    await create('New in the middle', { priority: 'urgent' });
    await create('New ignored', { priority: 'normal' });
    const rest = await walk(filter, {}, first.nextCursor, 2);
    const titles = [...first.items, ...rest.flatMap((page) => page.items)].map((item) => item.title);
    expect(new Set(titles).size).toBe(titles.length);
    for (let index = 0; index < 6; index += 1) expect(titles).toContain(`Original ${String(index)}`);
    expect(titles).not.toContain('New ignored');
  });
});

describe('[core:filter-node-id] the id of the nodes does not weigh on the result', () => {
  it('[core:filter-node-id] different ids and the order of the values give the same tasks', async () => {
    await create('One item', { priority: 'urgent' });
    await create('Other', { priority: 'high' });
    const a = and1(cond('priority', 'in', ['urgent', 'high']));
    const b = { ...a, id: 'other', children: [{ ...cond('priority', 'in', ['high', 'urgent']), id: 'x' }] };
    expect(await titlesOf(a)).toEqual(await titlesOf(b));
  });
});
