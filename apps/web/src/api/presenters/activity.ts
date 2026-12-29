import { m } from '@physalis/i18n';
import {
  ADD_ATTACHMENT_OPERATION,
  COMMENT_OPERATIONS,
  LINK_PULL_REQUEST_OPERATION,
  SET_FIELD_VALUE_OPERATION,
  type ActivityEntry,
  type ActivityValue,
  type FieldType,
  type TaskChangeField,
  type TaskLink,
} from '@physalis/contracts';
import {
  describeRecurrence,
  formatDate,
  formatEstimate,
  formatList,
  formatNumber,
  PRIORITIES,
  PRIORITY_LABEL,
  TASK_TYPE_LABEL,
  TASK_TYPES,
  type Recurrence,
} from '@physalis/ui';

import { toRecurrence } from '../mappers/recurrence';

export const UNKNOWN_ACTOR_NAME = m.activity.unknownActor;
export const REMOVED_STATUS_NAME = m.activity.removedStatus;
export const EMPTY_VALUE = m.activity.emptyValue;

export const FIELD_LABEL: Record<TaskChangeField, string> = {
  title: m.activity.fieldTitle,
  descriptionMd: m.activity.fieldDescription,
  statusId: m.activity.fieldStatus,
  priority: m.activity.fieldPriority,
  taskType: m.activity.fieldTaskType,
  startDate: m.activity.fieldStartDate,
  dueDate: m.activity.fieldDueDate,
  assigneeActorId: m.activity.fieldAssignee,
  estimateMinutes: m.activity.fieldEstimate,
};

export const POSITION_LABEL = m.activity.fieldPosition;
export const TASK_LABEL = m.activity.fieldTask;

export function fieldLabel(field: TaskChangeField): string {
  return FIELD_LABEL[field];
}

export interface NameLookup {
  statusName: (statusId: string) => string | undefined;
  actorName: (actorId: string) => string;
}

export function nameLookup(statuses: readonly { id: string; name: string }[], actors: { get: (actorId: string) => { name: string } }): NameLookup {
  return {
    statusName: (statusId) => statuses.find((status) => status.id === statusId)?.name,
    actorName: (actorId) => actors.get(actorId).name,
  };
}

export function displayValue(field: TaskChangeField, value: ActivityValue, lookup: NameLookup): string | null {
  if (field === 'descriptionMd') return null;
  if (value === null) return field === 'priority' ? PRIORITY_LABEL.none : EMPTY_VALUE;
  const text = String(value);
  switch (field) {
    case 'statusId':
      return lookup.statusName(text) ?? REMOVED_STATUS_NAME;
    case 'priority': {
      const priority = PRIORITIES.find((candidate) => candidate === text);
      return priority === undefined ? text : PRIORITY_LABEL[priority];
    }
    case 'taskType': {
      const type = TASK_TYPES.find((candidate) => candidate === text);
      return type === undefined ? text : TASK_TYPE_LABEL[type];
    }
    case 'startDate':
    case 'dueDate':
      return formatDate(text);
    case 'estimateMinutes':
      return typeof value === 'number' ? formatEstimate(value) : text;
    case 'assigneeActorId':
      return lookup.actorName(text);
    case 'title':
      return text;
  }
}

export function fieldValueText(type: FieldType, value: ActivityValue): string {
  if (value === null) return EMPTY_VALUE;
  if (type === 'date') return formatDate(String(value));
  if (type === 'number' && typeof value === 'number') return formatNumber(value);
  return String(value);
}

export type ChangeKind = 'change' | 'undo_session' | 'undo_bulk';

export function fieldChangeAction(field: TaskChangeField, kind: ChangeKind): string {
  if (field === 'descriptionMd') return kind === 'undo_session' ? m.activity.restoredDescription : m.activity.editedDescription;
  const label = fieldLabel(field);
  switch (kind) {
    case 'undo_session':
      return m.activity.undidSessionChange({ field: label });
    case 'undo_bulk':
      return m.activity.undidBulkChange({ field: label });
    case 'change':
      return m.activity.changedField({ field: label });
  }
}

export interface ChangePart {
  label: string;
  from: string | null;
  to: string | null;
}

export function changeSummary(parts: readonly ChangePart[]): string | null {
  if (parts.length === 0) return null;
  return formatList(parts.map(({ label, from, to }) => (from === null || to === null ? label : m.activity.changeRange({ label, from, to }))));
}

export const CREATED_TASK_ACTION = m.activity.createdTask;
export const CREATED_SUBTASK_ACTION = m.activity.createdSubtask;
export const ARCHIVED_TASK_ACTION = m.activity.archivedTask;
export const RESTORED_TASK_ACTION = m.activity.restoredTask;
export const REORDERED_TASK_ACTION = m.activity.reorderedTask;
export const CHANGED_TASK_ACTION = m.activity.changedTask;
export const SCHEDULED_REMINDER_ACTION = m.activity.scheduledReminder;
export const REMOVED_REMINDER_ACTION = m.activity.removedReminder;
export const NEXT_OCCURRENCE_ACTION = m.activity.nextOccurrence;
export const ATTACHED_ACTION = m.activity.attached;
export const REMOVED_ATTACHMENT_ACTION = m.activity.removedAttachment;

