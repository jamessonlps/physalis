import { ActivityId, type SessionWrite } from '@physalis/contracts';
import { forceLocale } from '@physalis/i18n/testing';
import { describe, expect, it } from 'vitest';

import type { ApiClient } from '../core/client';
import type { ApiErrorKind } from '../core/errors';

forceLocale('en');
const activity = await import('./activity');
const { fromToText } = await import('./paths');
const sessionWrites = await import('./session-writes');
const { ApiError } = await import('../core/errors');
const { NEW_DOC_TITLE } = await import('../endpoints/docs');
const { setParent } = await import('../endpoints/organize');

const WORKSPACE_ID = '0b7a3f1e-3c1d-4f7a-9a52-1c2d3e4f5a6b';
const TASK_ID = '1b7a3f1e-3c1d-4f7a-9a52-1c2d3e4f5a6b';
const PARENT_ID = '2b7a3f1e-3c1d-4f7a-9a52-1c2d3e4f5a6b';

const baseWrite = (overrides: Partial<SessionWrite>): SessionWrite => ({
  id: ActivityId.parse('3b7a3f1e-3c1d-4f7a-9a52-1c2d3e4f5a6b'),
  createdAt: '2026-10-27T12:00:00.000Z',
  operation: 'rename_list',
  target: { kind: 'list', id: TASK_ID, ref: null, name: 'Work', spaceId: null, folderId: null, listId: null },
  changes: [],
  move: null,
  ...overrides,
});

const failingClient = (error: Error): ApiClient => ({
  read: () => Promise.reject(error),
  write: () => Promise.reject(error),
});

