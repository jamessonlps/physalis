import { describe, expect, it } from 'vitest';
import {
  ActorId,
  FieldId,
  HierarchyOutput,
  ListTasksOutput,
  StatusId,
  TagId,
  TaskId,
  TaskSummary as ApiTaskSummary,
} from '@physalis/contracts';
import type { TagUsage } from '@physalis/ui';
import { QueryClient } from '@tanstack/react-query';

import { queryKeys } from '../query-keys/index';
import { tagKeys } from '../query-keys/tag';
import { applyOptimisticTaskPatch, patchPages, patchTaskSummary, replaceTaskInPages } from './patch-pages';
import type { ListPages } from './reorder';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const SPACE = '00000000-0000-4000-8000-0000000000a1';
const LIST = '00000000-0000-4000-8000-0000000000c1';
const TODO = StatusId.parse('00000000-0000-4000-8000-0000000000d1');
const DOING = StatusId.parse('00000000-0000-4000-8000-0000000000d2');
const GONE_STATUS = StatusId.parse('00000000-0000-4000-8000-0000000000d9');
const ME = ActorId.parse('00000000-0000-4000-8000-0000000000f1');
const ANA = ActorId.parse('00000000-0000-4000-8000-0000000000f3');
const TASK_A = TaskId.parse('00000000-0000-4000-8000-000000000301');
const TASK_B = TaskId.parse('00000000-0000-4000-8000-000000000302');
const GONE_TASK = TaskId.parse('00000000-0000-4000-8000-0000000003ff');
const TAG_A = TagId.parse('00000000-0000-4000-8000-000000000a01');
const TAG_B = TagId.parse('00000000-0000-4000-8000-000000000a02');
const FIELD_A = FieldId.parse('00000000-0000-4000-8000-000000000b01');
const FIELD_B = FieldId.parse('00000000-0000-4000-8000-000000000b02');

const HIERARCHY = HierarchyOutput.parse({
  spaces: [
    {
      id: SPACE,
      name: 'Personal',
      folders: [],
      lists: [
        {
          id: LIST,
          name: 'Home',
          openCount: 2,
          statuses: [
            { id: TODO, name: 'To do', color: 'gray', group: 'not_started', isDefault: true },
            { id: DOING, name: 'In progress', color: 'blue', group: 'active', isDefault: true },
          ],
          docs: [],
        },
      ],
      docs: [],
    },
  ],
});

const TAG_CATALOG: TagUsage[] = [
  { id: TAG_A, name: 'Home', color: 'blue', taskCount: 1 },
  { id: TAG_B, name: 'Work', color: 'green', taskCount: 2 },
  { id: 'not-a-uuid', name: 'Invalid', color: 'gray', taskCount: 0 },
];

function summary(id: string, overrides: Partial<ApiTaskSummary> = {}): ApiTaskSummary {
  return ApiTaskSummary.parse({
    id,
    ref: `TASK-${String(Number(id.slice(-3)) - 300)}`,
    title: `Task ${id.slice(-3)}`,
    listId: LIST,
    parentTaskId: null,
    statusId: TODO,
    statusGroup: 'not_started',
    priority: 'normal',
    taskType: 'task',
    startDate: null,
    dueDate: null,
    assigneeActorId: ME,
    estimateMinutes: 30,
    position: 'a0',
    revision: 3,
    updatedByActorId: ME,
    updatedAt: '2026-11-08T13:00:00.000Z',
    subtasks: { total: 0, closed: 0 },
    tags: [{ id: TAG_A, name: 'Home', color: 'blue' }],
    checklist: { total: 0, closed: 0 },
    fields: { [FIELD_A]: 'low' },
    blockedBy: 0,
    blocking: 0,
    ...overrides,
  });
}

