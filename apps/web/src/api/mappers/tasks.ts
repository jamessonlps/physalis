import {
  TaskOutput,
  type TaskPriority,
  type TaskSummary as ApiTaskSummary,
  type ActivityEntry as ApiActivityEntry,
  type Tag as ApiTag,
  type TaskLink,
  type TaskChangeField,
} from '@physalis/contracts';
import {
  checklistProgress,
  type Priority,
  type Actor,
  type TaskSummary,
  type Status,
  type ActivityEntry,
  type TaskDetail,
  type PathSegment,
  type TaskChecklist,
  type CustomFieldData,
  type Recurrence,
  type RevisionConflict,
} from '@physalis/ui';

import { nameLookup, activityPhrases, POSITION_LABEL, TASK_LABEL, fieldLabel } from '../presenters/activity';
import { unknownActor, toActor, type ActorDirectory } from './actors';
import { countBlocks, toDependencies } from './dependencies';
import { statusIn, toStatusGroup, type HierarchyIndex } from './hierarchy';
import { toTag } from './tags';
import { toFieldData } from './task-fields';

export interface TaskContext {
  index: HierarchyIndex;
  actors: ActorDirectory;
}

export function toPriority(priority: TaskPriority | null): Priority {
  return priority ?? 'none';
}

function updatedByOf(updatedByActorId: string | null, actors: ActorDirectory, authorActorId: string | null): Actor {
  const id = updatedByActorId ?? authorActorId;
  return id === null ? unknownActor('') : actors.get(id);
}

export function toTaskSummary(task: Omit<ApiTaskSummary, 'position'>, context: TaskContext): TaskSummary {
  return {
    id: task.id,
    ref: task.ref,
    title: task.title,
    status: statusIn(context.index, task.listId, task.statusId, toStatusGroup(task.statusGroup)),
    priority: toPriority(task.priority),
    type: task.taskType,
    startDate: task.startDate,
    dueDate: task.dueDate,
    estimateMinutes: task.estimateMinutes,
    subtasks: task.subtasks,
    tags: task.tags.map(toTag),
    checklist: { total: task.checklist.total, closed: task.checklist.closed },
    fields: toFieldData(task.fields),
    assignee: task.assigneeActorId === null ? null : context.actors.get(task.assigneeActorId),
    blockedBy: task.blockedBy,
    blocking: task.blocking,
    updatedBy: updatedByOf(task.updatedByActorId, context.actors, null),
    updatedAt: task.updatedAt,
    revision: task.revision,
  };
}

const REORDER_OPERATION = 'reorder_task';

export function toActivityEntries(
  entries: readonly ApiActivityEntry[],
  statuses: readonly Status[],
  actors: ActorDirectory,
  selfActorId: string | null,
): ActivityEntry[] {
  const lookup = nameLookup(statuses, actors);
  const result: ActivityEntry[] = [];
  for (const entry of entries) {
    const base = { actor: toActor(entry.actor, selfActorId), at: entry.createdAt, session: entry.session?.name ?? null };
    for (const { changeIndex, ...phrase } of activityPhrases(entry, lookup)) {
      result.push({ ...base, id: changeIndex === null ? entry.id : `${entry.id}-${String(changeIndex)}`, ...phrase });
    }
  }
  return result.reverse();
}

export interface TaskViewData {
  listId: string;
  detail: TaskDetail;
  path: PathSegment[];
  statuses: Status[];
}

export interface TaskParts {
  task: TaskOutput | null;
  subtasks: readonly ApiTaskSummary[];
  activity: readonly ApiActivityEntry[];
  tags: readonly ApiTag[];
  checklists: readonly TaskChecklist[];
  fieldValues: Readonly<Record<string, CustomFieldData>>;
  recurrence: Recurrence | null;
  links: readonly TaskLink[];
  parent: TaskOutput | null;
}

export function toTaskView(parts: TaskParts, context: TaskContext, selfActorId: string | null): TaskViewData | null {
  const { task } = parts;
  if (task === null || task.archivedAt !== null) return null;
  const list = context.index.get(task.listId);
  const statuses = list?.statuses ?? [];
  const subtaskItems = parts.subtasks.map((subtask) => toTaskSummary(subtask, context));
  const activity = toActivityEntries(parts.activity, statuses, context.actors, selfActorId);
  const createdBy = context.actors.get(task.authorActorId);
  const detail: TaskDetail = {
    id: task.id,
    ref: task.ref,
    title: task.title,
    status: statusIn(context.index, task.listId, task.statusId, 'not-started'),
    priority: toPriority(task.priority),
    type: task.taskType,
    startDate: task.startDate,
    dueDate: task.dueDate,
    estimateMinutes: task.estimateMinutes,
    subtasks: {
      total: subtaskItems.length,
      closed: subtaskItems.filter((subtask) => subtask.status.group === 'closed').length,
    },
    tags: parts.tags.map(toTag),
    checklist: checklistProgress(parts.checklists),
    fields: { ...parts.fieldValues },
    assignee: task.assigneeActorId === null ? null : context.actors.get(task.assigneeActorId),
    ...countBlocks(parts.links),
    updatedBy: updatedByOf(task.updatedByActorId, context.actors, task.authorActorId),
    updatedAt: task.updatedAt,
    revision: task.revision,
    descriptionMd: task.descriptionMd,
    createdBy,
    createdAt: task.createdAt,
    parent: parts.parent === null ? null : { ref: parts.parent.ref, title: parts.parent.title },
    subtaskItems,
    activity,
    favorite: false,
    checklists: [...parts.checklists],
    comments: [],
    reminders: [],
    recurrence: parts.recurrence,
    dependencies: toDependencies(parts.links, context.index),
    attachments: [],
  };
  return { listId: task.listId, detail, path: list?.path ?? [], statuses };
}

export function revisionConflictOf(
  activity: readonly ApiActivityEntry[],
  expectedRevision: number,
  yourFields: readonly TaskChangeField[],
  current: TaskOutput,
  selfActorId: string | null,
): RevisionConflict {
  const theirs = activity.filter((entry) => entry.revision !== null && entry.revision > expectedRevision);
  const theirChanges = new Set<string>();
  for (const entry of theirs) {
    if (entry.changes.length === 0) theirChanges.add(entry.operation === REORDER_OPERATION ? POSITION_LABEL : TASK_LABEL);
    for (const change of entry.changes) theirChanges.add(fieldLabel(change.field));
  }
  const last = theirs.at(-1);
  const actor: Actor = last === undefined ? unknownActor('') : toActor(last.actor, selfActorId);
  return {
    actor,
    at: last?.createdAt ?? current.updatedAt,
    theirChanges: theirChanges.size === 0 ? [TASK_LABEL] : [...theirChanges],
    yourChanges: yourFields.map(fieldLabel),
  };
}
