import { m } from '@physalis/i18n';

import type { Actor, CategoryColor, PathSegment, Priority, Status, StatusGroup, TaskType } from '#lib/model/base';
import type { ListViewOptions, LocatedTask } from '#lib/model/list-views';
import type { TaskPatch, TaskSummary } from '#lib/model/tasks';

export type ViewKind = 'list' | 'board';

export const VIEW_KIND_LABEL: Record<ViewKind, string> = { list: m.lists.listKind, board: m.lists.boardKind };

export interface SavedView {
  id: string;
  name: string;
  kind: ViewKind;
  builtIn: boolean;
  options: ListViewOptions;
}

export interface ViewControls {
  views: SavedView[];
  activeId: string;
  dirty: boolean;
  onSave: () => void;
  onDiscard: () => void;
  onSaveAsNew: (name: string) => void;
  onCreate: (kind: ViewKind, name: string) => void;
  onRename: (viewId: string, name: string) => void;
  onDuplicate: (viewId: string) => void;
  onDelete: (viewId: string) => void;
}

export type BucketMark =
  | { kind: 'status'; group: StatusGroup }
  | { kind: 'priority'; priority: Priority }
  | { kind: 'type'; type: TaskType }
  | { kind: 'actor'; actor: Actor | null }
  | { kind: 'category'; color: CategoryColor | null }
  | { kind: 'none' };

export interface TaskBucket {
  key: string;
  label: string;
  mark: BucketMark;
  tasks: TaskSummary[];
  closed?: boolean;
}

export interface BucketMove {
  taskId: string;
  ref: string;
  fromKey: string;
  toKey: string;
  beforeId: string | null;
  afterId: string | null;
}

export interface BulkChange {
  patch: TaskPatch;
  addTagIds?: string[];
  removeTagIds?: string[];
}

export const BULK_CONFIRM_FROM = 5;

export interface MoveSubject {
  ref: string;
  title: string;
  status: Status;
  subtasks: { ref: string; title: string; status: Status }[];
}

export interface MoveDestination {
  listId: string;
  statuses: Status[];
}

export interface MoveRequest {
  toListId: string;
  statusMap: Record<string, string>;
}

export interface ParentCandidate {
  ref: string;
  title: string;
  status: Status;
  blockedReason: string | null;
}

export interface ArchivedItem {
  located: LocatedTask;
  archivedAt: string;
  archivedBy: Actor;
  subtaskCount: number;
}

export interface TrashedTaskItem {
  kind: 'task';
  located: LocatedTask;
  deletedAt: string;
  deletedBy: Actor;
  daysLeft: number;
  subtaskCount: number;
}

export interface TrashedDocItem {
  kind: 'doc';
  id: string;
  title: string;
  location: string;
  deletedAt: string;
  deletedBy: Actor;
  daysLeft: number;
  archived: boolean;
}

export type TrashItem = TrashedTaskItem | TrashedDocItem;

export type TrashAction = 'restore' | 'purge';

export interface ArchivedDocItem {
  id: string;
  title: string;
  location: PathSegment[];
  archivedAt: string;
  archivedBy: Actor;
}
