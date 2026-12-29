import { m } from '@physalis/i18n';

import type { Actor, TrashItem } from '#lib/domain';
import { formatDate, toIsoDate } from '#lib/format';

export const TRASH_RETENTION_DAYS = 30;

export const TASK_TRASHED_TOAST = m.trash.taskTrashed;

export const TRASH_UNDO_LABEL = m.common.undo;

export const DELETE_TASK_TITLE = m.trash.moveToTrashTitle;
export const DELETE_TASK_CONFIRM_LABEL = m.trash.moveToTrash;

export const PURGE_TASK_TITLE = m.trash.deletePermanentlyTitle;
export const PURGE_TASK_CONFIRM_LABEL = m.trash.deletePermanently;

export function subtasksGoAlongText(subtaskCount: number): string {
  if (subtaskCount <= 0) return '';
  if (subtaskCount === 1) return m.trash.subtaskGoesAlong;
  return m.trash.subtasksGoAlong({ count: subtaskCount });
}

export function deleteTaskDescription(subtaskCount: number): string {
  const base = m.trash.restoreFor({ days: TRASH_RETENTION_DAYS });
  const along = subtasksGoAlongText(subtaskCount);
  return along === '' ? base : `${base} ${along}`;
}

export function purgeTaskDescription(subtaskCount: number): string {
  const base = m.trash.cantBeUndone;
  if (subtaskCount <= 0) return base;
  return `${base} ${subtaskCount === 1 ? m.trash.subtaskDeletedToo : m.trash.subtasksDeletedToo({ count: subtaskCount })}`;
}

export function trashCountdownText(daysLeft: number): string {
  if (daysLeft <= 0) return m.trash.countdownToday;
  if (daysLeft === 1) return m.trash.countdownTomorrow;
  return m.trash.countdownDays({ count: daysLeft });
}

export function isTrashExpiringSoon(daysLeft: number): boolean {
  return daysLeft <= 2;
}

export function trashedByText(deletedBy: Pick<Actor, 'name' | 'isCurrentUser'>, deletedAt: string, kind: 'task' | 'doc' = 'task'): string {
  const who = deletedBy.isCurrentUser ? m.trash.you : deletedBy.name;
  const date = formatDate(toIsoDate(new Date(deletedAt)));
  return kind === 'doc' ? m.trash.trashedDocBy({ who, date }) : m.trash.trashedTaskBy({ who, date });
}

export const TRASH_DOC_ARCHIVED_TEXT = m.trash.docArchivedNote;

export const TRASH_DESCRIPTION = m.trash.description({ days: TRASH_RETENTION_DAYS });

export const TRASH_EMPTY_TITLE = m.trash.emptyTitle;
export const TRASH_EMPTY_DESCRIPTION = m.trash.emptyDescription({ days: TRASH_RETENTION_DAYS });

export const PURGE_DOC_DESCRIPTION = m.trash.purgeDocDescription;

export function trashItemKey(item: TrashItem): string {
  return item.kind === 'task' ? item.located.task.id : item.id;
}
