import {
  FILTER_JSON_MAX,
  FILTER_MAX_DEPTH,
  FILTER_NATIVE_FIELDS,
  FILTER_NODES_MAX,
  FILTER_OPERATORS,
  type ListTasksInput,
  type ListTasksOutput,
  type TaskSummary as ServerSummary,
} from '@physalis/contracts';
import {
  addStatus,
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
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { filterOperators, matchesFilter, MAX_FILTER_DEPTH } from '../../../../../ui/src/lib/filter.ts';
import type {
  CustomFieldDef,
  FilterCondition,
  FilterFieldId,
  FilterGroup,
  FilterNode,
  FilterOperator,
  FilterValue,
  TaskSummary,
} from '../../../../../ui/src/lib/domain.ts';
import { fieldTypeOperators, nativeFilterOperators } from '../../../shared/domain/index.ts';
import { listTasks } from './list-tasks.ts';

const TODAY = '2026-11-18';
const DATES = ['2026-02-28', '2026-11-10', '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-30', '2026-12-25'];
const BASE_TITLES = [
  'Façade urgent',
  'FAÇADE final',
  'Résumé review',
  'café of the morning',
  'Monthly report',
  'ÉCLAIR and light',
  'Piñata with granola',
  'Plan ahead sprint',
  'no accent',
  'WITH UPPER CASE',
  'Über review',
  'fulL Bus',
  'Number one',
];
const NEEDLES = ['façade', 'FAÇADE', 'rev', 'café', 'a', ' report ', 'éclair', 'x', 'iña', 'ÜBER', 'ni', 'upper case', 'u'];
const ESTIMATES = [0, 15, 30, 45, 60, 90, 120, 480];
const NUMBERS = [0, 0.5, 7, 7.5, 15, 30, 45, 60, 90, 100, 120, 480];
const PRIORITIES = ['urgent', 'high', 'normal', null] as const;
const TYPES = ['task', 'bug', 'improvement', 'research', 'milestone'] as const;
const GROUPS = ['not-started', 'active', 'closed'] as const;
const UNKNOWN_ID = '019a0000-0000-7000-8000-00000000dead';

let testDb: TestDb;
let fx: CoreFixture;
let definitions: CustomFieldDef[] = [];
let statusIds: string[] = [];
let tagIds: string[] = [];
let optionIds: string[] = [];
let everyTask: TaskSummary[] = [];
let titleNames = new Map<string, string>();

function mulberry32(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<Item>(random: () => number, items: readonly Item[]): Item {
  const item = items[Math.floor(random() * items.length)];
  if (item === undefined) throw new Error('empty list');
  return item;
}

function sample<Item>(random: () => number, items: readonly Item[], max: number): Item[] {
  const count = 1 + Math.floor(random() * max);
  return Array.from({ length: count }, () => pick(random, items));
}

function toUiSummary(summary: ServerSummary, statusNameById: ReadonlyMap<string, string>): TaskSummary {
  const person = { id: fx.actorId, name: 'Person', kind: 'human' } as const;
  const agent = { id: fx.agentActorId, name: 'Agent', kind: 'agent' } as const;
  let assignee: TaskSummary['assignee'] = null;
  if (summary.assigneeActorId === fx.actorId) assignee = person;
  if (summary.assigneeActorId === fx.agentActorId) assignee = agent;
  return {
    id: summary.id,
    ref: summary.ref,
    title: summary.title,
    status: {
      id: summary.statusId,
      name: statusNameById.get(summary.statusId) ?? 'Status',
      group: summary.statusGroup === 'not_started' ? 'not-started' : summary.statusGroup,
    },
    priority: summary.priority ?? 'none',
    type: summary.taskType,
    startDate: summary.startDate,
    dueDate: summary.dueDate,
    estimateMinutes: summary.estimateMinutes,
    subtasks: summary.subtasks,
    tags: summary.tags.map((tag) => ({ id: tag.id, name: tag.name, color: 'gray' })),
    checklist: summary.checklist,
    fields: summary.fields,
    assignee,
    blockedBy: summary.blockedBy,
    blocking: summary.blocking,
    updatedBy: person,
    updatedAt: summary.updatedAt,
    revision: summary.revision,
  };
}

async function readAll(input: Omit<ListTasksInput, 'listId' | 'cursor' | 'limit'>, limit: number): Promise<ListTasksOutput[]> {
  const pages: ListTasksOutput[] = [];
  let cursor: string | null = null;
  do {
    const page: ListTasksOutput = await listTasks(testDb.db, fx.ctx, { listId: fx.listId, ...input, cursor, limit });
    pages.push(page);
    cursor = page.nextCursor;
  } while (cursor !== null && pages.length < 100);
  if (cursor !== null) throw new Error('the pagination did not finish');
  return pages;
}

beforeAll(async () => {
  testDb = await openTestDb();
  fx = await createCoreFixture(testDb.db, 'Workspace of the equivalence of the filter');
  const { db } = testDb;
  const ws = fx.workspaceId;
  const extraNotStarted = await addStatus(db, { workspaceId: ws, listId: fx.listId, group: 'not_started', position: 'a5', name: 'Triagem' });
  const extraActive = await addStatus(db, { workspaceId: ws, listId: fx.listId, group: 'active', position: 'a5', name: 'In review' });
  const extraClosed = await addStatus(db, { workspaceId: ws, listId: fx.listId, group: 'closed', position: 'a5', name: 'Canceled' });
  statusIds = [fx.statusIds.notStarted, fx.statusIds.active, fx.statusIds.closed, extraNotStarted.id, extraActive.id, extraClosed.id];

  const tags = [];
  for (const name of ['Backend', 'Frontend', 'Urgent', 'Idea']) tags.push(await createTag(db, { workspaceId: ws, name }));
  tagIds = tags.map((tag) => tag.id);

  const dropdown = await createField(db, {
    workspaceId: ws,
    name: 'Phase',
    type: 'dropdown',
    options: [{ label: 'Discovery' }, { label: 'Delivery' }, { label: 'Review' }],
    listIds: [fx.listId],
  });
  const number = await createField(db, { workspaceId: ws, name: 'Points', type: 'number', listIds: [fx.listId] });
  const date = await createField(db, { workspaceId: ws, name: 'Due date external', type: 'date', listIds: [fx.listId] });
  const text = await createField(db, { workspaceId: ws, name: 'Client', type: 'text', listIds: [fx.listId] });
  const inactive = await createField(db, { workspaceId: ws, name: 'Old', type: 'text', listIds: [] });
  optionIds = dropdown.options.map((option) => option.id);
  definitions = [
    { id: dropdown.field.id, name: 'Phase', type: 'dropdown', options: dropdown.options.map((o) => ({ id: o.id, label: o.label, color: 'gray' })), listIds: [fx.listId] },
    { id: number.field.id, name: 'Points', type: 'number', options: [], listIds: [fx.listId] },
    { id: date.field.id, name: 'Due date external', type: 'date', options: [], listIds: [fx.listId] },
    { id: text.field.id, name: 'Client', type: 'text', options: [], listIds: [fx.listId] },
    { id: inactive.field.id, name: 'Old', type: 'text', options: [], listIds: [] },
  ];

  const random = mulberry32(1234);
  const tasks = [];
  for (let index = 0; index < 80; index += 1) {
    const base = BASE_TITLES[index % BASE_TITLES.length] ?? 'Task';
    const dueDate = random() < 0.3 ? null : pick(random, DATES);
    const startDate = random() < 0.5 ? null : pick(random, dueDate === null ? DATES : DATES.filter((candidate) => candidate <= dueDate));
    const task = await createTaskViaCore(db, {
      workspaceId: ws,
      actorId: fx.actorId,
      listId: fx.listId,
      title: index < BASE_TITLES.length ? base : `${base} ${String(index)}`,
      statusId: pick(random, statusIds),
      priority: pick(random, PRIORITIES),
      taskType: pick(random, TYPES),
      assigneeActorId: pick(random, [null, null, fx.actorId, fx.agentActorId]),
      startDate,
      dueDate,
      estimateMinutes: random() < 0.3 ? null : pick(random, ESTIMATES),
    });
    tasks.push(task);
    const own = [...new Set(sample(random, tagIds, 3))];
    if (random() < 0.7) for (const [position, tagId] of own.entries()) await tagItem(db, { workspaceId: ws, itemId: task.id, tagId, position });
    if (random() < 0.6) await setFieldValue(db, { workspaceId: ws, itemId: task.id, fieldId: dropdown.field.id, fieldType: 'dropdown', optionId: pick(random, optionIds) });
    if (random() < 0.6) await setFieldValue(db, { workspaceId: ws, itemId: task.id, fieldId: number.field.id, fieldType: 'number', valueNumber: String(pick(random, NUMBERS)) });
    if (random() < 0.6) await setFieldValue(db, { workspaceId: ws, itemId: task.id, fieldId: date.field.id, fieldType: 'date', valueDate: pick(random, DATES) });
    if (random() < 0.6) await setFieldValue(db, { workspaceId: ws, itemId: task.id, fieldId: text.field.id, fieldType: 'text', valueText: `${pick(random, BASE_TITLES)}${random() < 0.5 ? ' ' + String(index) : ''}` });
    if (random() < 0.5) await setFieldValue(db, { workspaceId: ws, itemId: task.id, fieldId: inactive.field.id, fieldType: 'text', valueText: 'hidden value' });
  }

  const blockerFor = async (title: string, statusId: string) => createTaskViaCore(db, { workspaceId: ws, actorId: fx.actorId, listId: fx.listId, title, statusId });
  const open = await blockerFor('Open blocker', fx.statusIds.active);
  const closed = await blockerFor('Closed blocker', fx.statusIds.closed);
  const archived = await blockerFor('Blocker archived', fx.statusIds.active);
  const deleted = await blockerFor('Deleted blocker', fx.statusIds.active);
  const link = (fromItemId: string, toItemId: string, kind: 'blocks' | 'related') =>
    createLink(db, { workspaceId: ws, fromItemId, toItemId, kind, category: 'manual', authorActorId: fx.actorId });
  for (const [index, task] of tasks.entries()) {
    if (index % 7 === 0) await link(open.id, task.id, 'blocks');
    if (index % 11 === 0) await link(closed.id, task.id, 'blocks');
    if (index % 13 === 0) await link(archived.id, task.id, 'blocks');
    if (index % 17 === 0) await link(deleted.id, task.id, 'blocks');
    if (index % 5 === 0 && index % 7 !== 0 && index % 11 !== 0 && index % 13 !== 0 && index % 17 !== 0) await link(open.id, task.id, 'related');
  }
  await archiveTask(db, archived.id);
  await deleteTask(db, deleted.id);

  const statusNames = new Map<string, string>(statusIds.map((id) => [id, id]));
  const all = (await readAll({ filters: { showClosed: true } }, 100)).flatMap((page) => page.items);
  everyTask = all.map((summary) => toUiSummary(summary, statusNames));
  titleNames = new Map(everyTask.map((task) => [task.id, task.title]));
}, 180_000);

afterAll(async () => {
  await testDb.dispose();
});

function allFields(): FilterFieldId[] {
  return [...FILTER_NATIVE_FIELDS, ...definitions.map((definition): FilterFieldId => `field:${definition.id}`)];
}

function valueFor(random: () => number, field: FilterFieldId, operator: FilterOperator): FilterValue {
  if (['overdue', 'empty', 'not-empty', 'yes', 'no'].includes(operator)) return null;
  const incomplete = random() < 0.08;
  const unknown = random() < 0.05 ? [UNKNOWN_ID] : [];
  const custom = definitions.find((definition) => `field:${definition.id}` === field);
  const kind = custom?.type;
  switch (field) {
    case 'status':
      return incomplete ? [] : [...new Set(sample(random, statusIds, 3)), ...unknown];
    case 'status-group':
      return incomplete ? [] : [...new Set(sample(random, GROUPS, 3))];
    case 'priority':
      return incomplete ? [] : [...new Set(sample(random, ['urgent', 'high', 'normal', 'none'], 3))];
    case 'type':
      return incomplete ? [] : [...new Set(sample(random, TYPES, 3))];
    case 'assignee':
      return incomplete ? [] : [...new Set(sample(random, [fx.actorId, fx.agentActorId], 2)), ...unknown];
    case 'tag':
      return incomplete ? [] : [...new Set(sample(random, tagIds, 3)), ...unknown];
    case 'due':
    case 'start':
      return incomplete ? null : pick(random, DATES);
    case 'estimate':
      return incomplete ? null : pick(random, NUMBERS);
    case 'title':
      if (incomplete) return '   ';
      return operator === 'equals' ? pick(random, [...BASE_TITLES, ...BASE_TITLES.map((title) => title.toUpperCase())]) : pick(random, NEEDLES);
    case 'blocked':
    default:
      if (kind === 'dropdown') return incomplete ? [] : [...new Set(sample(random, optionIds, 2)), ...unknown];
      if (kind === 'number') return incomplete ? null : pick(random, NUMBERS);
      if (kind === 'date') return incomplete ? null : pick(random, DATES);
      if (incomplete) return '';
      return operator === 'equals' ? pick(random, BASE_TITLES) : pick(random, NEEDLES);
  }
}

let nodeCounter = 0;

function generateGroup(random: () => number, depth: number): FilterGroup {
  nodeCounter += 1;
  const size = random() < 0.08 ? 0 : 1 + Math.floor(random() * 4);
  const children: FilterNode[] = [];
  for (let index = 0; index < size; index += 1) {
    if (depth < MAX_FILTER_DEPTH && random() < 0.3) {
      children.push(generateGroup(random, depth + 1));
      continue;
    }
    const field = pick(random, allFields());
    const operator = pick(random, filterOperators(field, definitions));
    nodeCounter += 1;
    const condition: FilterCondition = { kind: 'condition', id: `n${String(nodeCounter)}`, field, operator, value: valueFor(random, field, operator) };
    children.push(condition);
  }
  return { kind: 'group', id: `n${String(nodeCounter)}`, combinator: random() < 0.5 ? 'and' : 'or', children };
}

function conditionsOf(node: FilterNode): FilterCondition[] {
  return node.kind === 'condition' ? [node] : node.children.flatMap((child) => conditionsOf(child));
}

function nodesOf(node: FilterNode): number {
  return node.kind === 'condition' ? 1 : 1 + node.children.reduce((total, child) => total + nodesOf(child), 0);
}

function depthOf(node: FilterNode): number {
  return node.kind === 'condition' ? -1 : 1 + Math.max(-1, ...node.children.map((child) => depthOf(child)));
}

const used = { fields: new Set<string>(), operators: new Set<string>(), sizes: new Set<number>(), depth: 0 };

async function checkSeed(seed: number): Promise<void> {
  const random = mulberry32(seed);
  for (let round = 0; round < 100; round += 1) {
    let filter = generateGroup(random, 0);
    while (nodesOf(filter) > FILTER_NODES_MAX || JSON.stringify(filter).length > FILTER_JSON_MAX) filter = generateGroup(random, 0);
    for (const condition of conditionsOf(filter)) {
      used.fields.add(condition.field.startsWith('field:') ? 'field' : condition.field);
      used.operators.add(condition.operator);
    }
    used.depth = Math.max(used.depth, depthOf(filter));
    const expected = everyTask.filter((task) => matchesFilter(filter, task, TODAY, definitions)).map((task) => task.id);
    const pages = await readAll({ filters: { showClosed: true, filter }, today: TODAY }, 7);
    const got = pages.flatMap((page) => page.items.map((item) => item.id));
    used.sizes.add(expected.length);
    const where = `seed ${String(seed)}, filter ${String(round)}: ${JSON.stringify(filter)}`;
    const readable = (ids: string[]) => ids.map((id) => titleNames.get(id));
    expect(readable(got), where).toEqual(readable(expected));
    expect(pages.at(-1)?.total, where).toBe(expected.length);
    expect(pages[0]?.total, where).toBe(expected.length);
  }
}

describe('[core:filter-matches-client] the server returns what the matchesFilter of the interface returns', () => {
  it('[core:filter-matches-client] seed 1: 100 random filters, pages of 7 and equal totals', async () => {
    await checkSeed(1);
  }, 240_000);

  it('[core:filter-matches-client] seed 2: 100 random filters, pages of 7 and equal totals', async () => {
    await checkSeed(2);
  }, 240_000);

  it('[core:filter-matches-client] seed 3: 100 random filters, pages of 7 and equal totals', async () => {
    await checkSeed(3);
  }, 240_000);

  it('[core:filter-matches-client] the generator used every field and every operator, groups up to level 3, and the world has what the filters look for', () => {
    expect([...used.fields].sort()).toEqual([...FILTER_NATIVE_FIELDS, 'field'].sort());
    expect([...used.operators].sort()).toEqual([...FILTER_OPERATORS].sort());
    expect(used.depth).toBe(FILTER_MAX_DEPTH);
    expect(used.sizes.size).toBeGreaterThan(25);
    expect(used.sizes.has(0)).toBe(true);
    expect(Math.max(...used.sizes)).toBeGreaterThan(everyTask.length / 2);
    expect(everyTask.length).toBeGreaterThan(75);
    expect(new Set(everyTask.map((task) => task.status.group))).toEqual(new Set(['not-started', 'active', 'closed']));
    expect(everyTask.some((task) => task.blockedBy > 0)).toBe(true);
    expect(everyTask.some((task) => task.blockedBy === 0)).toBe(true);
    expect(everyTask.some((task) => task.priority === 'none')).toBe(true);
    expect(everyTask.some((task) => task.assignee === null)).toBe(true);
    expect(everyTask.some((task) => task.dueDate !== null && task.dueDate < TODAY)).toBe(true);
    expect(everyTask.some((task) => task.dueDate !== null && task.dueDate > TODAY)).toBe(true);
  });

  it('[core:filter-matches-client] the core depth and operator tables are those of the interface', () => {
    expect(FILTER_MAX_DEPTH).toBe(MAX_FILTER_DEPTH);
    for (const field of FILTER_NATIVE_FIELDS) expect(nativeFilterOperators(field), field).toEqual(filterOperators(field, definitions));
    for (const definition of definitions) {
      expect(fieldTypeOperators(definition.type), definition.name).toEqual(filterOperators(`field:${definition.id}`, definitions));
    }
  });
});
