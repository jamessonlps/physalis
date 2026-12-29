import {
  applyChecklistEdit,
  formatDate,
  reminderFireAt,
  type CategoryColor,
  type ChecklistChange,
  type CustomFieldData,
  type CustomFieldDraft,
  type NewTagInput,
  type Recurrence,
  type ReminderTrigger,
} from '@physalis/ui';

import { CHECKLIST_ACTIONS, customFieldAction, recurrenceChange, SCHEDULED_REMINDER_ACTION, tagAction } from '../../../api/presenters/activity';
import { appendActivity, getState, mutate } from './store';
import { pruneViews } from './views';
import type { AppState, CommentRecord, ReminderRecord, TaskRecord } from './types';

function takeId(current: AppState, prefix: string): [string, AppState] {
  return [`${prefix}-n${String(current.nextId)}`, { ...current, nextId: current.nextId + 1 }];
}

function mapRecord<T>(record: Record<string, T>, fn: (value: T) => T): Record<string, T> {
  const result: Record<string, T> = {};
  for (const [key, value] of Object.entries(record)) result[key] = fn(value);
  return result;
}

function withoutKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  const result: Record<string, T> = {};
  for (const [name, value] of Object.entries(record)) if (name !== key) result[name] = value;
  return result;
}

function replaceTask(current: AppState, task: TaskRecord): AppState {
  return { ...current, tasks: { ...current.tasks, [task.id]: task } };
}

function note(current: AppState, taskId: string, action: string, to: string | null): AppState {
  return appendActivity(current, {
    taskId,
    actorId: current.currentActorId,
    at: current.now,
    kind: 'content',
    changes: [],
    sessionId: null,
    relatedTaskId: null,
    note: { action, to },
  });
}

export function createTag(input: NewTagInput): string {
  let id = '';
  mutate((current) => {
    const [tagId, next] = takeId(current, 'tag');
    id = tagId;
    return { ...next, tags: [...next.tags, { id: tagId, name: input.name, color: input.color }] };
  });
  return id;
}

export function renameTag(tagId: string, name: string) {
  mutate((current) => ({ ...current, tags: current.tags.map((tag) => (tag.id === tagId ? { ...tag, name } : tag)) }));
}

export function setTagColor(tagId: string, color: CategoryColor) {
  mutate((current) => ({ ...current, tags: current.tags.map((tag) => (tag.id === tagId ? { ...tag, color } : tag)) }));
}

export function deleteTag(tagId: string) {
  mutate((current) =>
    pruneViews(
      {
        ...current,
        tags: current.tags.filter((tag) => tag.id !== tagId),
        tasks: mapRecord(current.tasks, (task) => ({ ...task, tagIds: task.tagIds.filter((item) => item !== tagId) })),
      },
      (view) => ({ ...view, tagIds: view.tagIds.filter((item) => item !== tagId) }),
    ),
  );
}

export function setTaskTags(taskId: string, tagIds: string[]) {
  mutate((current) => {
    const task = current.tasks[taskId];
    if (!task) return current;
    const nameOf = (id: string) => current.tags.find((tag) => tag.id === id)?.name ?? id;
    const added = tagIds.filter((id) => !task.tagIds.includes(id));
    const removed = task.tagIds.filter((id) => !tagIds.includes(id));
    let next = replaceTask(current, { ...task, tagIds });
    for (const id of added) next = note(next, taskId, tagAction(true), nameOf(id));
    for (const id of removed) next = note(next, taskId, tagAction(false), nameOf(id));
    return next;
  });
}

function describeFieldValue(current: AppState, fieldId: string, value: CustomFieldData): string {
  const field = current.fieldDefs.find((item) => item.id === fieldId);
  if (value === null || value === '') return 'empty';
  if (field?.type === 'dropdown') return field.options.find((option) => option.id === value)?.label ?? String(value);
  if (field?.type === 'date' && typeof value === 'string') return formatDate(value);
  return String(value);
}

