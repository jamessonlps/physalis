import {
  ActorId,
  IsoDate,
  StatusId,
  TASK_CHANGE_FIELDS,
  TaskPriority,
  TaskType,
  type TaskChangeField,
  type TaskOutput,
  type UndoContainerKind,
  type UndoEffect,
  type UndoReason,
  UNDO_COMMENT_EXCERPT_MAX,
} from '@physalis/contracts';
import { z } from 'zod';
import { containerHasVisibleChild, type ContainerChildren } from '../../hierarchy/domain/archive-container.ts';
import { CREATE_TASK_OPERATION } from '../../tasks/domain/create-task.ts';
import { contentEvent, contentOps, EMPTY_CONTENT_STATE, planContentUndo, type ContentEvent, type ContentPlan, type ContentState } from './undo-content.ts';
import { mergedDateIssues, UPDATE_TASK_OPERATION, type TaskFieldChanges, type TaskFieldDiff } from '../../tasks/domain/update-task.ts';
import { CREATED_DOC_TARGET, lifecycleUndo, sameDocState, stateBeforeSession, type DocLifecycleState, type SessionDocLifecycleWrite } from './undo-doc-lifecycle.ts';

export interface SessionTaskActivity {
  readonly id: string;
  readonly operation: string;
  readonly itemId: string;
  readonly before: unknown;
  readonly after?: unknown;
  readonly revision: number;
}

export interface UndoChild {
  readonly id: string;
  readonly parentTaskId: string;
  readonly archived: boolean;
}

export interface UndoPlanInput {
  readonly activities: readonly SessionTaskActivity[];
  readonly tasks: readonly TaskOutput[];
  readonly deletedIds: ReadonlySet<string>;
  readonly compensated: ReadonlySet<string>;
  readonly children: readonly UndoChild[];
  readonly statusIds: ReadonlySet<string>;
  readonly content?: ReadonlyMap<string, ContentState>;
}

export interface PlannedUndo {
  readonly task: TaskOutput;
  readonly effect: Exclude<UndoEffect, 'delete'>;
  readonly reason: UndoReason;
  readonly compensatedActivityId: string;
  readonly restore: TaskFieldDiff | null;
  readonly content: ContentPlan | null;
}

export interface UndoPlan {
  readonly items: readonly PlannedUndo[];
  readonly alreadyUndone: number;
}

const StoredTaskChanges = z.object({
  title: z.string().exactOptional(),
  descriptionMd: z.string().exactOptional(),
  statusId: StatusId.exactOptional(),
  priority: TaskPriority.nullable().exactOptional(),
  taskType: TaskType.exactOptional(),
  startDate: IsoDate.nullable().exactOptional(),
  dueDate: IsoDate.nullable().exactOptional(),
  assigneeActorId: ActorId.nullable().exactOptional(),
  estimateMinutes: z.int().min(0).nullable().exactOptional(),
});

interface TouchedTask {
  readonly task: TaskOutput;
  created: boolean;
  readonly updates: unknown[];
  readonly content: ContentEvent[];
  last: SessionTaskActivity;
}

type Decision = Pick<PlannedUndo, 'effect' | 'reason' | 'restore' | 'content'>;

function keepFirst<Field extends TaskChangeField>(
  field: Field,
  current: Pick<TaskOutput, Field>,
  stored: Readonly<Pick<TaskFieldChanges, Field>>,
  diff: { readonly before: Pick<TaskFieldChanges, Field>; readonly after: Pick<TaskFieldChanges, Field> },
): void {
  const value = stored[field];
  if (value === undefined || diff.after[field] !== undefined) return;
  diff.before[field] = current[field];
  diff.after[field] = value;
}

export function composeRestore(current: TaskOutput, updates: readonly unknown[]): TaskFieldDiff {
  const diff: TaskFieldDiff = { before: {}, after: {} };
  for (const raw of updates) {
    const stored = StoredTaskChanges.parse(raw);
    for (const field of TASK_CHANGE_FIELDS) keepFirst(field, current, stored, diff);
  }
  return diff;
}

function touchedTasks(input: UndoPlanInput): Map<string, TouchedTask> {
  const tasks = new Map<string, TaskOutput>(input.tasks.map((task) => [task.id, task]));
  const touched = new Map<string, TouchedTask>();
  for (const activity of input.activities) {
    const task = tasks.get(activity.itemId);
    if (task === undefined) continue;
    const entry = touched.get(activity.itemId) ?? { task, created: false, updates: [], content: [], last: activity };
    if (activity.operation === CREATE_TASK_OPERATION) entry.created = true;
    else if (activity.operation === UPDATE_TASK_OPERATION) entry.updates.push(activity.before);
    else entry.content.push(contentEvent(activity.operation, activity.before, activity.after));
    entry.last = activity;
    touched.set(activity.itemId, entry);
  }
  return touched;
}

