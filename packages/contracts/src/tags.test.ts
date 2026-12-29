import { describe, expect, it } from 'vitest';
import {
  ActivityEntry,
  CATEGORY_COLORS,
  CategoryColor,
  CreateTagInput,
  DOMAIN_RESOURCES,
  hasTagChanges,
  ListTagsOutput,
  ListTasksFilters,
  SetTaskTagsInput,
  SetTaskTagsResponse,
  Tag,
  TAG_IDS_MAX,
  TAG_NAME_MAX,
  TagName,
  TagUsage,
  TaskSearchResult,
  TaskSummary,
  TaskTagsOutput,
  UpdateTagFields,
  UpdateTagInput,
} from './index.ts';

const TAG_A = '019a0000-0000-7000-8000-000000004001';
const TAG_B = '019a0000-0000-7000-8000-000000004002';
const TASK = '019a0000-0000-7000-8000-000000002001';
const LIST = '019a0000-0000-7000-8000-000000001100';
const STATUS = '019a0000-0000-7000-8000-000000001201';
const ACTOR = '019a0000-0000-7000-8000-000000001002';

const SUMMARY_FIELDS = {
  id: TASK,
  ref: 'TASK-1',
  title: 'Task',
  listId: LIST,
  parentTaskId: null,
  statusId: STATUS,
  statusGroup: 'not_started',
  priority: null,
  taskType: 'task',
  startDate: null,
  dueDate: null,
  assigneeActorId: null,
  estimateMinutes: null,
  position: 'a0',
  revision: 1,
  updatedByActorId: ACTOR,
  updatedAt: '2026-11-06T12:00:00.000Z',
  subtasks: { total: 0, closed: 0 },
  checklist: { total: 0, closed: 0 },
  fields: {},
  blockedBy: 0,
  blocking: 0,
};
const SUMMARY = { ...SUMMARY_FIELDS, tags: [{ id: TAG_A, name: 'backend', color: 'blue' }] };