describe('[i18n:activity-en] activity, paths, session writes and HTTP errors in English', () => {
  it('[i18n:activity-en] field labels and change phrases drop Portuguese articles', () => {
    expect(activity.UNKNOWN_ACTOR_NAME).toBe('Unknown actor');
    expect(activity.REMOVED_STATUS_NAME).toBe('removed status');
    expect(activity.EMPTY_VALUE).toBe('empty');
    expect(activity.fieldLabel('priority')).toBe('priority');
    expect(activity.fieldLabel('statusId')).toBe('status');
    expect(activity.fieldLabel('dueDate')).toBe('due date');
    expect(activity.fieldChangeAction('priority', 'change')).toBe('changed priority');
    expect(activity.fieldChangeAction('statusId', 'undo_session')).toBe('undid the period change to status');
    expect(activity.fieldChangeAction('dueDate', 'undo_bulk')).toBe('undid the bulk change to due date');
    expect(activity.fieldChangeAction('descriptionMd', 'change')).toBe('edited the description');
    expect(activity.fieldChangeAction('descriptionMd', 'undo_session')).toBe('restored the description');
    expect(
      activity.changeSummary([
        { label: 'status', from: 'To do', to: 'In progress' },
        { label: 'description', from: null, to: null },
      ]),
    ).toBe('status from To do to In progress and description');
  });

  it('[i18n:activity-en] operation, link, doc lifecycle, recurrence and checklist phrases', () => {
    expect(activity.CREATED_TASK_ACTION).toBe('created the task');
    expect(activity.MOVED_TASK_ACTION).toBe('moved the task to another list');
    expect(activity.nextOccurrenceDetail('TASK-2', '2026-10-27')).toBe('TASK-2, due Oct 27, 2026');
    expect(activity.tagAction(true)).toBe('added tag');
    expect(activity.tagAction(false)).toBe('removed tag');
    expect(activity.customFieldAction('Size')).toBe('changed field Size');
    expect(activity.linkAction('blocked_by')).toBe('now waits on');
    expect(activity.linkAction('blocks')).toBe('now blocks');
    expect(activity.linkAction('related')).toBe('linked to');
    expect(activity.docLifecycleAction('delete_doc')).toBe('moved the doc to Trash');
    expect(activity.docLifecycleAction('restore_doc_from_trash')).toBe('restored the doc from Trash');
    expect(activity.docLifecycleAction('purge_doc')).toBe('permanently deleted the doc');
    expect(activity.recurrenceChange(null)).toEqual({ action: 'stopped repeating the task', from: null, to: null });
    expect(activity.recurrenceChange({ rule: { kind: 'daily' }, from: 'due' }).action).toBe('started repeating the task');
    expect(activity.CHECKLIST_ACTIONS.addItem('QA')).toBe('added an item to checklist QA');
    expect(activity.CHECKLIST_ACTIONS.editItem('QA')).toBe('edited an item in checklist QA');
    expect(activity.CHECKLIST_ACTIONS.toggleItem('QA', true)).toBe('completed an item in checklist QA');
    expect(activity.CHECKLIST_ACTIONS.toggleItem('QA', false)).toBe('reopened an item in checklist QA');
    expect(activity.CHECKLIST_ACTIONS.deleteItem('QA')).toBe('deleted an item from checklist QA');
    expect(activity.CHECKLIST_ACTIONS.reorder('QA')).toBe('reordered items in checklist QA');
  });

  it('[i18n:activity-en] paths, work-period writes and untitled doc', () => {
    expect(fromToText(['Home', 'Renovations'], ['Work'])).toBe('From Home › Renovations to Work');
    expect(sessionWrites.WRITE_LABEL.add_tag).toBe('tag added');
    expect(sessionWrites.WRITE_LABEL.restore_doc).toBe('from Archived');
    expect(sessionWrites.WRITE_LABEL.restore_doc_from_trash).toBe('from Trash');
    expect(sessionWrites.WRITE_LABEL.reorder_space).toBe('new position among spaces');
    const labels = Object.values(sessionWrites.WRITE_LABEL).filter((value): value is string => value !== null);
    expect(labels.filter((label) => /[áàâãéêíóôõúç]/i.test(label))).toEqual([]);
    expect(
      sessionWrites.renamePhrase(
        baseWrite({ changes: [{ field: 'title', from: 'Old', to: 'New' }] }),
      ),
    ).toBe('from "Old" to "New"');
    expect(
      sessionWrites.movePhrase(
        baseWrite({ operation: 'move_list', move: { from: ['Home', 'Projects'], to: ['Work'] } }),
      ),
    ).toBe('from Home › Projects');
    expect(sessionWrites.movePhrase(baseWrite({ operation: 'move_list', move: { from: [], to: ['Work'] } }))).toBeNull();
    expect(NEW_DOC_TITLE).toBe('Untitled');
  });

  it('[i18n:activity-en] HTTP client error messages and organize refusals', async () => {
    const kinds: readonly [ApiErrorKind, string][] = [
      ['unauthenticated', "Your session isn't valid."],
      ['forbidden', "You don't have permission for this request."],
      ['not-found', "The item doesn't exist or isn't in this workspace."],
      ['conflict', 'This request conflicts with the current state.'],
      ['validation', 'This request has invalid fields.'],
      ['rate-limited', 'Too many requests in a row.'],
      ['rejected', 'The API rejected the request.'],
      ['unavailable', "The API didn't respond."],
      ['invalid-response', "The API response doesn't match the contract."],
    ];
    for (const [kind, expected] of kinds) {
      const error = new ApiError({ kind, status: 400, traceId: null });
      expect(error.message).toBe(expected);
    }

    const change = { task: { id: TASK_ID, ref: 'TASK-1' }, parent: { id: PARENT_ID, ref: 'TASK-2' }, expectedRevision: 1 };
    const revisionConflict = new ApiError({ kind: 'conflict', status: 409, reason: 'revision', traceId: null });
    expect(await setParent(failingClient(revisionConflict), WORKSPACE_ID, change)).toEqual({
      ok: false,
      reason: 'conflict',
      message: 'TASK-1 changed while you were choosing. Open the task and try again.',
    });
    const selfError = new ApiError({
      kind: 'validation',
      status: 422,
      traceId: null,
      issues: [{ path: ['parentTaskId'], code: 'parent_is_self' }],
    });
    expect(await setParent(failingClient(selfError), WORKSPACE_ID, change)).toEqual({
      ok: false,
      reason: 'invalid',
      message: "A task can't be its own parent.",
    });
    const notFound = new ApiError({ kind: 'not-found', status: 404, traceId: null });
    expect(await setParent(failingClient(notFound), WORKSPACE_ID, change)).toEqual({
      ok: false,
      reason: 'not-found',
      message: "The task no longer exists.",
    });
    const liveTaskClient: ApiClient = {
      read: (request) => {
        const parsed = request.schema.safeParse({
          id: TASK_ID,
          workspaceId: WORKSPACE_ID,
          ref: 'TASK-1',
          title: 'Task',
          descriptionMd: '',
          listId: PARENT_ID,
          parentTaskId: null,
          statusId: PARENT_ID,
          taskType: 'task',
          priority: null,
          startDate: null,
          dueDate: null,
          assigneeActorId: null,
          estimateMinutes: null,
          position: 'a1',
          revision: 1,
          authorActorId: PARENT_ID,
          updatedByActorId: PARENT_ID,
          createdAt: '2026-11-06T12:00:00.000Z',
          updatedAt: '2026-11-06T12:00:00.000Z',
          archivedAt: null,
        });
        if (!parsed.success) return Promise.reject(new Error('unexpected schema'));
        return Promise.resolve(parsed.data);
      },
      write: () => Promise.reject(notFound),
    };
    expect(await setParent(liveTaskClient, WORKSPACE_ID, change)).toEqual({
      ok: false,
      reason: 'not-found',
      message: "The parent task no longer exists.",
    });
  });
});