export function planSessionUndo(input: UndoPlanInput): UndoPlan {
  const touched = touchedTasks(input);
  const childrenOf = new Map<string, UndoChild[]>();
  for (const child of input.children) childrenOf.set(child.parentTaskId, [...(childrenOf.get(child.parentTaskId) ?? []), child]);
  const decided = new Map<string, Decision>();

  const blockerOf = (child: UndoChild): UndoReason | null => {
    if (child.archived) return null;
    const entry = touched.get(child.id);
    if (entry === undefined || !entry.created) return 'child_created_after';
    return decide(entry).effect === 'archive' ? null : 'child_kept';
  };

  const evaluate = (entry: TouchedTask): Decision => {
    const { task } = entry;
    if (input.deletedIds.has(task.id)) return { effect: 'preserve', reason: 'deleted_after_session', restore: null, content: null };
    if (task.revision !== entry.last.revision) return { effect: 'preserve', reason: 'changed_after_session', restore: null, content: null };
    if (entry.created) {
      const blockers = (childrenOf.get(task.id) ?? []).map(blockerOf);
      if (blockers.includes('child_created_after')) return { effect: 'conflict', reason: 'child_created_after', restore: null, content: null };
      if (blockers.includes('child_kept')) return { effect: 'conflict', reason: 'child_kept', restore: null, content: null };
      return { effect: 'archive', reason: 'created_by_session', restore: null, content: null };
    }
    const restore = composeRestore(task, entry.updates);
    if (restore.after.statusId !== undefined && !input.statusIds.has(restore.after.statusId)) return { effect: 'preserve', reason: 'changed_after_session', restore: null, content: null };
    if (mergedDateIssues(task, restore.after).length > 0) return { effect: 'conflict', reason: 'dates_out_of_order', restore: null, content: null };
    if (entry.content.length === 0) return { effect: 'restore', reason: 'changed_by_session', restore, content: null };
    const content = planContentUndo(entry.content, input.content?.get(task.id) ?? EMPTY_CONTENT_STATE);
    if (contentOps(content) === 0 && Object.keys(restore.after).length === 0) return { effect: 'preserve', reason: 'changed_after_session', restore: null, content: null };
    return { effect: 'restore', reason: 'changed_by_session', restore, content };
  };

  function decide(entry: TouchedTask): Decision {
    const known = decided.get(entry.task.id);
    if (known !== undefined) return known;
    const decision = evaluate(entry);
    decided.set(entry.task.id, decision);
    return decision;
  }

  const items: PlannedUndo[] = [];
  let alreadyUndone = 0;
  for (const entry of touched.values()) {
    if (input.compensated.has(entry.last.id)) {
      alreadyUndone += 1;
      continue;
    }
    const decision = decide(entry);
    items.push({ task: entry.task, compensatedActivityId: entry.last.id, ...decision });
    if (decision.content !== null && decision.content.kept > 0) {
      items.push({ task: entry.task, compensatedActivityId: entry.last.id, effect: 'preserve', reason: 'changed_after_session', restore: null, content: null });
    }
  }
  return { items, alreadyUndone };
}

export interface SessionComment {
  readonly id: string;
  readonly taskId: string;
  readonly taskRef: string;
  readonly bodyMd: string;
  readonly deleted: boolean;
  readonly activityId: string;
}

export interface PlannedCommentDelete {
  readonly comment: SessionComment;
  readonly excerpt: string;
}

export interface CommentUndoPlan {
  readonly comments: readonly PlannedCommentDelete[];
  readonly alreadyUndone: number;
}

export function commentExcerpt(bodyMd: string): string {
  const text = bodyMd.replace(/\s+/g, ' ').trim();
  if (text.length <= UNDO_COMMENT_EXCERPT_MAX) return text;
  let excerpt = '';
  for (const char of text) {
    if (excerpt.length + char.length > UNDO_COMMENT_EXCERPT_MAX - 1) break;
    excerpt += char;
  }
  return `${excerpt.trimEnd()}…`;
}

export function planCommentUndo(comments: readonly SessionComment[], compensated: ReadonlySet<string>): CommentUndoPlan {
  const planned: PlannedCommentDelete[] = [];
  let alreadyUndone = 0;
  for (const comment of comments) {
    if (compensated.has(comment.activityId)) alreadyUndone += 1;
    else if (!comment.deleted) planned.push({ comment, excerpt: commentExcerpt(comment.bodyMd) });
  }
  return { comments: planned, alreadyUndone };
}

