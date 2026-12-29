import type { Actor, Priority, Status, TaskType } from '#lib/model/base';
import type { Attachment, TaskDependency } from '#lib/model/docs-attachments';
import type { Recurrence, Reminder } from '#lib/model/recurrence-reminders';
import type { Comment, CustomFieldData, Tag, TaskChecklist } from '#lib/model/task-content';

export interface TaskSummary {
  id: string;
  ref: string;
  title: string;
  status: Status;
  priority: Priority;
  type: TaskType;
  startDate: string | null;
  dueDate: string | null;
  estimateMinutes: number | null;
  subtasks: { total: number; closed: number };
  tags: Tag[];
  checklist: { total: number; closed: number };
  fields: Record<string, CustomFieldData>;
  assignee: Actor | null;
  blockedBy: number;
  blocking: number;
  updatedBy: Actor;
  updatedAt: string;
  revision: number;
}

export interface ActivityEntry {
  id: string;
  actor: Actor;
  at: string;
  action: string;
  from: string | null;
  to: string | null;
  session: string | null;
}

export interface TaskDetail extends TaskSummary {
  descriptionMd: string;
  createdBy: Actor;
  createdAt: string;
  parent: { ref: string; title: string } | null;
  subtaskItems: TaskSummary[];
  activity: ActivityEntry[];
  favorite: boolean;
  checklists: TaskChecklist[];
  comments: Comment[];
  reminders: Reminder[];
  recurrence: Recurrence | null;
  dependencies: TaskDependency[];
  attachments: Attachment[];
}

export interface TaskPatch {
  title?: string;
  statusId?: string;
  priority?: Priority;
  type?: TaskType;
  startDate?: string | null;
  dueDate?: string | null;
  estimateMinutes?: number | null;
  descriptionMd?: string;
  assigneeId?: string | null;
  tagIds?: string[];
  fields?: Record<string, CustomFieldData>;
  recurrence?: Recurrence | null;
}

export interface RevisionConflict {
  actor: Actor;
  at: string;
  theirChanges: string[];
  yourChanges: string[];
}

export interface TaskMove {
  taskId: string;
  ref: string;
  toStatusId: string;
  beforeId: string | null;
  afterId: string | null;
}

export interface NewTaskInput {
  title: string;
  statusId?: string;
  priority?: Priority;
  open: boolean;
  bucketKey?: string;
}
