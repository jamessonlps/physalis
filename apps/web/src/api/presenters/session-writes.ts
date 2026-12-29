import { m } from '@physalis/i18n';
import type { HierarchyOutput, SessionWrite, SessionWriteOperation } from '@physalis/contracts';

import type { TaskContext } from '../mappers/tasks';
import { nameLookup, changeSummary, fieldLabel, displayValue } from './activity';
import { joinPath } from './paths';

export interface SessionWritesContext extends TaskContext {
  hierarchy: HierarchyOutput;
}

export const WRITE_LABEL: Record<SessionWriteOperation, string | null> = {
  create_space: null,
  create_folder: null,
  create_list: null,
  create_task: null,
  update_task: null,
  add_comment: null,
  create_doc: null,
  append_to_doc: null,
  edit_doc: m.activity.writeEditDoc,
  create_tag: null,
  add_tag: m.activity.writeAddTag,
  remove_tag: m.activity.writeRemoveTag,
  set_field_value: m.activity.writeSetFieldValue,
  create_checklist: m.activity.writeCreateChecklist,
  add_checklist_item: m.activity.writeAddChecklistItem,
  update_checklist_item: m.activity.writeUpdateChecklistItem,
  set_task_parent: m.activity.writeSetTaskParent,
  add_link: m.activity.writeAddLink,
  remove_link: m.activity.writeRemoveLink,
  set_recurrence: m.activity.writeSetRecurrence,
  add_reminder: m.activity.writeAddReminder,
  remove_reminder: m.activity.writeRemoveReminder,
  add_attachment: m.activity.writeAddAttachment,
  remove_attachment: m.activity.writeRemoveAttachment,
  rename_space: null,
  rename_folder: null,
  rename_list: null,
  rename_doc: null,
  archive_doc: null,
  delete_doc: null,
  restore_doc: m.activity.writeRestoreDoc,
  restore_doc_from_trash: m.activity.writeRestoreDocFromTrash,
  move_folder: null,
  move_list: null,
  move_doc: null,
  reorder_space: m.activity.writeReorderSpace,
};

const RENAMES: readonly SessionWriteOperation[] = ['rename_space', 'rename_folder', 'rename_list', 'rename_doc'];

export function isRename(operation: SessionWriteOperation): boolean {
  return RENAMES.includes(operation);
}

export function renamePhrase(write: SessionWrite): string | null {
  const [change] = write.changes;
  if (change === undefined || typeof change.from !== 'string' || typeof change.to !== 'string') return null;
  return m.activity.writeRename({ from: change.from, to: change.to });
}

export function movePhrase(write: SessionWrite): string | null {
  const from = write.move?.from ?? null;
  return from === null || from.length === 0 ? null : m.activity.writeMovedFrom({ from: joinPath(from) });
}

export function changePhrase(write: SessionWrite, context: SessionWritesContext): string | null {
  if (isRename(write.operation)) return renamePhrase(write);
  const moved = movePhrase(write);
  if (moved !== null) return moved;
  const statuses = write.target.listId === null ? [] : (context.index.get(write.target.listId)?.statuses ?? []);
  const lookup = nameLookup(statuses, context.actors);
  return (
    changeSummary(
      write.changes.map((change) => ({
        label: fieldLabel(change.field),
        from: displayValue(change.field, change.from, lookup),
        to: displayValue(change.field, change.to, lookup),
      })),
    ) ?? WRITE_LABEL[write.operation]
  );
}