describe('tag contracts', () => {
  it('[contracts:tags] the name of 1 to 40 characters loses the leading and trailing spaces and cannot be empty or longer', () => {
    expect(TAG_NAME_MAX).toBe(40);
    expect(TagName.parse('  backend \n')).toBe('backend');
    expect(TagName.safeParse('   ').success).toBe(false);
    expect(TagName.safeParse('a'.repeat(TAG_NAME_MAX)).success).toBe(true);
    expect(TagName.safeParse('a'.repeat(TAG_NAME_MAX + 1)).success).toBe(false);
  });

  it('[contracts:tags] the color is a palette key, never hex', () => {
    expect(CATEGORY_COLORS).toHaveLength(10);
    for (const color of CATEGORY_COLORS) expect(CategoryColor.safeParse(color).success, color).toBe(true);
    expect(CategoryColor.safeParse('#ff0000').success).toBe(false);
    expect(CreateTagInput.parse({ name: ' ui ', color: 'teal', extra: 1 })).toEqual({ name: 'ui', color: 'teal' });
    expect(CreateTagInput.safeParse({ name: 'ui', color: 'magenta' }).success).toBe(false);
    expect(CreateTagInput.safeParse({ color: 'teal' }).success).toBe(false);
  });

  it('[contracts:tags] the tag and its usage carry id, name, color and, in the usage, how many tasks have it', () => {
    expect(Tag.parse({ id: TAG_A, name: 'backend', color: 'blue' })).toEqual({ id: TAG_A, name: 'backend', color: 'blue' });
    expect(TagUsage.safeParse({ id: TAG_A, name: 'backend', color: 'blue', taskCount: -1 }).success).toBe(false);
    expect(ListTagsOutput.parse({ items: [{ id: TAG_A, name: 'backend', color: 'blue', taskCount: 2 }] }).items[0]?.taskCount).toBe(2);
    expect(TaskTagsOutput.parse({ items: [{ id: TAG_B, name: 'ui', color: 'pink' }] }).items).toHaveLength(1);
  });

  it('[contracts:tags] the empty patch is refused: it needs the name, the color or both', () => {
    expect(UpdateTagInput.safeParse({}).success).toBe(false);
    expect(UpdateTagInput.safeParse({ name: undefined }).success).toBe(false);
    expect(UpdateTagInput.parse({ name: 'new' })).toEqual({ name: 'new' });
    expect(UpdateTagInput.parse({ color: 'red' })).toEqual({ color: 'red' });
    expect(UpdateTagInput.parse({ name: 'new', color: 'red' })).toEqual({ name: 'new', color: 'red' });
    expect(UpdateTagFields.safeParse({}).success).toBe(true);
    expect(hasTagChanges({})).toBe(false);
    expect(hasTagChanges({ color: 'red' })).toBe(true);
  });

  it('[contracts:tags] the tag set of the task goes up to 50 and the response stores the task and the set', () => {
    const ids = (count: number) => Array.from({ length: count }, (_, index) => `019a0000-0000-7000-8000-${String(index).padStart(12, '0')}`);
    expect(TAG_IDS_MAX).toBe(50);
    expect(SetTaskTagsInput.safeParse({ tagIds: ids(TAG_IDS_MAX) }).success).toBe(true);
    expect(SetTaskTagsInput.safeParse({ tagIds: ids(TAG_IDS_MAX + 1) }).success).toBe(false);
    expect(SetTaskTagsInput.safeParse({ tagIds: ['x'] }).success).toBe(false);
    expect(SetTaskTagsInput.parse({ tagIds: [] })).toEqual({ tagIds: [] });
    expect(SetTaskTagsResponse.parse({ id: TASK, ref: 'TASK-1', tagIds: [TAG_A] })).toEqual({ id: TASK, ref: 'TASK-1', tagIds: [TAG_A] });
  });

  it('[contracts:tags] tags is required in the summary and in the search, and the tag is a not_found resource', () => {
    expect(TaskSummary.parse(SUMMARY).tags).toEqual(SUMMARY.tags);
    expect(TaskSummary.safeParse(SUMMARY_FIELDS).success).toBe(false);
    const hit = { ...SUMMARY_FIELDS, score: 1, snippet: null };
    expect(TaskSearchResult.safeParse(hit).success).toBe(false);
    expect(TaskSearchResult.parse({ ...hit, tags: SUMMARY.tags }).tags).toEqual(SUMMARY.tags);
    expect(DOMAIN_RESOURCES).toContain('tag');
  });

  it('[contracts:tags] the tagIds filter of the list accepts up to 50 ids and the activity detail is the tag or null, never absent', () => {
    expect(ListTasksFilters.parse({ tagIds: [TAG_A] }).tagIds).toEqual([TAG_A]);
    expect(ListTasksFilters.safeParse({ tagIds: ['x'] }).success).toBe(false);
    expect(ListTasksFilters.safeParse({ tagIds: Array.from({ length: TAG_IDS_MAX + 1 }, () => TAG_A) }).success).toBe(false);
    const entry = {
      id: '019a0000-0000-7000-8000-000000005001',
      operation: 'add_tag',
      revision: null,
      createdAt: '2026-11-06T12:00:00.000Z',
      actor: { id: ACTOR, kind: 'user', name: 'Dev' },
      session: null,
      changes: [],
    };
    expect(ActivityEntry.parse({ ...entry, detail: { kind: 'tag', tagId: TAG_A, name: 'backend' } }).detail).toEqual({ kind: 'tag', tagId: TAG_A, name: 'backend' });
    expect(ActivityEntry.parse({ ...entry, detail: null }).detail).toBeNull();
    expect(ActivityEntry.safeParse(entry).success).toBe(false);
    expect(ActivityEntry.safeParse({ ...entry, detail: { kind: 'other', tagId: TAG_A, name: 'x' } }).success).toBe(false);
  });
});