export function setTaskFields(taskId: string, values: Record<string, CustomFieldData>) {
  mutate((current) => {
    const task = current.tasks[taskId];
    if (!task) return current;
    let fieldValues = task.fieldValues;
    let next = current;
    for (const [fieldId, value] of Object.entries(values)) {
      if ((fieldValues[fieldId] ?? null) === value) continue;
      fieldValues = value === null || value === '' ? withoutKey(fieldValues, fieldId) : { ...fieldValues, [fieldId]: value };
      const name = current.fieldDefs.find((item) => item.id === fieldId)?.name ?? fieldId;
      next = note(next, taskId, customFieldAction(name), describeFieldValue(current, fieldId, value));
    }
    return replaceTask(next, { ...task, fieldValues });
  });
}

export function createField(draft: CustomFieldDraft): string {
  let id = '';
  mutate((current) => {
    const [fieldId, next] = takeId(current, 'field');
    id = fieldId;
    return { ...next, fieldDefs: [...next.fieldDefs, { id: fieldId, ...draft }] };
  });
  return id;
}

export function updateField(fieldId: string, draft: CustomFieldDraft) {
  mutate((current) => {
    const optionIds = new Set(draft.options.map((option) => option.id));
    return {
      ...current,
      fieldDefs: current.fieldDefs.map((field) => (field.id === fieldId ? { ...field, ...draft, type: field.type } : field)),
      tasks: mapRecord(current.tasks, (task) => {
        const value = task.fieldValues[fieldId];
        const field = current.fieldDefs.find((item) => item.id === fieldId);
        if (field?.type !== 'dropdown' || typeof value !== 'string' || optionIds.has(value)) return task;
        return { ...task, fieldValues: withoutKey(task.fieldValues, fieldId) };
      }),
    };
  });
}

export function deleteField(fieldId: string) {
  mutate((current) =>
    pruneViews(
      {
        ...current,
        fieldDefs: current.fieldDefs.filter((field) => field.id !== fieldId),
        tasks: mapRecord(current.tasks, (task) => ({ ...task, fieldValues: withoutKey(task.fieldValues, fieldId) })),
      },
      (view) => ({
        ...view,
        cardFieldIds: view.cardFieldIds.filter((item) => item !== fieldId),
        columns: view.columns.filter((column) => column !== `field:${fieldId}`),
        groupBy: view.groupBy === `field:${fieldId}` ? 'status' : view.groupBy,
      }),
    ),
  );
}

export function setRecurrence(taskId: string, recurrence: Recurrence | null) {
  mutate((current) => {
    const task = current.tasks[taskId];
    if (!task) return current;
    const next = replaceTask(current, { ...task, recurrence });
    const { action, to } = recurrenceChange(recurrence);
    return note(next, taskId, action, to);
  });
}

export function applyChecklist(taskId: string, change: ChecklistChange) {
  mutate((current) => {
    if (change.kind === 'add') {
      const [id, next] = takeId(current, 'check');
      const added = { ...next, checklists: [...next.checklists, { id, taskId, title: change.title, items: [] }] };
      return note(added, taskId, CHECKLIST_ACTIONS.create, change.title);
    }
    const existing = current.checklists.find((checklist) => checklist.id === change.checklistId);
    if (!existing) return current;
    let counter = current.nextId;
    const updated = applyChecklistEdit(existing, change.edit, () => {
      const id = `item-n${String(counter)}`;
      counter += 1;
      return id;
    });
    let next: AppState = {
      ...current,
      nextId: counter,
      checklists: updated
        ? current.checklists.map((checklist) => (checklist.id === existing.id ? { ...existing, ...updated } : checklist))
        : current.checklists.filter((checklist) => checklist.id !== existing.id),
    };
    if (change.edit.kind === 'delete') next = note(next, taskId, CHECKLIST_ACTIONS.delete, existing.title);
    if (change.edit.kind === 'add-item') next = note(next, taskId, CHECKLIST_ACTIONS.addItem(existing.title), change.edit.text);
    return next;
  });
}

export function addComment(taskId: string, bodyMd: string) {
  mutate((current) => {
    const [id, next] = takeId(current, 'com');
    const comment: CommentRecord = {
      id,
      taskId,
      authorId: next.currentActorId,
      at: next.now,
      bodyMd,
      editedAt: null,
      sessionId: null,
    };
    return { ...next, comments: [...next.comments, comment] };
  });
}