function listPages(itemsPage1: ApiTaskSummary[], itemsPage2: ApiTaskSummary[] = []): ListPages {
  return {
    pages: [
      ListTasksOutput.parse({ items: itemsPage1, nextCursor: itemsPage2.length > 0 ? 'c1' : null, total: itemsPage1.length + itemsPage2.length }),
      ...(itemsPage2.length > 0 ? [ListTasksOutput.parse({ items: itemsPage2, nextCursor: null, total: itemsPage1.length + itemsPage2.length })] : []),
    ],
    pageParams: itemsPage2.length > 0 ? [null, 'c1'] : [null],
  };
}

describe('patchTaskSummary', () => {
  it('updates core fields, priority, type, dates, estimate, assignee, tags and custom fields', () => {
    const base = summary(TASK_A);
    const updated = patchTaskSummary(
      base,
      {
        title: 'Brand new title',
        statusId: DOING,
        priority: 'high',
        type: 'bug',
        startDate: '2026-11-10',
        dueDate: '2026-11-20',
        estimateMinutes: 90,
        assigneeId: ANA,
        tagIds: [TAG_B],
        fields: { [FIELD_A]: null, [FIELD_B]: 42 },
      },
      { tags: TAG_CATALOG, statuses: HIERARCHY.spaces[0]?.lists[0]?.statuses },
    );

    expect(updated).toMatchObject({
      title: 'Brand new title',
      statusId: DOING,
      statusGroup: 'active',
      priority: 'high',
      taskType: 'bug',
      startDate: '2026-11-10',
      dueDate: '2026-11-20',
      estimateMinutes: 90,
      assigneeActorId: ANA,
      tags: [{ id: TAG_B, name: 'Work', color: 'green' }],
      fields: { [FIELD_B]: 42 },
    });
  });

  it('clears priority with none and assignee with null', () => {
    const base = summary(TASK_A);
    const cleared = patchTaskSummary(base, { priority: 'none', assigneeId: null });

    expect(cleared.priority).toBeNull();
    expect(cleared.assigneeActorId).toBeNull();
  });

  it('ignores unknown status, unknown or invalid tag, invalid actor id, invalid field id and missing context', () => {
    const base = summary(TASK_A);

    const noContext = patchTaskSummary(base, { statusId: DOING, tagIds: [TAG_B] });
    expect(noContext.statusId).toBe(TODO);
    expect(noContext.tags).toEqual(base.tags);

    const invalidRefs = patchTaskSummary(
      base,
      {
        statusId: GONE_STATUS,
        assigneeId: 'not-a-uuid',
        tagIds: ['missing-tag'],
        fields: { 'not-a-uuid': 'x' },
      },
      { tags: TAG_CATALOG, statuses: HIERARCHY.spaces[0]?.lists[0]?.statuses },
    );
    expect(invalidRefs).toEqual(base);

    const invalidTagInCatalog = patchTaskSummary(base, { tagIds: ['not-a-uuid'] }, { tags: TAG_CATALOG });
    expect(invalidTagInCatalog.tags).toEqual(base.tags);
  });
});

describe('patchPages and replaceTaskInPages', () => {
  it('patches the target task across multiple pages and leaves cursors and other tasks intact', () => {
    const original = listPages([summary(TASK_A)], [summary(TASK_B)]);
    const next = patchPages(original, TASK_B, { priority: 'urgent' });

    expect(next).not.toBeNull();
    expect(next?.data.pages[0]?.items[0]?.priority).toBe('normal');
    expect(next?.data.pages[1]?.items[0]?.priority).toBe('urgent');
    expect(next?.data.pages[0]?.nextCursor).toBe('c1');
    expect(next?.previous.id).toBe(TASK_B);
    expect(patchPages(original, GONE_TASK, { title: 'x' })).toBeNull();
  });

  it('replaces only the matching task when restoring and keeps data untouched if task is gone', () => {
    const a = summary(TASK_A);
    const b = summary(TASK_B);
    const modified = listPages([summary(TASK_A, { priority: 'urgent' }), summary(TASK_B, { title: 'Another' })]);

    const restored = replaceTaskInPages(modified, TASK_A, a);
    expect(restored.pages[0]?.items[0]).toEqual(a);
    expect(restored.pages[0]?.items[1]?.title).toBe('Another');
    expect(replaceTaskInPages(modified, GONE_TASK, b)).toBe(modified);
  });
});

