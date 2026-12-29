import { forceLocale } from '@physalis/i18n/testing';
import type { Recurrence, ReminderTrigger } from '@physalis/ui';
import { beforeAll, describe, expect, test } from 'vitest';

forceLocale('en');

const { m, parseRich } = await import('@physalis/i18n');
const ui = await import('@physalis/ui');
const presenters = await import('../api/presenters/tasks');
const reminderTexts = await import('../api/presenters/reminders');
const { uploadErrorText } = await import('../api/workflows/attachment-uploads');
const failures = await import('./task-panel/failure-texts');
const { CAPTURE_LIST_GONE } = await import('../api/presenters/quick-capture');
const { ApiError } = await import('../api/core/errors');
const { unusedItemId } = await import('../api/workflows/checklists');
const actions = await import('./use-task-actions');

const AT: ReminderTrigger = { kind: 'before-due', daysBefore: 1, time: '09:00' };
const recurrence = (rule: Recurrence['rule']): Recurrence => ({ rule, from: 'due' });

describe('[i18n:tasks-en] task texts in English', () => {
  beforeAll(() => {
    expect(m.tasks.task).toBe('Task');
  });

  test('[i18n:tasks-en] counts of 0, 1 and 2 use the English plural', () => {
    expect([0, 1, 2].map((entries) => m.tasks.entriesNewestFirst({ entries }))).toEqual([
      '0 entries, newest first',
      '1 entry, newest first',
      '2 entries, newest first',
    ]);
    expect([0, 1, 2].map((count) => m.tasks.suggestedSubtasks({ count }))).toEqual([
      'suggested 0 subtasks',
      'suggested 1 subtask',
      'suggested 2 subtasks',
    ]);
    expect([0, 1, 2].map((total) => m.tasks.checkedOfItems({ closed: 0, total }))).toEqual([
      '0 of 0 items checked',
      '0 of 1 item checked',
      '0 of 2 items checked',
    ]);
    expect(m.tasks.deleteChecklistDescription({ count: 1 })).toMatch(/^The item in this checklist is removed/);
    expect(m.tasks.deleteChecklistDescription({ count: 2 })).toMatch(/^The 2 items in this checklist are removed/);
  });

  test('[i18n:tasks-en] the sentence about blocked tasks changes with the count and keeps the ref mark', () => {
    expect(m.tasks.closeBlocking({ count: 1 })).toContain('1 open task. Closing it lets that task move on.');
    expect(m.tasks.closeBlocking({ count: 2 })).toContain('2 open tasks. Closing it lets those tasks move on.');
    expect(parseRich(m.tasks.closeBlocking({ count: 2 }))[0]).toMatchObject({ kind: 'mark', name: 'ref' });
    expect(m.tasks.waitingOn({ list: 'TASK-1', count: 1 })).toContain('when that task is done');
    expect(m.tasks.waitingOn({ list: 'TASK-1 and TASK-2', count: 2 })).toContain('when those tasks are done');
  });

  test('[i18n:tasks-en] the recurrence reads alone and in the middle of a sentence', () => {
    expect(ui.describeRecurrence(recurrence({ kind: 'daily' }))).toBe('Every day');
    expect(ui.describeRecurrence(recurrence({ kind: 'monthly' }))).toBe('Every month');
    expect(ui.describeRecurrence(recurrence({ kind: 'every-n-days', interval: 1 }))).toBe('Every day');
    expect(ui.describeRecurrence(recurrence({ kind: 'every-n-days', interval: 3 }))).toBe('Every 3 days');
    expect(ui.describeRecurrence(recurrence({ kind: 'weekly', weekdays: [] }))).toBe('Every week');
    const weekly = ui.describeRecurrence(recurrence({ kind: 'weekly', weekdays: [3, 1] }));
    expect(weekly).toBe('Every week: Mon, Wed');
    expect(ui.lowerFirst(weekly)).toBe('every week: Mon, Wed');
  });

  test('[i18n:tasks-en] the reminder rule writes the time the English way and lower-cases in a sentence', () => {
    expect(ui.describeReminderTrigger(AT)).toBe('1 day before the due date, at 9:00 AM');
    expect(ui.describeReminderTrigger({ ...AT, daysBefore: 0 })).toBe('On the due date, at 9:00 AM');
    expect(ui.describeReminderTrigger({ ...AT, daysBefore: 7 })).toBe('1 week before the due date, at 9:00 AM');
    expect(ui.describeReminderTrigger({ ...AT, daysBefore: 2 })).toBe('2 days before the due date, at 9:00 AM');
    expect(ui.lowerFirst(ui.describeReminderTrigger({ ...AT, daysBefore: 0 }))).toBe('on the due date, at 9:00 AM');
    expect(ui.describeReminderTrigger({ kind: 'at', at: new Date(2026, 9, 27, 14, 32).toISOString() })).toBe('On Oct 27, 2026 at 2:32 PM');
  });

  test('[i18n:tasks-en] the reminder state explains itself', () => {
    const base = { id: 'r', trigger: AT, fireAt: null, sentAt: null, error: null };
    expect(ui.reminderStateDetail({ ...base, state: 'scheduled' })).toBe(ui.REMINDER_MISSING_DUE);
    expect(ui.reminderStateDetail({ ...base, state: 'scheduled' }, true)).toBe(ui.REMINDER_TASK_CLOSED);
    expect(ui.reminderStateDetail({ ...base, state: 'sent' })).toBe('Reminder sent.');
    expect(ui.reminderStateDetail({ ...base, state: 'failed' })).toBe("The reminder didn't go out.");
    const fireAt = new Date(2026, 9, 27, 9, 0).toISOString();
    const sentAt = new Date(2026, 9, 28, 10, 0).toISOString();
    expect(ui.reminderStateDetail({ ...base, state: 'recovered', fireAt, sentAt })).toBe(
      'Should have reminded you on Oct 27, 2026 at 9:00 AM, but the laptop was asleep. The reminder went out at 10:00 AM, when it woke up.',
    );
  });

  test('[i18n:tasks-en] a typed time may carry AM or PM', () => {
    expect(['9 am', '9:30pm', '12 a.m.', '12 PM', '21:15'].map((text) => ui.parseTime(text))).toEqual(['09:00', '21:30', '00:00', '12:00', '21:15']);
    expect(ui.parseTime('13 pm')).toBeNull();
    expect(ui.parseTime('0 am')).toBeNull();
  });

  test('[i18n:tasks-en] native field names are recognised in English', () => {
    expect(ui.nativeFieldNameOf('Estimate')).toBe('estimate');
    expect(ui.nativeFieldNameOf(' Due Date ')).toBe('due date');
    expect(ui.nativeFieldNameOf('Budget')).toBeNull();
  });

  test('[i18n:tasks-en] the sentences built by functions', () => {
    expect(presenters.contentFailurePhrase('tags', 'TASK-1', undefined)).toEqual({
      title: "The tags for TASK-1 weren't saved",
      description: 'Nothing was saved. Try again.',
    });
    expect(presenters.contentFailurePhrase('fields', 'TASK-1', 2).description).toBe('The other fields were saved. Try again.');
    expect(actions.failureDescription('abc')).toBe('Nothing was saved. Try again. Trace ID: abc');
    expect(reminderTexts.REMINDER_REFUSAL_TEXT.in_the_past).toBe('That time has passed. Pick a moment in the future.');
    expect(uploadErrorText(new Error('x'))).toBe('The upload failed.');
    expect(failures.checklistFailureTitle({ kind: 'edit', checklistId: 'c', edit: { kind: 'toggle-item', itemId: 'i', done: false } })).toBe(
      "The item wasn't unchecked",
    );
    expect(
      failures.checklistFailureDescription({ kind: 'edit', checklistId: 'c', edit: { kind: 'add-item', text: 'Milk' } }, { ok: false, reason: 'not-found' }),
    ).toBe('The checklist or the task no longer exists. Item text: Milk');
  });

  test('[i18n:tasks-en] every upload failure has its sentence', () => {
    const error = (init: Omit<ConstructorParameters<typeof ApiError>[0], 'traceId'>) => uploadErrorText(new ApiError({ traceId: null, ...init }));
    const issue = (code: string) => [{ path: ['file'], code }];
    expect(error({ kind: 'unavailable', status: null })).toBe('The connection dropped during the upload.');
    expect(error({ kind: 'rejected', status: 413 })).toBe('The file is larger than 25 MB.');
    expect(error({ kind: 'unavailable', status: 503, code: 'storage_unavailable' })).toContain('storage');
    expect(error({ kind: 'rejected', status: 400, issues: issue('length_mismatch') })).not.toBe(m.tasks.uploadFailed);
    expect(error({ kind: 'rejected', status: 422, issues: issue('owner_archived') })).toBe(m.tasks.uploadItemArchived);
    expect(error({ kind: 'not-found', status: 404, resource: 'task' })).toBe('The item no longer exists.');
    expect(error({ kind: 'unauthenticated', status: 401 })).toBe(m.tasks.uploadSessionExpired);
    expect(error({ kind: 'unavailable', status: 500 })).toBe('The upload failed.');
    expect(error({ kind: 'rate-limited', status: 429 })).toBe(m.tasks.uploadRateLimited);
  });

  test('[i18n:tasks-en] the remaining fixed sentences', () => {
    expect(CAPTURE_LIST_GONE).toBe('The chosen list no longer exists. Nothing was created; choose another list.');
    expect(presenters.contentFailurePhrase('recurrence', 'TASK-1', 1).title).toBe("The recurrence for TASK-1 wasn't saved");
    expect(unusedItemId).toThrow('A new item only exists with the id the API returns.');
  });
});
