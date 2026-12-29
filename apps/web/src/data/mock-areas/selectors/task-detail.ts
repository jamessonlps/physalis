import {
  reminderFireAt,
  type ActivityEntry,
  type Attachment,
  type TaskDependency,
  type TaskLinkTarget,
  type Comment,
  type Reminder,
  type RevisionConflict,
  type TaskDetail,
} from '@physalis/ui';

import {
  CREATED_SUBTASK_ACTION,
  CREATED_TASK_ACTION,
  displayValue as presentValue,
  fieldChangeAction,
  REORDERED_TASK_ACTION,
  type NameLookup,
} from '../../../api/presenters/activity';
import { contractField, labelOfField } from '../engine/activity-fields';
import type { ConflictInfo } from '../engine/store';
import type { AppState, FieldChange, FieldValue, TaskRecord } from '../engine/types';
import type { LinkCandidates } from '../../hook-types';
import { normalize } from '../../normalize-text';
import { statusOf, listOf, locationOf, visibleTasks, actorOf, toSummary, childrenOf, checklistsOf } from './base';

function linkTarget(state: AppState, task: TaskRecord): TaskLinkTarget {
  return {
    ref: task.ref,
    title: task.title,
    status: statusOf(listOf(state, task.listId), task.statusId),
    location: locationOf(state, task.listId),
  };
}

export function dependenciesOf(state: AppState, task: TaskRecord): TaskDependency[] {
  return state.links.flatMap((link): TaskDependency[] => {
    const otherId = link.fromId === task.id ? link.toId : link.toId === task.id ? link.fromId : null;
    if (otherId === null) return [];
    const other = state.tasks[otherId];
    if (!other || other.archived) return [];
    const kind = link.type === 'related' ? 'related' : link.fromId === task.id ? 'blocks' : 'blocked-by';
    return [{ id: link.id, kind, task: linkTarget(state, other) }];
  });
}

export function matchesRefOrTitle(task: { ref: string; title: string }, query: string): boolean {
  const term = normalize(query.trim());
  return term === '' || normalize(`${task.ref} ${task.title}`).includes(term);
}

export function linkCandidates(state: AppState, taskRef: string, query: string): LinkCandidates {
  const items = visibleTasks(state)
    .filter((task) => task.ref !== taskRef && matchesRefOrTitle(task, query))
    .sort((a, b) => a.ref.localeCompare(b.ref, 'en', { numeric: true }))
    .map((task) => linkTarget(state, task));
  return { items, loading: false, error: false, hasMore: false };
}

export function attachmentsOf(state: AppState, kind: 'task' | 'doc', id: string): Attachment[] {
  return state.attachments
    .filter((item) => item.owner.kind === kind && item.owner.id === id)
    .map((item) => ({
      id: item.id,
      name: item.name,
      mime: item.mime,
      sizeBytes: item.sizeBytes,
      status: item.status,
      progress: item.progress,
      error: item.error,
      uploadedBy: actorOf(state, item.uploadedBy),
      at: item.at,
      previewUrl: item.previewUrl,
      downloadUrl: item.previewUrl,
    }));
}

function nameLookupOf(state: AppState, task: TaskRecord): NameLookup {
  const list = listOf(state, task.listId);
  return {
    statusName: (statusId) => list?.statuses.find((status) => status.id === statusId)?.name,
    actorName: (actorId) => actorOf(state, actorId).name,
  };
}

export function displayValue(state: AppState, task: TaskRecord, field: FieldChange['field'], value: FieldValue): string | null {
  const key = contractField(field);
  return key === null ? null : presentValue(key, value, nameLookupOf(state, task));
}

export function activityOf(state: AppState, task: TaskRecord): ActivityEntry[] {
  const entries: ActivityEntry[] = [];
  for (const record of state.activity) {
    if (record.taskId !== task.id) continue;
    const base = {
      actor: actorOf(state, record.actorId),
      at: record.at,
      session: record.sessionId ? (state.sessions.find((session) => session.id === record.sessionId)?.name ?? null) : null,
    };
    switch (record.kind) {
      case 'created':
        entries.push({ ...base, id: record.id, action: CREATED_TASK_ACTION, from: null, to: null });
        break;
      case 'archived':
        entries.push({ ...base, id: record.id, action: 'archived the task when undoing the import', from: null, to: null });
        break;
      case 'content':
        if (record.note) entries.push({ ...base, id: record.id, action: record.note.action, from: null, to: record.note.to });
        break;
      case 'subtask-created': {
        const child = record.relatedTaskId ? state.tasks[record.relatedTaskId] : undefined;
        entries.push({
          ...base,
          id: record.id,
          action: CREATED_SUBTASK_ACTION,
          from: null,
          to: child ? `${child.ref} ${child.title}` : null,
        });
        break;
      }
      case 'updated':
      case 'undone':
        record.changes.forEach((change, index) => {
          const from = displayValue(state, task, change.field, change.before);
          const to = displayValue(state, task, change.field, change.after);
          const key = contractField(change.field);
          const action = key === null ? REORDERED_TASK_ACTION : fieldChangeAction(key, record.kind === 'undone' ? 'undo_session' : 'change');
          entries.push({ ...base, id: `${record.id}-${String(index)}`, action, from, to });
        });
        break;
    }
  }
  return entries.reverse();
}

export function detailOf(state: AppState, task: TaskRecord): TaskDetail {
  const parent = task.parentId ? state.tasks[task.parentId] : undefined;
  return {
    ...toSummary(state, task),
    descriptionMd: task.descriptionMd,
    createdBy: actorOf(state, task.createdBy),
    createdAt: task.createdAt,
    parent: parent && !parent.archived ? { ref: parent.ref, title: parent.title } : null,
    subtaskItems: childrenOf(state, task.id).map((child) => toSummary(state, child)),
    activity: activityOf(state, task),
    favorite: task.favorite,
    checklists: checklistsOf(state, task.id),
    comments: commentsOf(state, task.id),
    reminders: remindersOf(state, task),
    recurrence: task.recurrence,
    dependencies: dependenciesOf(state, task),
    attachments: attachmentsOf(state, 'task', task.id),
  };
}

export function commentsOf(state: AppState, taskId: string): Comment[] {
  return state.comments
    .filter((comment) => comment.taskId === taskId)
    .map((comment) => ({
      id: comment.id,
      author: actorOf(state, comment.authorId),
      at: comment.at,
      bodyMd: comment.bodyMd,
      editedAt: comment.editedAt,
      session: comment.sessionId ? (state.sessions.find((session) => session.id === comment.sessionId)?.name ?? null) : null,
    }))
    .sort((a, b) => (a.at < b.at ? 1 : -1));
}

export function remindersOf(state: AppState, task: TaskRecord): Reminder[] {
  return state.reminders
    .filter((reminder) => reminder.taskId === task.id)
    .map((reminder) => ({
      id: reminder.id,
      trigger: reminder.trigger,
      fireAt: reminder.firedFor ?? reminderFireAt(reminder.trigger, task.dueDate),
      state: reminder.state,
      sentAt: reminder.sentAt,
      error: reminder.error,
    }));
}

export function conflictOf(state: AppState, info: ConflictInfo): RevisionConflict {
  return {
    actor: actorOf(state, info.actorId),
    at: info.at,
    theirChanges: info.theirFields.map(labelOfField),
    yourChanges: info.yourFields.map(labelOfField),
  };
}