describe('applyOptimisticTaskPatch', () => {
  it('updates all cached views containing the task, skips empty or unrelated queries, and restores on rollback', () => {
    const queryClient = new QueryClient();
    const keyBoard = queryKeys.listTasks(WS, LIST, { sort: 'manual', limit: 100 });
    const keyList = queryKeys.listTasks(WS, LIST, { sort: 'manual', limit: 50 });
    const keyOther = queryKeys.listTasks(WS, LIST, { sort: 'due', limit: 50 });
    const keyEmpty = queryKeys.listTasks(WS, LIST, { sort: 'priority', limit: 50 });

    queryClient.setQueryData(tagKeys.all(WS), TAG_CATALOG);
    queryClient.setQueryData(queryKeys.hierarchy(WS), HIERARCHY);
    queryClient.setQueryData(keyBoard, listPages([summary(TASK_A), summary(TASK_B)]));
    queryClient.setQueryData(keyList, listPages([summary(TASK_A)]));
    queryClient.setQueryData(keyOther, listPages([summary(TASK_B)]));
    queryClient.getQueryCache().build(queryClient, { queryKey: keyEmpty });

    const restore = applyOptimisticTaskPatch(queryClient, WS, TASK_A, { priority: 'high', tagIds: [TAG_B] });

    expect(queryClient.getQueryData<ListPages>(keyBoard)?.pages[0]?.items[0]).toMatchObject({
      priority: 'high',
      tags: [{ id: TAG_B, name: 'Work', color: 'green' }],
    });
    expect(queryClient.getQueryData<ListPages>(keyList)?.pages[0]?.items[0]?.priority).toBe('high');
    expect(queryClient.getQueryData<ListPages>(keyOther)?.pages[0]?.items[0]?.priority).toBe('normal');
    expect(queryClient.getQueryData(keyEmpty)).toBeUndefined();

    queryClient.setQueryData<ListPages>(keyBoard, (data) =>
      data ? replaceTaskInPages(data, TASK_B, summary(TASK_B, { title: 'Edited' })) : data,
    );
    queryClient.removeQueries({ queryKey: keyList });

    restore();

    const boardAfter = queryClient.getQueryData<ListPages>(keyBoard);
    expect(boardAfter?.pages[0]?.items[0]).toMatchObject({ priority: 'normal', tags: [{ id: TAG_A, name: 'Home', color: 'blue' }] });
    expect(boardAfter?.pages[0]?.items[1]?.title).toBe('Edited');
    expect(queryClient.getQueryData(keyList)).toBeUndefined();
  });

  it('returns a no-op rollback when the task is not cached', () => {
    const queryClient = new QueryClient();
    const restore = applyOptimisticTaskPatch(queryClient, WS, GONE_TASK, { title: 'x' });
    expect(() => {
      restore();
    }).not.toThrow();
  });

  it('patches non-status/non-tag fields when hierarchy and tags are not cached', () => {
    const queryClient = new QueryClient();
    const keyBoard = queryKeys.listTasks(WS, LIST, { sort: 'manual', limit: 100 });
    queryClient.setQueryData(keyBoard, listPages([summary(TASK_A)]));
    const restore = applyOptimisticTaskPatch(queryClient, WS, TASK_A, { priority: 'urgent' });
    expect(queryClient.getQueryData<ListPages>(keyBoard)?.pages[0]?.items[0]?.priority).toBe('urgent');
    restore();
    expect(queryClient.getQueryData<ListPages>(keyBoard)?.pages[0]?.items[0]?.priority).toBe('normal');
  });
});
