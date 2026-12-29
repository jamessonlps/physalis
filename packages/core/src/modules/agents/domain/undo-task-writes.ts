import {
  ADD_ATTACHMENT_OPERATION,
  ADD_LINK_OPERATION,
  Recurrence,
  REMOVE_ATTACHMENT_OPERATION,
  REMOVE_LINK_OPERATION,
  TaskLinkRelation,
  type UndoEffect,
  type UndoReason,
} from '@physalis/contracts';
import { z } from 'zod';
import { linkEnds, type LinkEnds } from '../../task-content/domain/task-links.ts';
import { sameRecurrence, SET_RECURRENCE_OPERATION } from '../../tasks/domain/recurrence.ts';
import { ADD_REMINDER_OPERATION, REMOVE_REMINDER_OPERATION } from '../../reminders/domain/reminder.ts';

export const TASK_WRITE_UNDO_OPERATIONS = [
  ADD_LINK_OPERATION,
  REMOVE_LINK_OPERATION,
  SET_RECURRENCE_OPERATION,
  ADD_REMINDER_OPERATION,
  REMOVE_REMINDER_OPERATION,
  ADD_ATTACHMENT_OPERATION,
  REMOVE_ATTACHMENT_OPERATION,
] as const;

export interface TaskWriteActivity {
  readonly id: string;
  readonly operation: string;
  readonly itemId: string;
  readonly itemType?: 'task' | 'doc';
  readonly before: unknown;
  readonly after: unknown;
}

const LinkPayload = z.object({ linkId: z.uuid(), relation: TaskLinkRelation, otherKind: z.enum(['task', 'doc']).optional() });
const ReminderPayload = z.object({ reminderId: z.uuid() });
const AttachmentPayload = z.object({ attachmentId: z.uuid(), fileId: z.uuid(), name: z.string() });

export type TaskWriteAction =
  | { readonly kind: 'remove_link'; readonly linkId: string; readonly taskId: string; readonly otherKind: 'task' | 'doc' }
  | { readonly kind: 'recreate_link'; readonly taskId: string; readonly otherId: string; readonly otherKind: 'task' | 'doc'; readonly relation: TaskLinkRelation }
  | { readonly kind: 'set_recurrence'; readonly taskId: string; readonly recurrence: Recurrence | null }
  | { readonly kind: 'remove_reminder'; readonly reminderId: string }
  | { readonly kind: 'restore_reminder'; readonly reminderId: string }
  | { readonly kind: 'remove_attachment'; readonly ownerId: string; readonly ownerType: 'task' | 'doc'; readonly attachmentId: string; readonly fileId: string; readonly name: string }
  | { readonly kind: 'recreate_attachment'; readonly ownerId: string; readonly ownerType: 'task' | 'doc'; readonly fileId: string; readonly name: string };

export type TaskWriteSubject =
  | { readonly kind: 'link'; readonly relation: TaskLinkRelation; readonly otherId: string | null; readonly otherKind: 'task' | 'doc' }
  | { readonly kind: 'reminder'; readonly reminderId: string }
  | { readonly kind: 'recurrence'; readonly before: Recurrence | null }
  | { readonly kind: 'attachment'; readonly name: string };

export interface PlannedTaskWrite {
  readonly taskId: string;
  readonly ownerType?: 'task' | 'doc';
  readonly effect: Exclude<UndoEffect, 'delete' | 'archive'>;
  readonly reason: UndoReason;
  readonly subject: TaskWriteSubject;
  readonly compensatedActivityId: string;
  readonly action: TaskWriteAction | null;
}

export interface LinkToRecreate {
  readonly linkId: string;
  readonly taskId: string;
  readonly otherId: string;
  readonly otherKind: 'task' | 'doc';
  readonly relation: TaskLinkRelation;
}

export type RecreateRefusal = 'links_limit' | 'already_linked' | 'opposite_link' | 'would_cycle';

export function attachmentPairKey(ownerId: string, fileId: string): string {
  return `${ownerId}:${fileId}`;
}

