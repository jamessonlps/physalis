import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { weekStartOf } from '../../api/mappers/my-work-week';
import { taskId } from './seed/seed';
import { buildTrashMutations } from './trash';
import { listPage, myWork } from './selectors/lists';
import { searchTasks } from './selectors/search';
import { DEFAULT_VIEW } from '../list-defaults';
import * as store from './engine/store';
import { daysLeftOf, isExpired, trashItemsOf, type TrashedRecord } from './trash-sim';
import * as trashStore from './trash-store';

const PARENT = taskId(108);
const SUBTASKS = [taskId(109), taskId(110), taskId(111)];
const DAY = 24 * 60 * 60 * 1000;

function task(n: number) {
  const record = store.getState().tasks[taskId(n)];
  if (!record) throw new Error(`TASK-${String(n)} absent`);
  return record;
}

function items() {
  return trashItemsOf(store.getState(), trashStore.getTrashed());
}

function advance(days: number) {
  store.tick(new Date(Date.parse(store.getState().now) + days * DAY));
}

beforeEach(() => {
  store.resetState();
  trashStore.resetTrash();
});

afterEach(() => {
  trashStore.resetTrash();
});

describe('[web:trash-mock] delete', () => {
  it('[web:trash-mock] the task and its subtasks leave the screens together, with the same instant and the revision raised', () => {
    const before = task(108).revision;
    const result = trashStore.deleteTask(PARENT, before);

    expect(result.ok && result.deleted.map((item) => item.id)).toEqual([PARENT, ...SUBTASKS].sort());
    expect(result.ok && result.deleted.find((item) => item.id === PARENT)?.revision).toBe(before + 1);
    expect(result.ok && result.deletedAt).toBe(store.getState().now);
    for (const id of [PARENT, ...SUBTASKS]) expect(store.getState().tasks[id], id).toBeUndefined();
    const page = listPage(store.getState(), 'backend', DEFAULT_VIEW, 100);
    expect(page.tasks.map((item) => item.ref)).not.toContain('TASK-108');
    expect(searchTasks(store.getState(), 'diverging revision').hits.map((hit) => hit.task.ref)).not.toContain('TASK-109');
    const work = myWork(store.getState(), weekStartOf(store.getState().today));
    expect([...work.overdue.tasks, ...work.week.tasks, ...work.done.tasks].map((item) => item.task.ref)).not.toContain('TASK-110');
    expect(items().map((item) => [item.located.task.ref, item.subtaskCount])).toEqual([['TASK-108', 3]]);
    expect(trashStore.getTrashed().every((entry) => entry.deletedAt === store.getState().now)).toBe(true);
  });

  it('[web:trash-mock] the revision the screen saw counts: another revision is a conflict and nothing is deleted; a task that does not exist is not-found', () => {
    expect(trashStore.deleteTask(PARENT, task(108).revision + 5)).toEqual({ ok: false, reason: 'conflict' });
    expect(trashStore.deleteTask('does-not-exist', 1)).toEqual({ ok: false, reason: 'not-found' });
    expect(store.getState().tasks[PARENT]).toBeDefined();
    expect(items()).toEqual([]);
    expect(trashStore.deleteTask(PARENT, task(108).revision).ok).toBe(true);
    expect(trashStore.deleteTask(PARENT, 2)).toEqual({ ok: false, reason: 'not-found' });
  });

  it('[web:trash-mock] a deleted subtask alone shows in "Trash" and the parent stays; "Trash" goes from the most recent deletion to the oldest', () => {
    trashStore.deleteTask(SUBTASKS[0] ?? '', task(109).revision);
    expect(store.getState().tasks[PARENT]).toBeDefined();
    advance(1);
    trashStore.deleteTask(taskId(123), task(123).revision);

    expect(items().map((item) => item.located.task.ref)).toEqual(['TASK-123', 'TASK-109']);
    expect(items().map((item) => item.subtaskCount)).toEqual([2, 0]);
  });
});

