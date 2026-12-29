import { it, expect, describe } from 'vitest';
import { ListTrashOutput, HierarchyOutput } from '@physalis/contracts';
import type { TrashedTaskItem, TrashItem } from '@physalis/ui';

import { actorDirectory } from './actors';
import { hierarchyIndex } from './hierarchy';
import type { TaskContext } from './tasks';
import { toTrashItems, trashLocation, toTrashPages } from './trash';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SPACE = id(1);
const FOLDER = id(2);
const LIST = id(10);
const GONE_LIST = id(19);
const TODO = id(20);
const DONE = id(21);
const ME = id(30);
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

function trashed(n: number, overrides: Record<string, unknown> = {}, taskOverrides: Record<string, unknown> = {}) {
  return {
    kind: 'task',
    task: summary(n, taskOverrides),
    deletedAt: '2026-11-15T09:30:00.000Z',
    deletedByActorId: ME,
    purgeAt: '2026-12-15T09:30:00.000Z',
    daysLeft: 24,
    origin: { listId: LIST, listName: 'Renovation', folderName: 'Construction', spaceName: 'Home', available: true },
    subtaskCount: 0,
    ...overrides,
  };
}

function tasksOf(items: readonly TrashItem[]): TrashedTaskItem[] {
  return items.map((item) => {
    if (item.kind !== 'task') throw new Error('expected a task');
    return item;
  });
}

const output = (items: unknown[], nextCursor: string | null = null, total = items.length) => ListTrashOutput.parse({ items, nextCursor, total });

describe('[web-api:trash-items] the trash list', () => {
  it('[web-api:trash-items] the item carries the location through the origin, the statuses through the hierarchy, who deleted it through the actors directory and the subtasks that went along', () => {
    const items = tasksOf(
      toTrashItems(
        output([
          trashed(1, { subtaskCount: 2, daysLeft: 3 }, { subtasks: { total: 0, closed: 0 } }),
          trashed(2, { deletedByActorId: CODEX, origin: { listId: GONE_LIST, listName: 'Old', folderName: null, spaceName: 'Home', available: false }, daysLeft: 0 }, { listId: GONE_LIST, statusId: TODO, statusGroup: 'not_started' }),
          trashed(3, { deletedByActorId: id(99) }),
        ]).items,
        CONTEXT,
      ),
    );

    expect(items.map((item) => [item.located.task.ref, item.located.location, item.located.task.status.name, item.subtaskCount, item.daysLeft, item.deletedAt])).toEqual([
      ['TASK-1', 'Home › Construction › Renovation', 'Done', 2, 3, '2026-11-15T09:30:00.000Z'],
      ['TASK-2', 'Home › Old', 'Not started', 0, 0, '2026-11-15T09:30:00.000Z'],
      ['TASK-3', 'Home › Construction › Renovation', 'Done', 0, 24, '2026-11-15T09:30:00.000Z'],
    ]);
    expect(items[0]?.located.statuses.map((status) => status.name)).toEqual(['To do', 'Done']);
    expect(items[1]?.located.statuses).toEqual([]);
    expect(items[0]?.located.task.subtasks).toEqual({ total: 2, closed: 0 });
    expect(items[0]?.deletedBy).toEqual({ id: ME, name: 'John Doe', kind: 'human', isCurrentUser: true });
    expect(items[1]?.deletedBy).toEqual({ id: CODEX, name: 'Codex', kind: 'agent' });
    expect(items[2]?.deletedBy).toEqual({ id: id(99), name: 'Unknown actor', kind: 'human' });
    expect(toTrashItems([], CONTEXT)).toEqual([]);
  });

  it('[web-api:trash-items] the location joins space, folder and list, without the folder when the list is straight in the space', () => {
    const withFolder = output([trashed(1)]).items[0]?.origin;
    const withoutFolder = output([trashed(1, { origin: { listId: LIST, listName: 'Renovation', folderName: null, spaceName: 'Home', available: true } })]).items[0]?.origin;
    if (withFolder === undefined || withoutFolder === undefined) throw new Error('absent source');
    expect(trashLocation(withFolder)).toBe('Home › Construction › Renovation');
    expect(trashLocation(withoutFolder)).toBe('Home › Renovation');
  });

  it('[web-api:trash-items] the joined pages show each task only once (the first one counts)', () => {
    const first = output([trashed(1), trashed(2)], 'p2', 3);
    const second = output([trashed(2, { daysLeft: 1 }), trashed(3)], null, 3);

    const items = tasksOf(toTrashPages([first, second], CONTEXT));

    expect(items.map((item) => [item.located.task.ref, item.daysLeft])).toEqual([
      ['TASK-1', 24],
      ['TASK-2', 24],
      ['TASK-3', 24],
    ]);
    expect(toTrashPages([], CONTEXT)).toEqual([]);
  });
});

