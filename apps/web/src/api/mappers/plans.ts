import { m } from '@physalis/i18n';
import {
  PlanOutput,
  type PlanLabels,
  type FieldValue,
  type PlanUpdateOperation,
  type PlanOperation as PlanOperationOutput,
  type PlanConflictTask,
} from '@physalis/contracts';
import {
  formatDate,
  PRIORITY_LABEL,
  TASK_TYPE_LABEL,
  formatEstimate,
  formatList,
  type PlanFieldChange,
  type PlanOperation,
  type MutationPlan,
  type PlanState,
  type Actor,
  formatPreciseNumber,
} from '@physalis/ui';

import type { TaskContext } from './tasks';

const EMPTY = m.approvals.emptyValue;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const DESTINATION_STATUS_CODES: readonly string[] = ['status_outside_list', 'status_mapping'];

function lookup<V>(record: Readonly<Record<string, V>>, id: string): V | undefined {
  return Object.hasOwn(record, id) ? record[id] : undefined;
}

function nameIn(names: Readonly<Record<string, string>>, id: string): string {
  return lookup(names, id) ?? id;
}

function orEmpty<T>(value: T | null | undefined, show: (value: T) => string): string {
  return value === null || value === undefined ? EMPTY : show(value);
}

function fieldValueText(labels: PlanLabels, value: FieldValue | null | undefined): string {
  return orEmpty(value, (present) => {
    if (typeof present === 'number') return formatPreciseNumber(present);
    const option = lookup(labels.options, present);
    if (option !== undefined) return option;
    return ISO_DATE.test(present) ? formatDate(present) : present;
  });
}

function tagsText(labels: PlanLabels, tagIds: readonly string[]): string {
  return tagIds.length === 0 ? EMPTY : tagIds.map((id) => nameIn(labels.tags, id)).join(', ');
}

function updateChanges(operation: PlanUpdateOperation, labels: PlanLabels, context: TaskContext): PlanFieldChange[] {
  const { changes, before } = operation;
  const lines: PlanFieldChange[] = [];
  const line = (field: string, from: string, to: string) => lines.push({ field, before: from, after: to });
  const status = (id: string) => nameIn(labels.statuses, id);
  const actor = (id: string) => lookup(labels.actors, id) ?? context.actors.get(id).name;

  if (changes.statusId !== undefined) line(m.approvals.fieldStatus, orEmpty(before.statusId, status), status(changes.statusId));
  if (changes.priority !== undefined) line(m.approvals.fieldPriority, orEmpty(before.priority, (value) => PRIORITY_LABEL[value]), orEmpty(changes.priority, (value) => PRIORITY_LABEL[value]));
  if (changes.taskType !== undefined) line(m.approvals.fieldType, orEmpty(before.taskType, (value) => TASK_TYPE_LABEL[value]), TASK_TYPE_LABEL[changes.taskType]);
  if (changes.startDate !== undefined) line(m.approvals.fieldStart, orEmpty(before.startDate, formatDate), orEmpty(changes.startDate, formatDate));
  if (changes.dueDate !== undefined) line(m.approvals.fieldDue, orEmpty(before.dueDate, formatDate), orEmpty(changes.dueDate, formatDate));
  if (changes.assigneeActorId !== undefined) line(m.approvals.fieldAssignee, orEmpty(before.assigneeActorId, actor), orEmpty(changes.assigneeActorId, actor));
  if (changes.estimateMinutes !== undefined) line(m.approvals.fieldEstimate, orEmpty(before.estimateMinutes, formatEstimate), orEmpty(changes.estimateMinutes, formatEstimate));
  if (before.tagIds !== undefined) {
    const removed = new Set(changes.removeTagIds ?? []);
    const kept = before.tagIds.filter((id) => !removed.has(id));
    const after = [...kept, ...(changes.addTagIds ?? []).filter((id) => !kept.includes(id))];
    line(m.approvals.fieldTags, tagsText(labels, before.tagIds), tagsText(labels, after));
  }
  for (const change of changes.fields ?? []) {
    line(nameIn(labels.fields, change.fieldId), fieldValueText(labels, before.fields?.[change.fieldId]), fieldValueText(labels, change.value));
  }
  return lines;
}