export function editComment(commentId: string, bodyMd: string) {
  mutate((current) => ({
    ...current,
    comments: current.comments.map((comment) =>
      comment.id === commentId && comment.authorId === current.currentActorId ? { ...comment, bodyMd, editedAt: current.now } : comment,
    ),
  }));
}

export function deleteComment(commentId: string) {
  mutate((current) => ({
    ...current,
    comments: current.comments.filter((comment) => !(comment.id === commentId && comment.authorId === current.currentActorId)),
  }));
}

export function addReminder(taskId: string, trigger: ReminderTrigger) {
  mutate((current) => {
    const [id, next] = takeId(current, 'rem');
    const reminder: ReminderRecord = { id, taskId, trigger, state: 'scheduled', sentAt: null, error: null, firedFor: null };
    return note({ ...next, reminders: [...next.reminders, reminder] }, taskId, SCHEDULED_REMINDER_ACTION, null);
  });
}

export function removeReminder(reminderId: string) {
  mutate((current) => ({ ...current, reminders: current.reminders.filter((reminder) => reminder.id !== reminderId) }));
}

export function retryReminder(reminderId: string) {
  mutate((current) => sendReminder(current, reminderId, false));
}

function sendReminder(current: AppState, reminderId: string, recovered: boolean): AppState {
  const reminder = current.reminders.find((item) => item.id === reminderId);
  const task = reminder ? current.tasks[reminder.taskId] : undefined;
  if (!reminder || !task) return current;
  const fireAt = reminder.firedFor ?? reminderFireAt(reminder.trigger, task.dueDate) ?? current.now;
  const [id, next] = takeId(current, 'not');
  return {
    ...next,
    reminders: next.reminders.map((item) =>
      item.id === reminderId ? { ...item, state: recovered ? 'recovered' : 'sent', sentAt: next.now, error: null, firedFor: fireAt } : item,
    ),
    notifications: [{ id, taskId: task.id, fireAt, sentAt: next.now, recovered, read: false }, ...next.notifications],
  };
}

export function fireDueReminders() {
  const current = getState();
  const fireAtOf = (reminder: ReminderRecord): string | null => {
    const task = current.tasks[reminder.taskId];
    return task ? reminderFireAt(reminder.trigger, task.dueDate) : null;
  };
  const due = current.reminders.filter((reminder) => {
    const fireAt = fireAtOf(reminder);
    return reminder.state === 'scheduled' && fireAt !== null && fireAt <= current.now;
  });
  if (due.length === 0) return;
  mutate((state) =>
    due.reduce((next, reminder) => {
      const fireAt = fireAtOf(reminder);
      const lateMinutes = fireAt === null ? 0 : (new Date(next.now).getTime() - new Date(fireAt).getTime()) / 60_000;
      return sendReminder(next, reminder.id, lateMinutes > 10);
    }, state),
  );
}

export function markNotificationRead(notificationId: string) {
  mutate((current) => ({
    ...current,
    notifications: current.notifications.map((item) => (item.id === notificationId ? { ...item, read: true } : item)),
  }));
}

export function markAllNotificationsRead() {
  mutate((current) => ({ ...current, notifications: current.notifications.map((item) => ({ ...item, read: true })) }));
}

export function markTaskNotificationsRead(taskRef: string) {
  mutate((current) => {
    const ref = taskRef.trim().toUpperCase();
    const task = Object.values(current.tasks).find((item) => item.ref === ref);
    if (!task) return current;
    return {
      ...current,
      notifications: current.notifications.map((item) => (item.taskId === task.id ? { ...item, read: true } : item)),
    };
  });
}

export function setTaskFavorite(taskId: string, favorite: boolean) {
  mutate((current) => {
    const task = current.tasks[taskId];
    return task ? replaceTask(current, { ...task, favorite }) : current;
  });
}

export function setListFavorite(listId: string, favorite: boolean) {
  mutate((current) => ({
    ...current,
    favoriteListIds: favorite
      ? current.favoriteListIds.includes(listId)
        ? current.favoriteListIds
        : [...current.favoriteListIds, listId]
      : current.favoriteListIds.filter((id) => id !== listId),
  }));
}