export function nextOccurrenceDetail(ref: string, dueDate: string): string {
  return m.activity.nextOccurrenceDetail({ ref, date: formatDate(dueDate) });
}

export function tagAction(added: boolean): string {
  return added ? m.activity.addedTag : m.activity.removedTag;
}

export function customFieldAction(name: string): string {
  return m.activity.changedCustomField({ name });
}

const LINK_PHRASES: Record<TaskLink['relation'], string> = {
  blocked_by: m.activity.linkBlockedBy,
  blocks: m.activity.linkBlocks,
  related: m.activity.linkRelated,
};

export function linkAction(relation: TaskLink['relation']): string {
  return LINK_PHRASES[relation];
}

export const REMOVED_LINK_ACTION = m.activity.removedLink;

export const LINKED_DOC_ACTION = m.activity.linkedDoc;
export const UNLINKED_DOC_ACTION = m.activity.unlinkedDoc;

export const LINKED_PULL_REQUEST_ACTION = m.activity.linkedPullRequest;
export const UNLINKED_PULL_REQUEST_ACTION = m.activity.unlinkedPullRequest;

export function pullRequestLabel(pullRequest: { owner: string; repo: string; number: number }): string {
  return `${pullRequest.owner}/${pullRequest.repo}#${String(pullRequest.number)}`;
}

export const MOVED_TASK_ACTION = m.activity.movedTask;
export const UNDID_MOVE_ACTION = m.activity.undidMove;
export const CHANGED_PARENT_ACTION = m.activity.changedParent;

const ORGANIZE_ACTIONS: Readonly<Record<string, string>> = {
  move_tasks: MOVED_TASK_ACTION,
  undo_move_tasks: UNDID_MOVE_ACTION,
  set_task_parent: CHANGED_PARENT_ACTION,
};

export const ARCHIVED_DOC_ACTION = m.activity.archivedDoc;
export const RESTORED_DOC_ACTION = m.activity.restoredDoc;
export const TRASHED_DOC_ACTION = m.activity.trashedDoc;
export const RESTORED_DOC_FROM_TRASH_ACTION = m.activity.restoredDocFromTrash;
export const PURGED_DOC_ACTION = m.activity.purgedDoc;
export const RESTORED_DOC_VERSION_ACTION = m.activity.restoredDocVersion;

const DOC_LIFECYCLE_ACTIONS: Readonly<Record<string, string>> = {
  archive_doc: ARCHIVED_DOC_ACTION,
  restore_doc: RESTORED_DOC_ACTION,
  delete_doc: TRASHED_DOC_ACTION,
  restore_doc_from_trash: RESTORED_DOC_FROM_TRASH_ACTION,
  purge_doc: PURGED_DOC_ACTION,
  restore_doc_version: RESTORED_DOC_VERSION_ACTION,
};

export function docLifecycleAction(operation: string): string | null {
  return DOC_LIFECYCLE_ACTIONS[operation] ?? null;
}

export function recurrenceChange(recurrence: Recurrence | null): { action: string; from: null; to: string | null } {
  return recurrence === null
    ? { action: m.activity.stoppedRecurrence, from: null, to: null }
    : { action: m.activity.startedRecurrence, from: null, to: describeRecurrence(recurrence) };
}

export const CHECKLIST_ACTIONS = {
  create: m.activity.checklistCreated,
  rename: m.activity.checklistRenamed,
  delete: m.activity.checklistDeleted,
  addItem: (title: string): string => m.activity.checklistAddItem({ title }),
  editItem: (title: string): string => m.activity.checklistEditItem({ title }),
  toggleItem: (title: string, done: boolean): string =>
    done ? m.activity.checklistCompleteItem({ title }) : m.activity.checklistReopenItem({ title }),
  deleteItem: (title: string): string => m.activity.checklistDeleteItem({ title }),
  reorder: (title: string): string => m.activity.checklistReorder({ title }),
} as const;

type ChecklistDetail = Extract<NonNullable<ActivityEntry['detail']>, { kind: 'checklist' }>;
type FieldDetail = Extract<NonNullable<ActivityEntry['detail']>, { kind: 'field' }>;