export interface TaskWritesState {
  readonly tasks: ReadonlyMap<string, { readonly gone: boolean }>;
  readonly docs?: ReadonlyMap<string, { readonly gone: boolean }>;
  readonly links: ReadonlySet<string>;
  readonly refusals: ReadonlyMap<string, RecreateRefusal | null>;
  readonly recurrences: ReadonlyMap<string, Recurrence | null>;
  readonly reminders: ReadonlyMap<string, { readonly removed: boolean; readonly due: boolean }>;
  readonly attachments: ReadonlyMap<string, { readonly activeAttachmentId: string | null; readonly fileAvailable: boolean }>;
  readonly compensated: ReadonlySet<string>;
  readonly settled: ReadonlySet<string>;
}

interface LinkGroup {
  readonly linkId: string;
  readonly taskId: string;
  readonly relation: TaskLinkRelation;
  readonly otherKind: 'task' | 'doc';
  otherId: string | null;
  readonly initiallyThere: boolean;
  finallyThere: boolean;
  activityId: string;
}

function linkGroups(activities: readonly TaskWriteActivity[]): Map<string, LinkGroup> {
  const groups = new Map<string, LinkGroup>();
  const docEnds = new Map<string, string>();
  for (const entry of activities) {
    if (entry.operation !== ADD_LINK_OPERATION && entry.operation !== REMOVE_LINK_OPERATION) continue;
    const added = entry.operation === ADD_LINK_OPERATION;
    const payload = LinkPayload.parse(added ? entry.after : entry.before);
    if (entry.itemType === 'doc') {
      docEnds.set(payload.linkId, entry.itemId);
      continue;
    }
    const known = groups.get(payload.linkId);
    if (known === undefined) {
      groups.set(payload.linkId, {
        linkId: payload.linkId,
        taskId: entry.itemId,
        relation: payload.relation,
        otherKind: payload.otherKind ?? 'task',
        otherId: null,
        initiallyThere: !added,
        finallyThere: added,
        activityId: entry.id,
      });
      continue;
    }
    known.finallyThere = added;
    if (entry.itemId === known.taskId) known.activityId = entry.id;
    else known.otherId = entry.itemId;
  }
  for (const [linkId, docId] of docEnds) {
    const group = groups.get(linkId);
    if (group?.otherKind === 'doc') group.otherId = docId;
  }
  return groups;
}

function touchesSettled(group: Pick<LinkGroup, 'taskId' | 'otherId'>, settled: ReadonlySet<string>): boolean {
  return settled.has(group.taskId) || (group.otherId !== null && settled.has(group.otherId));
}

export function linksToRemove(activities: readonly TaskWriteActivity[], existing: ReadonlySet<string>, settled: ReadonlySet<string>): string[] {
  return [...linkGroups(activities).values()]
    .filter((group) => !group.initiallyThere && group.finallyThere && existing.has(group.linkId) && !touchesSettled(group, settled))
    .map((group) => group.linkId);
}

export function linkMayComeBack(link: Pick<LinkToRecreate, 'taskId' | 'otherId' | 'otherKind'>, state: Pick<TaskWritesState, 'tasks' | 'docs' | 'settled'>): boolean {
  return !isGone(state, link.taskId) && !isOtherEndGone(state, link) && !touchesSettled(link, state.settled);
}

export function linksToRecreate(activities: readonly TaskWriteActivity[]): LinkToRecreate[] {
  return [...linkGroups(activities).values()].flatMap((group) =>
    group.initiallyThere && !group.finallyThere && group.otherId !== null
      ? [{ linkId: group.linkId, taskId: group.taskId, otherId: group.otherId, otherKind: group.otherKind, relation: group.relation }]
      : [],
  );
}

export function recreatedEnds(link: Pick<LinkToRecreate, 'taskId' | 'otherId' | 'relation'>): LinkEnds {
  return linkEnds(link.relation, link.taskId, link.otherId);
}

