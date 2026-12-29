import { PAGE_LIMIT_DEFAULT, PAGE_LIMIT_MAX } from '@physalis/contracts';
import { ZodError } from 'zod';
import { describe, expect, it } from 'vitest';
import { encodeCursor } from '../../../shared/domain/index.ts';
import { ActivityCursorKey } from '../../tasks/domain/cursor.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { normalizeSessionWritesInput, renameChanges, SESSION_WRITE_OPERATIONS, SessionWriteOperation, writeTargetRef } from './session-writes.ts';

const SESSION_ID = '019a0000-0000-7000-8000-000000001401';
const OTHER_SESSION_ID = '019a0000-0000-7000-8000-000000001402';
const ITEM_ID = '019a0000-0000-7000-8000-000000001201';
const STRUCTURE_ID = '019a0000-0000-7000-8000-000000001101';
const KEY = ActivityCursorKey.parse({ c: '2026-11-07T12:30:45.123456Z', id: ITEM_ID });

function failureOf(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should refuse the request');
}

describe('[core:session-writes] request for a session\'s writes', () => {
  it('[core:session-writes] with no cursor and no limit, it is the first page with the default size', () => {
    const query = normalizeSessionWritesInput(SESSION_ID, {});

    expect(query).toMatchObject({ sessionId: SESSION_ID, limit: PAGE_LIMIT_DEFAULT, after: null });
    expect(normalizeSessionWritesInput(SESSION_ID, { cursor: null }).after).toBeNull();
  });

  it('[core:session-writes] the limit goes from 1 to the maximum, and the session id must be a UUID', () => {
    expect(normalizeSessionWritesInput(SESSION_ID, { limit: PAGE_LIMIT_MAX }).limit).toBe(PAGE_LIMIT_MAX);
    expect(failureOf(() => normalizeSessionWritesInput(SESSION_ID, { limit: PAGE_LIMIT_MAX + 1 }))).toEqual({ kind: 'validation', issues: [{ path: ['limit'], code: 'too_big' }] });
    expect(failureOf(() => normalizeSessionWritesInput('session', {}))).toEqual({ kind: 'validation', issues: [{ path: ['sessionId'], code: 'invalid_format' }] });
  });

  it('[core:session-writes] the cursor is only valid for the writes of the same session', () => {
    const cursor = encodeCursor(normalizeSessionWritesInput(SESSION_ID, {}).queryHash, KEY);

    expect(normalizeSessionWritesInput(SESSION_ID, { cursor, limit: 3 }).after).toEqual(KEY);
    expect(failureOf(() => normalizeSessionWritesInput(OTHER_SESSION_ID, { cursor }))).toEqual({
      kind: 'validation',
      issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }],
    });
    expect(failureOf(() => normalizeSessionWritesInput(SESSION_ID, { cursor: 'garbage' }))).toEqual({
      kind: 'validation',
      issues: [{ path: ['cursor'], code: 'invalid_cursor' }],
    });
  });

  it('[core:session-writes] only the agent write operations already implemented count: opening, ending and extending the session do not', () => {
    expect([...SESSION_WRITE_OPERATIONS]).toEqual([
      'create_space',
      'create_folder',
      'create_list',
      'create_task',
      'update_task',
      'add_comment',
      'create_doc',
      'append_to_doc',
      'edit_doc',
      'create_tag',
      'add_tag',
      'remove_tag',
      'set_field_value',
      'create_checklist',
      'add_checklist_item',
      'update_checklist_item',
      'set_task_parent',
      'add_link',
      'remove_link',
      'set_recurrence',
      'add_reminder',
      'remove_reminder',
      'rename_space',
      'rename_folder',
      'rename_list',
      'rename_doc',
      'add_attachment',
      'remove_attachment',
      'archive_doc',
      'delete_doc',
      'restore_doc',
      'restore_doc_from_trash',
      'move_folder',
      'move_list',
      'move_doc',
      'reorder_space',
    ]);
  });

  it('[core:session-writes] every operation of the list has a target (the content, link, recurrence, reminder and rename writes too), and nothing outside it counts', () => {
    const task = { kind: 'task', id: ITEM_ID };
    for (const operation of ['add_tag', 'remove_tag', 'set_field_value', 'create_checklist', 'add_checklist_item', 'update_checklist_item', 'set_task_parent', 'add_link', 'remove_link', 'set_recurrence', 'add_reminder', 'remove_reminder', 'add_attachment', 'remove_attachment'] as const) {
      expect(writeTargetRef(operation, ITEM_ID, {}), operation).toEqual(task);
      expect(() => writeTargetRef(operation, null, {}), operation).toThrow(ZodError);
    }
    expect(writeTargetRef('create_tag', null, { id: STRUCTURE_ID, name: 'urgent', color: 'gray' })).toEqual({ kind: 'tag', id: STRUCTURE_ID });
    expect(() => writeTargetRef('create_tag', null, { name: 'no id' })).toThrow(ZodError);
    expect(writeTargetRef('rename_space', null, { id: STRUCTURE_ID, name: 'Home' })).toEqual({ kind: 'space', id: STRUCTURE_ID });
    expect(writeTargetRef('rename_folder', null, { id: STRUCTURE_ID, name: 'Construction' })).toEqual({ kind: 'folder', id: STRUCTURE_ID });
    expect(writeTargetRef('rename_list', null, { id: STRUCTURE_ID, name: 'Shopping' })).toEqual({ kind: 'list', id: STRUCTURE_ID });
    expect(writeTargetRef('rename_doc', ITEM_ID, { title: 'Notes' })).toEqual({ kind: 'doc', id: ITEM_ID });
    expect(writeTargetRef('add_attachment', ITEM_ID, {}, 'doc')).toEqual({ kind: 'doc', id: ITEM_ID });
    expect(writeTargetRef('remove_attachment', ITEM_ID, {}, 'doc')).toEqual({ kind: 'doc', id: ITEM_ID });
    for (const operation of ['add_link', 'remove_link'] as const) {
      expect(writeTargetRef(operation, ITEM_ID, {}, 'doc'), operation).toEqual({ kind: 'doc', id: ITEM_ID });
      expect(writeTargetRef(operation, ITEM_ID, {}, 'task'), operation).toEqual(task);
      expect(() => writeTargetRef(operation, null, {}, 'doc'), operation).toThrow(ZodError);
    }
    expect(() => writeTargetRef('rename_space', null, { name: 'no id' })).toThrow(ZodError);
    expect(() => writeTargetRef('rename_doc', null, { title: 'Notes' })).toThrow(ZodError);
    expect(SessionWriteOperation.safeParse('rename').success).toBe(false);
    expect(SessionWriteOperation.safeParse('propose_plan').success).toBe(false);
  });

  it('[core:session-writes] a rename shows as the one title change, from the name before to the name after; the other operations have none', () => {
    expect(renameChanges('rename_space', { id: STRUCTURE_ID, name: 'Home' }, { id: STRUCTURE_ID, name: 'Lar' })).toEqual([{ field: 'title', from: 'Home', to: 'Lar' }]);
    expect(renameChanges('rename_folder', { id: STRUCTURE_ID, name: 'A' }, { id: STRUCTURE_ID, name: 'B' })).toEqual([{ field: 'title', from: 'A', to: 'B' }]);
    expect(renameChanges('rename_list', { id: STRUCTURE_ID, name: 'A' }, { id: STRUCTURE_ID, name: 'B' })).toEqual([{ field: 'title', from: 'A', to: 'B' }]);
    expect(renameChanges('rename_doc', { title: 'Notes' }, { title: 'Minutes' })).toEqual([{ field: 'title', from: 'Notes', to: 'Minutes' }]);
    expect(renameChanges('add_link', {}, {})).toEqual([]);
    expect(renameChanges('update_task', { title: 'a' }, { title: 'b' })).toEqual([]);
    expect(() => renameChanges('rename_doc', {}, {})).toThrow(ZodError);
  });
});

