import { it, expect, describe } from 'vitest';
import { ListTaskActivityOutput, ListArchivedTasksOutput, HierarchyOutput } from '@physalis/contracts';

import { actorDirectory } from './actors';
import { toArchivedItems, toArchivedPages, undoRestoreItems } from './archive';
import { hierarchyIndex } from './hierarchy';
import { toActivityEntries, type TaskContext } from './tasks';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SPACE = id(1);
const FOLDER = id(2);
const LIST = id(10);
const GONE_LIST = id(19);
const TODO = id(20);
const DONE = id(21);
const ME = id(30);
const ANA = id(31);
const CODEX = id(32);

const HIERARCHY = HierarchyOutput.parse({
  spaces: [
    {
      id: SPACE,
      name: 'Home',
      folders: [
        {
          id: FOLDER,
          name: 'Construction',
          folders: [],
          lists: [
            {
              id: LIST,
              name: 'Renovation',
              openCount: 0,
              statuses: [
                { id: TODO, name: 'To do', color: 'gray', group: 'not_started', isDefault: true },
                { id: DONE, name: 'Done', color: 'green', group: 'closed', isDefault: true },
              ],
              docs: [],
            },
          ],
          docs: [],
        },
      ],
      lists: [],
      docs: [],
    },
  ],
});
const ACTORS = [
  { id: ME, kind: 'user', name: 'John Doe' },
  { id: ANA, kind: 'user', name: 'Ana' },
  { id: CODEX, kind: 'agent', name: 'Codex' },
] as const;
const CONTEXT: TaskContext = { index: hierarchyIndex(HIERARCHY), actors: actorDirectory(ACTORS, ME) };

function summary(n: number, overrides: Record<string, unknown> = {}) {
  return {
    id: id(100 + n),
    ref: `TASK-${String(n)}`,
    title: `Task ${String(n)}`,
    listId: LIST,
    parentTaskId: null,
    statusId: DONE,
    statusGroup: 'closed',
    priority: null,
    taskType: 'task',
    startDate: null,
    dueDate: null,
    assigneeActorId: null,
    estimateMinutes: null,
    position: 'a0',
    revision: 3,
    updatedByActorId: ME,
    updatedAt: '2026-11-09T10:00:00.000Z',
    subtasks: { total: 0, closed: 0 },
    tags: [],
    checklist: { total: 0, closed: 0 },
    fields: {},
    blockedBy: 0,
    blocking: 0,
    ...overrides,
  };
}

describe('[web-api:archived-items] the archived list', () => {
  const output = (items: unknown[], nextCursor: string | null = null, total = items.length) => ListArchivedTasksOutput.parse({ items, nextCursor, total });

  it('[web-api:archived-items] the item carries the location and the statuses through the hierarchy, who archived it through the actors directory and the subtasks archived with it', () => {
    const items = toArchivedItems(
      output([
        { task: summary(1, { subtasks: { total: 0, closed: 0 } }), archivedAt: '2026-11-15T09:30:00.000Z', archivedByActorId: ME, subtaskCount: 2 },
        { task: summary(2, { listId: GONE_LIST, statusId: TODO, statusGroup: 'not_started' }), archivedAt: '2026-11-14T09:30:00.000Z', archivedByActorId: CODEX, subtaskCount: 0 },
        { task: summary(3), archivedAt: '2026-11-13T09:30:00.000Z', archivedByActorId: id(99), subtaskCount: 1 },
      ]),
      CONTEXT,
    );

    expect(items.map((item) => [item.located.task.ref, item.located.location, item.located.task.status.name, item.subtaskCount, item.archivedAt])).toEqual([
      ['TASK-1', 'Home › Construction › Renovation', 'Done', 2, '2026-11-15T09:30:00.000Z'],
      ['TASK-2', '', 'Not started', 0, '2026-11-14T09:30:00.000Z'],
      ['TASK-3', 'Home › Construction › Renovation', 'Done', 1, '2026-11-13T09:30:00.000Z'],
    ]);
    expect(items[0]?.located.statuses.map((status) => status.name)).toEqual(['To do', 'Done']);
    expect(items[1]?.located.statuses).toEqual([]);
    expect(items[0]?.located.task.subtasks).toEqual({ total: 2, closed: 0 });
    expect(items[2]?.located.task.subtasks).toEqual({ total: 1, closed: 0 });
    expect(items[0]?.archivedBy).toEqual({ id: ME, name: 'John Doe', kind: 'human', isCurrentUser: true });
    expect(items[1]?.archivedBy).toEqual({ id: CODEX, name: 'Codex', kind: 'agent' });
    expect(items[2]?.archivedBy).toEqual({ id: id(99), name: 'Unknown actor', kind: 'human' });
    expect(toArchivedItems(output([]), CONTEXT)).toEqual([]);
  });
});