export interface SessionDocTextWrite {
  readonly activityId: string;
  readonly operation: 'append_to_doc' | 'edit_doc';
  readonly operationId: string | null;
}

export interface SessionDocTextRevert {
  readonly restored: number;
  readonly kept: number;
  readonly pending: number;
  readonly skipped: number;
}

export interface SessionDoc {
  readonly id: string;
  readonly ref: string;
  readonly title: string;
  readonly archived: boolean;
  readonly deleted: boolean;
  readonly archivedAt: string | null;
  readonly deletedAt: string | null;
  readonly createdActivityId: string | null;
  readonly lifecycle: readonly SessionDocLifecycleWrite[];
  readonly changedAfter: boolean;
  readonly spaceId: string | null;
  readonly folderId: string | null;
  readonly listId: string | null;
  readonly texts?: readonly SessionDocTextWrite[];
  readonly textRevert?: SessionDocTextRevert;
}

export function sessionDocTexts(doc: SessionDoc): readonly SessionDocTextWrite[] {
  return doc.texts ?? [];
}

export interface PlannedDoc {
  readonly doc: SessionDoc;
  readonly effect: 'archive' | 'preserve' | 'restore' | 'delete';
  readonly reason:
    | 'created_by_session'
    | 'doc_text_kept'
    | 'archived_by_session'
    | 'deleted_by_session'
    | 'restored_by_session'
    | 'changed_after_session'
    | 'deleted_after_session';
  readonly target: DocLifecycleState | null;
  readonly compensatedActivityId: string | null;
}

export interface PlannedDocText {
  readonly doc: SessionDoc;
  readonly effect: 'restore' | 'preserve';
  readonly reason: 'doc_text_by_session' | 'doc_text_changed_after';
  readonly hunks: number;
  readonly compensatedActivityIds: readonly string[];
  readonly writesUndo: boolean;
}

export interface DocUndoPlan {
  readonly docs: readonly PlannedDoc[];
  readonly texts: readonly PlannedDocText[];
  readonly rows: readonly (PlannedDoc | PlannedDocText)[];
  readonly alreadyUndone: number;
}

const kept = (doc: SessionDoc, reason: 'doc_text_kept' | 'changed_after_session' | 'deleted_after_session'): PlannedDoc => ({
  doc,
  effect: 'preserve',
  reason,
  target: null,
  compensatedActivityId: null,
});

const changedAfter = (doc: SessionDoc): PlannedDoc => kept(doc, doc.deleted ? 'deleted_after_session' : 'changed_after_session');

interface TextState {
  readonly open: readonly string[];
  readonly closed: boolean;
  readonly rows: readonly PlannedDocText[];
}

function textState(doc: SessionDoc, compensated: ReadonlySet<string>): TextState {
  const ids = sessionDocTexts(doc).map((write) => write.activityId);
  const open = ids.filter((id) => !compensated.has(id));
  const revert = doc.textRevert ?? { restored: 0, kept: 0, pending: 0, skipped: 0 };
  const counts = [
    { effect: 'restore', reason: 'doc_text_by_session', hunks: revert.restored + revert.pending },
    { effect: 'preserve', reason: 'doc_text_changed_after', hunks: revert.kept },
  ] as const;
  const rows =
    open.length === 0
      ? []
      : counts
          .filter((row) => row.hunks > 0)
          .map((row, index) => ({ doc, ...row, compensatedActivityIds: index === 0 ? open : [], writesUndo: index === 0 }));
  return { open, closed: open.length < ids.length, rows };
}

type DocDecision = { readonly docs: readonly PlannedDoc[]; readonly texts: readonly PlannedDocText[] } | 'undone';

const rowsOf = (docs: readonly PlannedDoc[], texts: readonly PlannedDocText[] = []): DocDecision => ({ docs, texts });

function planCreatedDoc(doc: SessionDoc, createdActivityId: string, compensated: ReadonlySet<string>): DocDecision {
  if (doc.archived && !doc.deleted) return compensated.has(createdActivityId) ? 'undone' : rowsOf([]);
  if (doc.lifecycle.length > 0 ? doc.changedAfter : doc.deleted) return rowsOf([changedAfter(doc)]);
  return rowsOf([{ doc, effect: 'archive', reason: 'created_by_session', target: CREATED_DOC_TARGET, compensatedActivityId: createdActivityId }]);
}