describe('[core:session-writes] target of a write', () => {
  it('[core:session-writes] created space, folder and list come from the id in the state after, and the activity has no item', () => {
    expect(writeTargetRef('create_space', null, { id: STRUCTURE_ID, name: 'Home' })).toEqual({ kind: 'space', id: STRUCTURE_ID });
    expect(writeTargetRef('create_folder', null, { id: STRUCTURE_ID, name: 'Construction', spaceId: ITEM_ID })).toEqual({ kind: 'folder', id: STRUCTURE_ID });
    expect(writeTargetRef('create_list', null, { id: STRUCTURE_ID, name: 'Shopping', spaceId: ITEM_ID, folderId: null })).toEqual({ kind: 'list', id: STRUCTURE_ID });
  });

  it('[core:session-writes] creating and changing a task point to the activity item, and the state after does not matter', () => {
    expect(writeTargetRef('create_task', ITEM_ID, { id: STRUCTURE_ID })).toEqual({ kind: 'task', id: ITEM_ID });
    expect(writeTargetRef('update_task', ITEM_ID, { priority: 'high' })).toEqual({ kind: 'task', id: ITEM_ID });
    expect(writeTargetRef('add_comment', ITEM_ID, { commentId: STRUCTURE_ID })).toEqual({ kind: 'task', id: ITEM_ID });
  });

  it('[core:session-writes] creating, appending and editing a doc point to the activity item: the target is a doc', () => {
    expect(writeTargetRef('create_doc', ITEM_ID, { id: ITEM_ID, ref: 'DOC-1', title: 'Notes' })).toEqual({ kind: 'doc', id: ITEM_ID });
    expect(writeTargetRef('append_to_doc', ITEM_ID, { operationId: STRUCTURE_ID })).toEqual({ kind: 'doc', id: ITEM_ID });
    expect(writeTargetRef('edit_doc', ITEM_ID, { operationId: STRUCTURE_ID })).toEqual({ kind: 'doc', id: ITEM_ID });
    expect(() => writeTargetRef('create_doc', null, {})).toThrow(ZodError);
    expect(() => writeTargetRef('append_to_doc', null, {})).toThrow(ZodError);
    expect(() => writeTargetRef('edit_doc', null, {})).toThrow(ZodError);
    for (const operation of ['archive_doc', 'delete_doc', 'restore_doc', 'restore_doc_from_trash'] as const) {
      expect(writeTargetRef(operation, ITEM_ID, { id: ITEM_ID, ref: 'DOC-1' })).toEqual({ kind: 'doc', id: ITEM_ID });
      expect(() => writeTargetRef(operation, null, {})).toThrow(ZodError);
    }
  });

  it('[core:session-writes] an activity outside the format throws ZodError: a structure without an id in the state after, a task without an item', () => {
    expect(() => writeTargetRef('create_space', null, { name: 'no id' })).toThrow(ZodError);
    expect(() => writeTargetRef('create_folder', null, null)).toThrow(ZodError);
    expect(() => writeTargetRef('create_list', null, { id: 'not-a-uuid' })).toThrow(ZodError);
    expect(() => writeTargetRef('create_task', null, {})).toThrow(ZodError);
    expect(() => writeTargetRef('update_task', null, {})).toThrow(ZodError);
    expect(() => writeTargetRef('add_comment', null, {})).toThrow(ZodError);
  });
});