export function checklistPhrase(operation: string, detail: ChecklistDetail): { action: string; from: string | null; to: string | null } {
  switch (operation) {
    case 'create_checklist':
      return { action: CHECKLIST_ACTIONS.create, from: null, to: detail.title };
    case 'rename_checklist':
      return { action: CHECKLIST_ACTIONS.rename, from: detail.previousTitle, to: detail.title };
    case 'delete_checklist':
      return { action: CHECKLIST_ACTIONS.delete, from: null, to: detail.title };
    case 'add_checklist_item':
      return { action: CHECKLIST_ACTIONS.addItem(detail.title), from: null, to: detail.text };
    case 'update_checklist_item':
      if (detail.previousText !== null) return { action: CHECKLIST_ACTIONS.editItem(detail.title), from: detail.previousText, to: detail.text };
      return { action: CHECKLIST_ACTIONS.toggleItem(detail.title, detail.done === true), from: null, to: detail.text };
    case 'delete_checklist_item':
      return { action: CHECKLIST_ACTIONS.deleteItem(detail.title), from: detail.text, to: null };
    default:
      return { action: CHECKLIST_ACTIONS.reorder(detail.title), from: null, to: null };
  }
}

export function fieldPhrase(detail: FieldDetail): { action: string; from: string; to: string } {
  return {
    action: customFieldAction(detail.name),
    from: fieldValueText(detail.type, detail.from),
    to: fieldValueText(detail.type, detail.to),
  };
}

export interface ActivityPhrase {
  action: string;
  from: string | null;
  to: string | null;
  changeIndex: number | null;
}

const COMMENT_OPERATION_NAMES: ReadonlySet<string> = new Set(COMMENT_OPERATIONS);

const BULK_OPERATION = 'bulk_update_tasks';
const UNDO_BULK_OPERATION = 'undo_bulk_update_tasks';

function single(action: string, from: string | null = null, to: string | null = null): ActivityPhrase[] {
  return [{ action, from, to, changeIndex: null }];
}

export function activityPhrases(entry: ActivityEntry, lookup: NameLookup): ActivityPhrase[] {
  const { operation, detail } = entry;
  if (COMMENT_OPERATION_NAMES.has(operation)) return [];
  if (operation === 'create_task') return single(CREATED_TASK_ACTION);
  if (operation === 'add_tag' || operation === 'remove_tag') {
    return single(tagAction(operation === 'add_tag'), null, detail?.kind === 'tag' ? detail.name : null);
  }
  if (detail?.kind === 'checklist') return [{ ...checklistPhrase(operation, detail), changeIndex: null }];
  if (operation === SET_FIELD_VALUE_OPERATION && detail?.kind === 'field') return [{ ...fieldPhrase(detail), changeIndex: null }];
  if (operation === 'set_recurrence' && detail?.kind === 'recurrence') {
    const { action, from, to } = recurrenceChange(toRecurrence(detail.recurrence));
    return single(action, from, to);
  }
  if (operation === 'spawn_occurrence' && detail?.kind === 'occurrence') {
    return single(NEXT_OCCURRENCE_ACTION, null, nextOccurrenceDetail(detail.ref, detail.dueDate));
  }
  if (detail?.kind === 'attachment') return single(operation === ADD_ATTACHMENT_OPERATION ? ATTACHED_ACTION : REMOVED_ATTACHMENT_ACTION, null, detail.name);
  if ((operation === 'add_link' || operation === 'remove_link') && detail?.kind === 'link') {
    if (detail.otherKind === 'doc') return single(operation === 'add_link' ? LINKED_DOC_ACTION : UNLINKED_DOC_ACTION, null, detail.ref);
    return single(operation === 'add_link' ? linkAction(detail.relation) : REMOVED_LINK_ACTION, null, detail.ref);
  }
  if (detail?.kind === 'pull_request') {
    return single(operation === LINK_PULL_REQUEST_OPERATION ? LINKED_PULL_REQUEST_ACTION : UNLINKED_PULL_REQUEST_ACTION, null, pullRequestLabel(detail));
  }
  if (operation === 'add_reminder') return single(SCHEDULED_REMINDER_ACTION);
  if (operation === 'remove_reminder') return single(REMOVED_REMINDER_ACTION);
  if (operation === 'archive_task' || operation === 'restore_task') {
    return single(operation === 'archive_task' ? ARCHIVED_TASK_ACTION : RESTORED_TASK_ACTION);
  }
  const bulk = operation === BULK_OPERATION || operation === UNDO_BULK_OPERATION;
  if (bulk && entry.changes.length === 0) return [];
  const organize = ORGANIZE_ACTIONS[operation];
  if (organize !== undefined) return single(organize);
  const docAction = docLifecycleAction(operation);
  if (docAction !== null) return single(docAction);
  if (entry.changes.length === 0) return single(operation === 'reorder_task' ? REORDERED_TASK_ACTION : CHANGED_TASK_ACTION);
  const kind: ChangeKind = operation === 'undo_session' ? 'undo_session' : operation === UNDO_BULK_OPERATION ? 'undo_bulk' : 'change';
  return entry.changes.map((change, index) => ({
    action: fieldChangeAction(change.field, kind),
    from: displayValue(change.field, change.from, lookup),
    to: displayValue(change.field, change.to, lookup),
    changeIndex: index,
  }));
}
