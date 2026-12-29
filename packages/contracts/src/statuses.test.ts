import { describe, expect, it } from 'vitest';
import {
  CreateStatusInput,
  DeleteStatusQuery,
  DeleteStatusResponse,
  findStatusTemplate,
  LOCALES,
  hasStatusChanges,
  HierarchyStatus,
  ListStatusesOutput,
  ReorderStatusInput,
  ReplaceStatusesInput,
  ReplaceStatusesResponse,
  STATUS_ERROR_CODES,
  STATUS_GROUPS,
  STATUS_NAME_MAX,
  STATUS_TEMPLATES,
  STATUS_TEMPLATES_BY_LOCALE,
  STATUSES_PER_LIST_MAX,
  StatusTemplate,
  UpdateStatusFields,
  UpdateStatusInput,
  type Locale,
} from './index.ts';

const STATUS = '019a0000-0000-7000-8000-000000001201';
const OTHER = '019a0000-0000-7000-8000-000000001202';
const LIST = '019a0000-0000-7000-8000-000000001100';

const codesOf = (result: { success: boolean; error?: { issues: readonly { path: readonly PropertyKey[]; code: string }[] } }) =>
  (result.error?.issues ?? []).map((issue) => ({ path: issue.path.join('.'), code: issue.code }));

describe('[contracts:valid-status-templates] templates and requests of the per-list statuses', () => {
  it('[contracts:valid-status-templates] each template passes the schema, has at least one not_started and one closed, unique names ignoring case, and fits the limit', () => {
    expect(STATUS_TEMPLATES.map((template) => template.id)).toEqual(['default', 'video', 'kanban']);
    for (const template of STATUS_TEMPLATES) {
      expect(StatusTemplate.parse(template)).toEqual(template);
      const groups = template.statuses.map((status) => status.group);
      expect(groups, template.id).toContain('not_started');
      expect(groups, template.id).toContain('closed');
      expect([...groups].sort((a, b) => STATUS_GROUPS.indexOf(a) - STATUS_GROUPS.indexOf(b)), template.id).toEqual(groups);
      const names = template.statuses.map((status) => status.name.normalize('NFC').toLowerCase());
      expect(new Set(names).size, template.id).toBe(names.length);
      expect(template.statuses.length).toBeLessThanOrEqual(STATUSES_PER_LIST_MAX);
    }
  });

  it('[contracts:valid-status-templates] the "Default" are the three of every new list, in gray, blue and green; the others are the ones from the design', () => {
    expect(findStatusTemplate('default')?.statuses).toEqual([
      { name: 'To do', color: 'gray', group: 'not_started' },
      { name: 'In progress', color: 'blue', group: 'active' },
      { name: 'Done', color: 'green', group: 'closed' },
    ]);
    expect(findStatusTemplate('video')?.statuses.map((status) => `${status.group}:${status.name}`)).toEqual([
      'not_started:Idea',
      'active:Script',
      'active:Recording',
      'active:Editing',
      'active:Review',
      'active:Scheduled',
      'closed:Published',
    ]);
    expect(findStatusTemplate('kanban')?.statuses.map((status) => `${status.group}:${status.name}`)).toEqual([
      'not_started:Backlog',
      'not_started:To do',
      'active:In progress',
      'active:In review',
      'closed:Done',
    ]);
    expect(findStatusTemplate('does-not-exist')).toBeUndefined();
  });

  it('[contracts:valid-status-templates] the hierarchy status only accepts a palette color, and the listing carries the usage', () => {
    const status = { id: STATUS, name: 'Script', color: 'purple', group: 'active', isDefault: false };
    expect(HierarchyStatus.parse(status)).toEqual(status);
    expect(codesOf(HierarchyStatus.safeParse({ ...status, color: '#94a3b8' }))).toEqual([{ path: 'color', code: 'invalid_value' }]);
    expect(ListStatusesOutput.parse({ items: [{ ...status, taskCount: 2, archivedCount: 1 }] }).items[0]?.archivedCount).toBe(1);
    expect(codesOf(ListStatusesOutput.safeParse({ items: [{ ...status, taskCount: -1, archivedCount: 0 }] }))).toEqual([{ path: 'items.0.taskCount', code: 'too_small' }]);
  });

  it('[contracts:valid-status-templates] create and edit: name trimmed from 1 to 50, palette color, known group; an empty PATCH is refused', () => {
    expect(CreateStatusInput.parse({ name: '  Script ', color: 'purple', group: 'active' })).toEqual({ name: 'Script', color: 'purple', group: 'active' });
    expect(codesOf(CreateStatusInput.safeParse({ name: ' ', color: 'purple', group: 'active' }))).toEqual([{ path: 'name', code: 'too_small' }]);
    expect(codesOf(CreateStatusInput.safeParse({ name: 'a'.repeat(STATUS_NAME_MAX + 1), color: 'purple', group: 'active' }))).toEqual([{ path: 'name', code: 'too_big' }]);
    expect(codesOf(CreateStatusInput.safeParse({ name: 'a', color: '#fff', group: 'done' }))).toEqual([
      { path: 'color', code: 'invalid_value' },
      { path: 'group', code: 'invalid_value' },
    ]);
    expect(UpdateStatusFields.parse({})).toEqual({});
    expect(UpdateStatusInput.safeParse({}).success).toBe(false);
    expect(UpdateStatusInput.parse({ group: 'closed' })).toEqual({ group: 'closed' });
    expect([hasStatusChanges({}), hasStatusChanges({ name: 'a' }), hasStatusChanges({ color: 'red' }), hasStatusChanges({ group: 'active' })]).toEqual([false, true, true, true]);
  });

  it('[contracts:valid-status-templates] reorder, delete and replace: nullable neighbors, optional target and the source by template or by list', () => {
    expect(ReorderStatusInput.parse({ beforeStatusId: null, afterStatusId: STATUS })).toEqual({ beforeStatusId: null, afterStatusId: STATUS });
    expect(codesOf(ReorderStatusInput.safeParse({ beforeStatusId: null }))).toEqual([{ path: 'afterStatusId', code: 'invalid_type' }]);
    expect(DeleteStatusQuery.parse({})).toEqual({});
    expect(DeleteStatusQuery.parse({ targetStatusId: OTHER })).toEqual({ targetStatusId: OTHER });
    expect(DeleteStatusResponse.parse({ id: STATUS, movedCount: 0 })).toEqual({ id: STATUS, movedCount: 0 });
    expect(ReplaceStatusesInput.parse({ source: { kind: 'template', templateId: 'video' } }).source).toEqual({ kind: 'template', templateId: 'video' });
    expect(ReplaceStatusesInput.parse({ source: { kind: 'list', listId: LIST } }).source).toEqual({ kind: 'list', listId: LIST });
    expect(ReplaceStatusesInput.safeParse({ source: { kind: 'template', templateId: 'any' } }).success).toBe(true);
    expect(ReplaceStatusesInput.safeParse({ source: { kind: 'space', id: LIST } }).success).toBe(false);
    expect(ReplaceStatusesResponse.parse({ items: [], movedCount: 3 }).movedCount).toBe(3);
  });

  it('[contracts:valid-status-templates] the error codes are stable', () => {
    expect(Object.values(STATUS_ERROR_CODES).sort()).toEqual([
      'destination_is_source',
      'destination_required',
      'empty_changes',
      'last_in_group',
      'name_taken',
      'same_list',
      'status_limit',
      'status_mapping',
      'status_outside_list',
      'unknown_template',
    ]);
  });
});