function planExistingDoc(doc: SessionDoc, compensated: ReadonlySet<string>): DocDecision {
  const current = { archived: doc.archived, deleted: doc.deleted };
  const active = !doc.archived && !doc.deleted;
  const text = textState(doc, compensated);
  const revertible = text.rows.length > 0;
  const activeTexts = active ? text.rows : [];
  const textUndone = text.closed && text.open.length === 0;
  const keptText = (): DocDecision => (textUndone ? 'undone' : rowsOf([kept(doc, 'doc_text_kept')]));
  const inactiveNoText = (): DocDecision => (textUndone ? 'undone' : rowsOf([]));
  const last = doc.lifecycle.at(-1);
  if (last === undefined) {
    if (!active) return revertible ? rowsOf([changedAfter(doc)]) : inactiveNoText();
    return revertible ? rowsOf([], text.rows) : keptText();
  }
  if (doc.lifecycle.some((write) => compensated.has(write.activityId))) return active && revertible ? rowsOf([], text.rows) : 'undone';
  if (doc.changedAfter) return rowsOf([changedAfter(doc)], activeTexts);
  const target = stateBeforeSession(doc.lifecycle, current);
  if (sameDocState(target, current)) {
    if (!active) return revertible ? rowsOf([kept(doc, 'doc_text_kept')]) : inactiveNoText();
    return revertible ? rowsOf([], text.rows) : keptText();
  }
  const lifecycle: PlannedDoc = { doc, ...lifecycleUndo(current, target), target, compensatedActivityId: last.activityId };
  if (!revertible) return rowsOf([lifecycle]);
  if (!target.archived && !target.deleted) return rowsOf([lifecycle], text.rows);
  return rowsOf([lifecycle, kept(doc, 'doc_text_kept')]);
}

export function planDocUndo(docs: readonly SessionDoc[], compensated: ReadonlySet<string>): DocUndoPlan {
  const planned: PlannedDoc[] = [];
  const texts: PlannedDocText[] = [];
  const rows: (PlannedDoc | PlannedDocText)[] = [];
  let alreadyUndone = 0;
  for (const doc of docs) {
    const decided = doc.createdActivityId === null ? planExistingDoc(doc, compensated) : planCreatedDoc(doc, doc.createdActivityId, compensated);
    if (decided === 'undone') {
      alreadyUndone += 1;
      continue;
    }
    planned.push(...decided.docs);
    texts.push(...decided.texts);
    rows.push(...decided.docs, ...decided.texts);
  }
  return { docs: planned, texts, rows, alreadyUndone };
}

export interface SessionContainer {
  readonly kind: UndoContainerKind;
  readonly id: string;
  readonly name: string;
  readonly archived: boolean;
  readonly activityId: string;
  readonly depth: number;
}

export type { ContainerChildren };

export interface PlannedContainer {
  readonly container: SessionContainer;
  readonly effect: 'archive' | 'preserve';
  readonly reason: 'created_by_session' | 'container_not_empty';
}

export interface ContainerUndoPlan {
  readonly containers: readonly PlannedContainer[];
  readonly alreadyUndone: number;
}

const BOTTOM_UP: readonly UndoContainerKind[] = ['list', 'folder', 'space'];

export function bottomUpContainers(created: readonly SessionContainer[]): SessionContainer[] {
  return BOTTOM_UP.flatMap((kind) =>
    created
      .filter((entry) => entry.kind === kind)
      .map((entry, index) => ({ entry, index }))
      .sort((a, b) => b.entry.depth - a.entry.depth || a.index - b.index)
      .map(({ entry }) => entry),
  );
}

export function planContainerUndo(
  created: readonly SessionContainer[],
  children: ContainerChildren,
  archivedTaskIds: ReadonlySet<string>,
  archivedDocIds: ReadonlySet<string>,
  compensated: ReadonlySet<string>,
): ContainerUndoPlan {
  const archiving = new Set<string>();
  const counted = { task: (id: string) => !archivedTaskIds.has(id), doc: (id: string) => !archivedDocIds.has(id), container: (id: string) => !archiving.has(id) };
  const containers: PlannedContainer[] = [];
  let alreadyUndone = 0;
  for (const container of bottomUpContainers(created)) {
    if (container.archived) {
      if (compensated.has(container.activityId)) alreadyUndone += 1;
      continue;
    }
    if (containerHasVisibleChild(container.kind, container.id, children, counted)) {
      containers.push({ container, effect: 'preserve', reason: 'container_not_empty' });
    } else {
      archiving.add(container.id);
      containers.push({ container, effect: 'archive', reason: 'created_by_session' });
    }
  }
  return { containers, alreadyUndone };
}