export function docLinkItemIds(activities: readonly TaskWriteActivity[]): string[] {
  return [...linkGroups(activities).values()].flatMap((group) => (group.otherKind === 'doc' && group.otherId !== null ? [group.taskId, group.otherId] : []));
}

export function touchedLinkIds(activities: readonly TaskWriteActivity[]): string[] {
  return [...linkGroups(activities).keys()];
}

export function touchedReminderIds(activities: readonly TaskWriteActivity[]): string[] {
  const ids = activities.flatMap((entry) => {
    if (entry.operation === ADD_REMINDER_OPERATION) return [ReminderPayload.parse(entry.after).reminderId];
    if (entry.operation === REMOVE_REMINDER_OPERATION) return [ReminderPayload.parse(entry.before).reminderId];
    return [];
  });
  return [...new Set(ids)];
}

export function recurrenceTaskIds(activities: readonly TaskWriteActivity[]): string[] {
  return [...new Set(activities.filter((entry) => entry.operation === SET_RECURRENCE_OPERATION).map((entry) => entry.itemId))];
}

function isAttachmentOp(operation: string): boolean {
  return operation === ADD_ATTACHMENT_OPERATION || operation === REMOVE_ATTACHMENT_OPERATION;
}

export function touchedAttachmentFiles(
  activities: readonly TaskWriteActivity[],
): Array<{ readonly ownerId: string; readonly fileId: string }> {
  const seen = new Set<string>();
  const out: Array<{ readonly ownerId: string; readonly fileId: string }> = [];
  for (const entry of activities) {
    if (!isAttachmentOp(entry.operation)) continue;
    const { fileId } = AttachmentPayload.parse(entry.operation === ADD_ATTACHMENT_OPERATION ? entry.after : entry.before);
    const key = attachmentPairKey(entry.itemId, fileId);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ownerId: entry.itemId, fileId });
  }
  return out;
}

export function taskWriteTaskIds(activities: readonly TaskWriteActivity[]): string[] {
  const ids = new Set<string>();
  for (const entry of activities) {
    if (entry.itemType === 'doc') continue;
    ids.add(entry.itemId);
  }
  return [...ids];
}

export function touchedDocIds(activities: readonly TaskWriteActivity[]): string[] {
  const ids = new Set<string>();
  for (const entry of activities) {
    if (entry.itemType === 'doc') ids.add(entry.itemId);
  }
  return [...ids];
}

const RecurrenceValue = Recurrence.nullable();

interface Planned {
  readonly rows: PlannedTaskWrite[];
  undone: number;
}

function isGone(state: Pick<TaskWritesState, 'tasks'>, taskId: string | null): boolean {
  return taskId === null || state.tasks.get(taskId)?.gone !== false;
}

function isOtherEndGone(state: Pick<TaskWritesState, 'tasks' | 'docs'>, end: { readonly otherId: string; readonly otherKind: 'task' | 'doc' }): boolean {
  return end.otherKind === 'doc' ? state.docs?.get(end.otherId)?.gone !== false : isGone(state, end.otherId);
}

function planLinks(activities: readonly TaskWriteActivity[], state: TaskWritesState, planned: Planned): void {
  for (const group of linkGroups(activities).values()) {
    if (group.initiallyThere === group.finallyThere || touchesSettled(group, state.settled)) continue;
    if (state.compensated.has(group.activityId)) {
      planned.undone += 1;
      continue;
    }
    const row = (effect: PlannedTaskWrite['effect'], reason: UndoReason, action: TaskWriteAction | null): PlannedTaskWrite => ({
      taskId: group.taskId,
      effect,
      reason,
      subject: { kind: 'link', relation: group.relation, otherId: group.otherId, otherKind: group.otherKind },
      compensatedActivityId: group.activityId,
      action,
    });
    if (group.finallyThere) {
      if (state.links.has(group.linkId)) planned.rows.push(row('restore', 'link_added_by_session', { kind: 'remove_link', linkId: group.linkId, taskId: group.taskId, otherKind: group.otherKind }));
      continue;
    }
    const { otherId } = group;
    if (otherId === null || isGone(state, group.taskId) || isOtherEndGone(state, { otherId, otherKind: group.otherKind })) {
      const docIsTheGoneOne = group.otherKind === 'doc' && !isGone(state, group.taskId);
      planned.rows.push(row('conflict', docIsTheGoneOne ? 'doc_gone' : 'task_gone', null));
      continue;
    }
    const refusal = state.refusals.get(group.linkId) ?? null;
    if (refusal === 'already_linked') continue;
    if (refusal !== null) planned.rows.push(row('conflict', refusal, null));
    else planned.rows.push(row('restore', 'link_removed_by_session', { kind: 'recreate_link', taskId: group.taskId, otherId, otherKind: group.otherKind, relation: group.relation }));
  }
}