describe('[contracts:status-templates-locale] the templates per language', () => {
  const shapeOf = (locale: Locale) =>
    STATUS_TEMPLATES_BY_LOCALE[locale].map((template) => ({ id: template.id, statuses: template.statuses.map(({ color, group }) => ({ color, group })) }));

  it('[contracts:status-templates-locale] both languages have the same ids, colors, groups and order', () => {
    expect(LOCALES.map(shapeOf)).toEqual(LOCALES.map(() => shapeOf('en')));
    expect(STATUS_TEMPLATES_BY_LOCALE.en).toBe(STATUS_TEMPLATES);
  });

  it('[contracts:status-templates-locale] no name repeats inside a template, and each template passes the schema', () => {
    for (const locale of LOCALES) {
      for (const template of STATUS_TEMPLATES_BY_LOCALE[locale]) {
        expect(StatusTemplate.parse(template)).toEqual(template);
        const names = template.statuses.map((status) => status.name.normalize('NFC').toLowerCase());
        expect(new Set(names).size, `${locale}:${template.id}`).toBe(names.length);
      }
    }
  });

  it('[contracts:status-templates-locale] the English names', () => {
    expect(STATUS_TEMPLATES_BY_LOCALE.en.map((template) => [template.name, template.statuses.map((status) => status.name)])).toEqual([
      ['Default', ['To do', 'In progress', 'Done']],
      ['Video content', ['Idea', 'Script', 'Recording', 'Editing', 'Review', 'Scheduled', 'Published']],
      ['Kanban', ['Backlog', 'To do', 'In progress', 'In review', 'Done']],
    ]);
    expect(findStatusTemplate('video', 'en')?.name).toBe('Video content');
    expect(findStatusTemplate('video')?.name).toBe('Video content');
  });
});