describe('the trash location uses the presenter path', () => {
  it('[web-api:activity-presenter] the location joins the names the trash brings and skips the folder that did not come', () => {
    const origin = (folderName: string | null) =>
      output([trashed(1, { origin: { listId: LIST, listName: 'Renovation', folderName, spaceName: 'Home', available: false } })]).items[0]?.origin;
    const [withFolder, bare] = [origin('Construction'), origin(null)];
    if (withFolder === undefined || bare === undefined) throw new Error('absent source');

    expect(trashLocation(withFolder)).toBe('Home › Construction › Renovation');
    expect(trashLocation(bare)).toBe('Home › Renovation');
  });
});

const DOC = id(200);

function trashedDoc(overrides: Record<string, unknown> = {}) {
  return {
    kind: 'doc',
    doc: { id: DOC, ref: 'DOC-4', title: 'Renovation plan' },
    deletedAt: '2026-11-16T09:30:00.000Z',
    deletedByActorId: CODEX,
    purgeAt: '2026-12-16T09:30:00.000Z',
    daysLeft: 25,
    origin: { location: { kind: 'folder', id: FOLDER }, spaceName: 'Home', folderName: 'Construction', listName: null, available: true },
    archived: true,
    ...overrides,
  };
}

describe('[web-api:doc-archive-trash-client] the trash union', () => {
  it('[web-api:doc-archive-trash-client] a doc of the trash becomes the doc row: the ref as the id, the title, the path without the missing list, who deleted it and whether it comes back archived', () => {
    const items = toTrashItems(output([trashedDoc(), trashed(1)]).items, CONTEXT);

    expect(items[0]).toEqual({
      kind: 'doc',
      id: 'DOC-4',
      title: 'Renovation plan',
      location: 'Home › Construction',
      deletedAt: '2026-11-16T09:30:00.000Z',
      deletedBy: { id: CODEX, name: 'Codex', kind: 'agent' },
      daysLeft: 25,
      archived: true,
    });
    expect(items.map((item) => item.kind)).toEqual(['doc', 'task']);
    const inList = toTrashItems(output([trashedDoc({ origin: { location: { kind: 'list', id: LIST }, spaceName: 'Home', folderName: null, listName: 'Renovation', available: false } })]).items, CONTEXT);
    expect(inList[0]).toMatchObject({ kind: 'doc', location: 'Home › Renovation' });
  });

  it('[web-api:doc-archive-trash-client] the joined pages show each doc only once, by its id, beside the tasks', () => {
    const first = output([trashedDoc(), trashed(1)], 'p2', 3);
    const second = output([trashedDoc({ daysLeft: 2 }), trashed(2)], null, 3);

    const items = toTrashPages([first, second], CONTEXT);

    expect(items.map((item) => [item.kind, item.kind === 'doc' ? item.id : item.located.task.ref, item.daysLeft])).toEqual([
      ['doc', 'DOC-4', 25],
      ['task', 'TASK-1', 24],
      ['task', 'TASK-2', 24],
    ]);
  });
});