function operationChanges(operation: PlanOperationOutput, labels: PlanLabels, context: TaskContext): PlanFieldChange[] {
  switch (operation.kind) {
    case 'archive':
      return [];
    case 'move': {
      const lines: PlanFieldChange[] = [{ field: m.approvals.fieldList, before: nameIn(labels.lists, operation.fromListId), after: nameIn(labels.lists, operation.toListId) }];
      const from = nameIn(labels.statuses, operation.fromStatusId);
      const to = nameIn(labels.statuses, operation.toStatusId);
      if (from !== to) lines.push({ field: m.approvals.fieldStatus, before: from, after: to });
      return lines;
    }
    case 'update':
      return updateChanges(operation, labels, context);
  }
}

function conflictOf(task: PlanConflictTask, plan: PlanOutput, context: TaskContext): PlanOperation['conflict'] {
  const actorId = task.actorId ?? plan.decidedByActorId ?? plan.agentActorId;
  const detail =
    task.currentRevision === null || task.archived
      ? m.approvals.conflictGone
      : m.approvals.conflictRevision({ from: task.expectedRevision, to: task.currentRevision });
  return { actor: context.actors.get(actorId), at: task.at ?? plan.decidedAt ?? plan.createdAt, detail };
}

function refOf(labels: PlanLabels, taskId: string): string {
  return lookup(labels.tasks, taskId)?.ref ?? taskId;
}

function outcomeText(plan: PlanOutput): string | null {
  const outcome = plan.outcome;
  if (outcome === null) return null;
  const operations = plan.operations.length;
  switch (outcome.kind) {
    case 'applied':
      return m.approvals.appliedOutcome({ operations: outcome.operations, tasks: outcome.tasks, spawned: outcome.spawnedRefs.length });
    case 'conflict': {
      const refs = formatList(outcome.tasks.map((task) => refOf(plan.labels, task.taskId)));
      return m.approvals.conflictOutcome({ refs, changedTasks: outcome.tasks.length, operations });
    }
    case 'failed':
      return plan.kind === 'move' && DESTINATION_STATUS_CODES.includes(outcome.code)
        ? m.approvals.moveDestinationOutcome
        : m.approvals.applyFailedOutcome;
  }
}

const KIND: Record<PlanOutput['kind'], MutationPlan['kind']> = { move: 'move', archive: 'archive', bulk_update: 'bulk-update' };

export function toMutationPlan(plan: PlanOutput, context: TaskContext): MutationPlan {
  const conflicts = new Map(plan.outcome?.kind === 'conflict' ? plan.outcome.tasks.map((task) => [task.taskId, task]) : []);
  const operations = plan.operations.map((operation): PlanOperation => {
    const task = lookup(plan.labels.tasks, operation.taskId);
    const conflict = conflicts.get(operation.taskId);
    return {
      id: operation.taskId,
      kind: operation.kind,
      ref: task?.ref ?? operation.taskId,
      title: task?.title ?? '',
      expectedRevision: operation.expectedRevision,
      changes: operationChanges(operation, plan.labels, context),
      conflict: conflict === undefined ? null : conflictOf(conflict, plan, context),
    };
  });
  const state: PlanState = plan.state;
  const agent: Actor = context.actors.get(plan.agentActorId);
  return {
    id: plan.id,
    title: plan.title,
    kind: KIND[plan.kind],
    session: plan.session.name,
    agent,
    createdAt: plan.createdAt,
    expiresAt: plan.expiresAt,
    state,
    operations,
    hash: plan.hash,
    decidedBy: plan.decidedByActorId === null ? null : context.actors.get(plan.decidedByActorId),
    decidedAt: plan.decidedAt,
    outcome: outcomeText(plan),
  };
}