describe('[web:trash-mock] restore', () => {
  it('[web:trash-mock] the deleted task and its subtasks come back together, with the revision raised again, and "Trash" empties', () => {
    trashStore.deleteTask(PARENT, task(108).revision);
    const deletedRevision = trashStore.getTrashed().find((entry) => entry.task.id === PARENT)?.task.revision ?? 0;

    const result = trashStore.restoreFromTrash(PARENT);

    expect(result.ok && result.restored.map((item) => item.ref).sort()).toEqual(['TASK-108', 'TASK-109', 'TASK-110', 'TASK-111']);
    expect(task(108).revision).toBe(deletedRevision + 1);
    expect(task(109).parentId).toBe(PARENT);
    expect(items()).toEqual([]);
    expect(listPage(store.getState(), 'backend', DEFAULT_VIEW, 100).tasks.map((item) => item.ref)).toContain('TASK-108');
  });

  it('[web:trash-mock] a deleted subtask whose parent is in "Trash" only comes back with it (parent-in-trash); after the parent comes back, the one deleted earlier comes back on its own', () => {
    trashStore.deleteTask(SUBTASKS[0] ?? '', task(109).revision);
    advance(1);
    trashStore.deleteTask(PARENT, task(108).revision);

    expect(trashStore.restoreFromTrash(SUBTASKS[1] ?? '')).toEqual({ ok: false, reason: 'parent-in-trash' });
    const parent = trashStore.restoreFromTrash(PARENT);
    expect(parent.ok && parent.restored.map((item) => item.ref).sort()).toEqual(['TASK-108', 'TASK-110', 'TASK-111']);
    expect(items().map((item) => item.located.task.ref)).toEqual(['TASK-109']);
    expect(trashStore.restoreFromTrash(SUBTASKS[0] ?? '').ok).toBe(true);
    expect(task(109).parentId).toBe(PARENT);
  });

  it('[web:trash-mock] not-in-trash: an active task gives not-in-trash, an id that never existed gives not-found, and a source list that vanished gives list-gone', () => {
    expect(trashStore.restoreFromTrash(PARENT)).toEqual({ ok: false, reason: 'not-in-trash' });
    expect(trashStore.restoreFromTrash('does-not-exist')).toEqual({ ok: false, reason: 'not-found' });

    trashStore.deleteTask(PARENT, task(108).revision);
    store.mutate((state) => ({ ...state, lists: state.lists.filter((list) => list.id !== 'backend') }));
    expect(trashStore.restoreFromTrash(PARENT)).toEqual({ ok: false, reason: 'list-gone' });
    expect(items().map((item) => item.located.task.ref)).toEqual(['TASK-108']);
  });

  it('[web:trash-mock] if the task\'s status left the list, it comes back to the list\'s first "not started" (or the first one)', () => {
    trashStore.deleteTask(taskId(110), task(110).revision);
    store.mutate((state) => ({
      ...state,
      lists: state.lists.map((list) => (list.id === 'backend' ? { ...list, statuses: list.statuses.filter((status) => status.id !== 'backend:in-progress') } : list)),
    }));

    trashStore.restoreFromTrash(taskId(110));

    const list = store.getState().lists.find((item) => item.id === 'backend');
    const expected = list?.statuses.find((status) => status.group === 'not-started')?.id;
    expect(expected).toBeDefined();
    expect(task(110).statusId).toBe(expected);
  });
});