describe('[web-api:archive-activity] task activity', () => {
  const entry = (entryId: string, operation: string, actor: (typeof ACTORS)[number], at: string, extra: Record<string, unknown> = {}) => ({
    id: entryId,
    operation,
    revision: 2,
    createdAt: at,
    actor,
    session: null,
    changes: [],
    detail: null,
    ...extra,
  });

  it('[web-api:archive-activity] archive_task becomes "archived the task" and restore_task becomes "restored the task", from the most recent to the oldest, without "from" or "to"', () => {
    const entries = toActivityEntries(
      ListTaskActivityOutput.parse({
        items: [
          entry(id(201), 'create_task', ACTORS[0], '2026-11-01T10:00:00.000Z'),
          entry(id(202), 'archive_task', ACTORS[1], '2026-11-02T10:00:00.000Z'),
          entry(id(203), 'restore_task', ACTORS[0], '2026-11-03T10:00:00.000Z'),
          entry(id(204), 'update_task', ACTORS[0], '2026-11-04T10:00:00.000Z', { changes: [{ field: 'title', from: 'Old', to: 'New' }] }),
        ],
        nextCursor: null,
      }).items,
      CONTEXT.index.get(LIST)?.statuses ?? [],
      CONTEXT.actors,
      ME,
    );

    expect(entries.map(({ action, from, to }) => [action, from, to])).toEqual([
      ['changed title', 'Old', 'New'],
      ['restored the task', null, null],
      ['archived the task', null, null],
      ['created the task', null, null],
    ]);
    expect(entries[2]?.actor).toEqual({ id: ANA, name: 'Ana', kind: 'human' });
    expect(entries[1]?.actor).toMatchObject({ isCurrentUser: true });
    expect(entries[2]?.at).toBe('2026-11-02T10:00:00.000Z');
  });
});

describe('[web-api:archived-pagination] pages of the archived list', () => {
  const entry = (n: number, at = '2026-11-15T09:30:00.000Z') => ({ task: summary(n), archivedAt: at, archivedByActorId: ME, subtaskCount: 0 });
  const page = (items: unknown[], nextCursor: string | null, total: number) => ListArchivedTasksOutput.parse({ items, nextCursor, total });

  it('[web-api:archived-pagination] the pages become one list, in the API order, with the total of the most recent page', () => {
    const data = toArchivedPages([page([entry(1), entry(2)], 'c2', 5), page([entry(3)], null, 4)], CONTEXT);

    expect(data.items.map((item) => item.located.task.ref)).toEqual(['TASK-1', 'TASK-2', 'TASK-3']);
    expect(data.total).toBe(4);
  });

  it('[web-api:archived-pagination] a task that a write shifted to the next page appears only once; without pages, nothing and a zero total', () => {
    const data = toArchivedPages([page([entry(1), entry(2)], 'c2', 3), page([entry(2), entry(3)], null, 3)], CONTEXT);

    expect(data.items.map((item) => item.located.task.ref)).toEqual(['TASK-1', 'TASK-2', 'TASK-3']);
    expect(toArchivedPages([], CONTEXT)).toEqual({ items: [], total: 0 });
  });
});

describe('[web-api:undo-restore] archive again what was restored', () => {
  const restored = [
    { id: id(101), ref: 'TASK-1', revision: 5 },
    { id: id(102), ref: 'TASK-2', revision: 7 },
    { id: id(103), ref: 'TASK-3', revision: 6 },
  ];

  it('[web-api:undo-restore] returns only the requested tasks, with the revision that the restore gave each one (the subtasks are archived again together with the parent)', () => {
    expect(undoRestoreItems([id(101)], restored)).toEqual([{ id: id(101), revision: 5 }]);
    expect(undoRestoreItems([id(103), id(101)], restored)).toEqual([
      { id: id(103), revision: 6 },
      { id: id(101), revision: 5 },
    ]);
  });

  it('[web-api:undo-restore] a requested task that the restore did not return is left out', () => {
    expect(undoRestoreItems([id(999)], restored)).toEqual([]);
    expect(undoRestoreItems([], restored)).toEqual([]);
  });
});