function planRecurrences(activities: readonly TaskWriteActivity[], state: TaskWritesState, planned: Planned): void {
  const groups = new Map<string, { first: Recurrence | null; last: Recurrence | null; activityId: string }>();
  for (const entry of activities) {
    if (entry.operation !== SET_RECURRENCE_OPERATION) continue;
    const known = groups.get(entry.itemId);
    const after = RecurrenceValue.parse(entry.after);
    groups.set(entry.itemId, { first: known === undefined ? RecurrenceValue.parse(entry.before) : known.first, last: after, activityId: entry.id });
  }
  for (const [taskId, group] of groups) {
    if (sameRecurrence(group.first, group.last) || state.settled.has(taskId)) continue;
    if (state.compensated.has(group.activityId)) {
      planned.undone += 1;
      continue;
    }
    const base = { taskId, subject: { kind: 'recurrence', before: group.first } as const, compensatedActivityId: group.activityId };
    if (isGone(state, taskId)) planned.rows.push({ ...base, effect: 'conflict', reason: 'task_gone', action: null });
    else if (!sameRecurrence(state.recurrences.get(taskId) ?? null, group.last)) planned.rows.push({ ...base, effect: 'preserve', reason: 'changed_after_session', action: null });
    else planned.rows.push({ ...base, effect: 'restore', reason: 'recurrence_by_session', action: { kind: 'set_recurrence', taskId, recurrence: group.first } });
  }
}

function planReminders(activities: readonly TaskWriteActivity[], state: TaskWritesState, planned: Planned): void {
  const groups = new Map<string, { taskId: string; initiallyThere: boolean; finallyThere: boolean; activityId: string }>();
  for (const entry of activities) {
    if (entry.operation !== ADD_REMINDER_OPERATION && entry.operation !== REMOVE_REMINDER_OPERATION) continue;
    const added = entry.operation === ADD_REMINDER_OPERATION;
    const { reminderId } = ReminderPayload.parse(added ? entry.after : entry.before);
    const known = groups.get(reminderId);
    groups.set(reminderId, { taskId: entry.itemId, initiallyThere: known === undefined ? !added : known.initiallyThere, finallyThere: added, activityId: entry.id });
  }
  for (const [reminderId, group] of groups) {
    if (group.initiallyThere === group.finallyThere || state.settled.has(group.taskId)) continue;
    if (state.compensated.has(group.activityId)) {
      planned.undone += 1;
      continue;
    }
    const now = state.reminders.get(reminderId);
    if (now === undefined) continue;
    const base = { taskId: group.taskId, subject: { kind: 'reminder', reminderId } as const, compensatedActivityId: group.activityId };
    if (group.finallyThere) {
      if (!now.removed) planned.rows.push({ ...base, effect: 'restore', reason: 'reminder_added_by_session', action: { kind: 'remove_reminder', reminderId } });
      continue;
    }
    if (!now.removed) continue;
    if (isGone(state, group.taskId)) planned.rows.push({ ...base, effect: 'conflict', reason: 'task_gone', action: null });
    else if (now.due) planned.rows.push({ ...base, effect: 'preserve', reason: 'reminder_past', action: null });
    else planned.rows.push({ ...base, effect: 'restore', reason: 'reminder_removed_by_session', action: { kind: 'restore_reminder', reminderId } });
  }
}