describe('[web:trash-mock] permanent deletion and the 30 days', () => {
  it('[web:trash-mock] deletes the task and its subtasks from "Trash", takes their comments, checklists and links, and there is no way back', () => {
    store.mutate((state) => ({
      ...state,
      comments: [...state.comments, { id: 'c-1', taskId: PARENT, authorId: state.currentActorId, at: state.now, bodyMd: 'x', editedAt: null, sessionId: null }],
      links: [...state.links, { id: 'lk-1', type: 'related', fromId: PARENT, toId: taskId(107) }],
    }));
    trashStore.deleteTask(PARENT, task(108).revision);

    const result = trashStore.purgeFromTrash(PARENT);

    expect(result.ok && result.purged.map((item) => item.ref).sort()).toEqual(['TASK-108', 'TASK-109', 'TASK-110', 'TASK-111']);
    expect(items()).toEqual([]);
    expect(trashStore.getTrashed()).toEqual([]);
    expect(store.getState().comments.some((comment) => comment.taskId === PARENT)).toBe(false);
    expect(store.getState().links.some((link) => link.fromId === PARENT || link.toId === PARENT)).toBe(false);
    expect(trashStore.restoreFromTrash(PARENT)).toEqual({ ok: false, reason: 'not-found' });
    expect(trashStore.purgeFromTrash(PARENT)).toEqual({ ok: false, reason: 'not-found' });
  });

  it('[web:trash-mock] permanently deleting an active task gives not-in-trash, and an unknown id gives not-found', () => {
    expect(trashStore.purgeFromTrash(PARENT)).toEqual({ ok: false, reason: 'not-in-trash' });
    expect(trashStore.purgeFromTrash('does-not-exist')).toEqual({ ok: false, reason: 'not-found' });
    expect(store.getState().tasks[PARENT]).toBeDefined();
  });

  it('[web:trash-mock] the days left for the permanent deletion, rounded up, from 30 down to 0; after 30 days the task leaves "Trash" and does not come back', () => {
    trashStore.deleteTask(PARENT, task(108).revision);
    expect(items()[0]?.daysLeft).toBe(30);
    advance(10.5);
    expect(items()[0]?.daysLeft).toBe(20);
    advance(19);
    expect(items()[0]?.daysLeft).toBe(1);
    advance(0.4);
    expect(items()[0]?.daysLeft).toBe(1);
    advance(0.2);
    expect(items()).toEqual([]);
    expect(trashStore.restoreFromTrash(PARENT)).toEqual({ ok: false, reason: 'not-in-trash' });
    expect(trashStore.getTrashed()).toEqual([]);
    expect(store.getState().tasks[PARENT]).toBeUndefined();
  });

  it('[web:trash-mock] the day count and the due date, over an entry', () => {
    const entry: TrashedRecord = { task: task(108), deletedAt: '2026-11-01T12:00:00.000Z', deletedBy: 'u' };
    expect(daysLeftOf(entry, '2026-11-01T12:00:00.000Z')).toBe(30);
    expect(daysLeftOf(entry, '2026-12-01T11:59:59.000Z')).toBe(1);
    expect(daysLeftOf(entry, '2026-12-01T12:00:00.000Z')).toBe(0);
    expect(daysLeftOf(entry, '2026-12-20T12:00:00.000Z')).toBe(0);
    expect(daysLeftOf(entry, '2026-10-20T12:00:00.000Z')).toBe(30);
    expect(isExpired(entry, '2026-12-01T11:59:59.000Z')).toBe(false);
    expect(isExpired(entry, '2026-12-01T12:00:00.000Z')).toBe(true);
  });

  it('[web:trash-mock] the purge takes the subtasks left behind (deleted at another instant) along with the overdue parent', () => {
    trashStore.deleteTask(SUBTASKS[0] ?? '', task(109).revision);
    advance(20);
    trashStore.deleteTask(PARENT, task(108).revision);
    advance(11);
    expect(items().map((item) => item.located.task.ref)).toEqual(['TASK-108']);
    expect(trashStore.purgeFromTrash(PARENT).ok).toBe(true);
    expect(trashStore.getTrashed()).toEqual([]);
  });
});

describe('[web:trash-mock] the three write methods, as the API does', () => {
  it('[web:trash-mock] deleting, restoring and permanently deleting return the same shapes as the API and change the state', async () => {
    const trash = buildTrashMutations();

    const deleted = await trash.delete(PARENT, task(108).revision);
    expect(deleted.ok && deleted.deleted).toHaveLength(4);
    expect(items()).toHaveLength(1);

    const restored = await trash.restore(PARENT);
    expect(restored.ok && restored.restored).toHaveLength(4);
    expect(items()).toEqual([]);

    await trash.delete(PARENT, task(108).revision);
    const purged = await trash.purge(PARENT);
    expect(purged.ok && purged.purged).toHaveLength(4);
    expect(await trash.restore(PARENT)).toEqual({ ok: false, reason: 'not-found' });
  });
});
