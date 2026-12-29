import { m } from '@physalis/i18n';

import type { AgentSession, PeriodWriteTotal, SessionWriteOperation } from '#lib/domain';
import { formatDateAndTime, formatList, formatTime, isSameDay } from '#lib/format';

type PeriodWindow = Pick<AgentSession, 'state' | 'startedAt' | 'lastWriteAt' | 'endedAt'>;

export function periodInterval(period: PeriodWindow, now: string): string {
  if (period.state === 'open') {
    const since = isSameDay(period.startedAt, now) ? formatTime(period.startedAt) : formatDateAndTime(period.startedAt);
    return m.connections.periodSince({ since });
  }
  const end = period.endedAt ?? period.lastWriteAt;
  return m.connections.periodRange({
    start: formatDateAndTime(period.startedAt),
    end: isSameDay(period.startedAt, end) ? formatTime(end) : formatDateAndTime(end),
  });
}

export const WRITE_GROUPS = [
  { key: 'tasks-created', count: m.connections.tasksCreated },
  { key: 'docs-created', count: m.connections.docsCreated },
  { key: 'task-changes', count: m.connections.taskChanges },
  { key: 'comments', count: m.connections.comments },
  { key: 'doc-edits', count: m.connections.docEdits },
  { key: 'attachments', count: m.connections.attachments },
  { key: 'structure', count: m.connections.structureChanges },
  { key: 'doc-lifecycle', count: m.connections.docLifecycle },
] as const;
export type WriteGroupKey = (typeof WRITE_GROUPS)[number]['key'];

export const WRITE_GROUP_OF: Record<SessionWriteOperation, WriteGroupKey> = {
  create_task: 'tasks-created',
  create_doc: 'docs-created',
  update_task: 'task-changes',
  create_tag: 'task-changes',
  add_tag: 'task-changes',
  remove_tag: 'task-changes',
  set_field_value: 'task-changes',
  create_checklist: 'task-changes',
  add_checklist_item: 'task-changes',
  update_checklist_item: 'task-changes',
  set_task_parent: 'task-changes',
  add_link: 'task-changes',
  remove_link: 'task-changes',
  set_recurrence: 'task-changes',
  add_reminder: 'task-changes',
  remove_reminder: 'task-changes',
  add_comment: 'comments',
  append_to_doc: 'doc-edits',
  edit_doc: 'doc-edits',
  add_attachment: 'attachments',
  remove_attachment: 'attachments',
  create_space: 'structure',
  create_folder: 'structure',
  create_list: 'structure',
  rename_space: 'structure',
  rename_folder: 'structure',
  rename_list: 'structure',
  rename_doc: 'structure',
  move_folder: 'structure',
  move_list: 'structure',
  move_doc: 'structure',
  reorder_space: 'structure',
  archive_doc: 'doc-lifecycle',
  delete_doc: 'doc-lifecycle',
  restore_doc: 'doc-lifecycle',
  restore_doc_from_trash: 'doc-lifecycle',
};

export function periodWritesText(totals: readonly PeriodWriteTotal[]): string {
  const counts = new Map<WriteGroupKey, number>();
  for (const { operation, count } of totals) counts.set(WRITE_GROUP_OF[operation], (counts.get(WRITE_GROUP_OF[operation]) ?? 0) + count);
  const parts: string[] = [];
  for (const group of WRITE_GROUPS) {
    const count = counts.get(group.key) ?? 0;
    if (count > 0) parts.push(group.count({ count }));
  }
  return parts.length === 0 ? m.connections.noWrites : formatList(parts);
}