function isOwnerGone(state: Pick<TaskWritesState, 'tasks' | 'docs'>, ownerType: 'task' | 'doc', ownerId: string): boolean {
  if (ownerType === 'doc') return state.docs?.get(ownerId)?.gone !== false;
  return isGone(state, ownerId);
}

interface AttachmentGroup {
  readonly ownerId: string;
  readonly ownerType: 'task' | 'doc';
  readonly fileId: string;
  readonly name: string;
  readonly initiallyThere: boolean;
  finallyThere: boolean;
  lastAttachmentId: string;
  activityId: string;
}

function planAttachments(activities: readonly TaskWriteActivity[], state: TaskWritesState, planned: Planned): void {
  const groups = new Map<string, AttachmentGroup>();
  for (const entry of activities) {
    if (!isAttachmentOp(entry.operation)) continue;
    const added = entry.operation === ADD_ATTACHMENT_OPERATION;
    const payload = AttachmentPayload.parse(added ? entry.after : entry.before);
    const ownerType = entry.itemType === 'doc' ? 'doc' : 'task';
    const key = attachmentPairKey(entry.itemId, payload.fileId);
    const known = groups.get(key);
    if (known === undefined) {
      groups.set(key, {
        ownerId: entry.itemId,
        ownerType,
        fileId: payload.fileId,
        name: payload.name,
        initiallyThere: !added,
        finallyThere: added,
        lastAttachmentId: payload.attachmentId,
        activityId: entry.id,
      });
      continue;
    }
    known.finallyThere = added;
    known.lastAttachmentId = payload.attachmentId;
    known.activityId = entry.id;
  }
  for (const group of groups.values()) {
    if (group.initiallyThere === group.finallyThere || state.settled.has(group.ownerId)) continue;
    if (state.compensated.has(group.activityId)) {
      planned.undone += 1;
      continue;
    }
    const now = state.attachments.get(attachmentPairKey(group.ownerId, group.fileId));
    if (now === undefined) continue;
    const base = { taskId: group.ownerId, ownerType: group.ownerType, subject: { kind: 'attachment', name: group.name } as const, compensatedActivityId: group.activityId };
    if (group.finallyThere) {
      if (now.activeAttachmentId === group.lastAttachmentId) {
        planned.rows.push({
          ...base,
          effect: 'restore',
          reason: 'attachment_added_by_session',
          action: {
            kind: 'remove_attachment',
            ownerId: group.ownerId,
            ownerType: group.ownerType,
            attachmentId: group.lastAttachmentId,
            fileId: group.fileId,
            name: group.name,
          },
        });
      }
      continue;
    }
    if (now.activeAttachmentId !== null) continue;
    if (isOwnerGone(state, group.ownerType, group.ownerId)) {
      planned.rows.push({ ...base, effect: 'conflict', reason: group.ownerType === 'doc' ? 'doc_gone' : 'task_gone', action: null });
    } else if (!now.fileAvailable) {
      planned.rows.push({ ...base, effect: 'conflict', reason: 'file_gone', action: null });
    } else {
      planned.rows.push({
        ...base,
        effect: 'restore',
        reason: 'attachment_removed_by_session',
        action: {
          kind: 'recreate_attachment',
          ownerId: group.ownerId,
          ownerType: group.ownerType,
          fileId: group.fileId,
          name: group.name,
        },
      });
    }
  }
}

export interface TaskWritesPlan {
  readonly items: readonly PlannedTaskWrite[];
  readonly alreadyUndone: number;
}

export function planTaskWritesUndo(activities: readonly TaskWriteActivity[], state: TaskWritesState): TaskWritesPlan {
  const planned: Planned = { rows: [], undone: 0 };
  planLinks(activities, state, planned);
  planRecurrences(activities, state, planned);
  planReminders(activities, state, planned);
  planAttachments(activities, state, planned);
  return { items: planned.rows, alreadyUndone: planned.undone };
}
