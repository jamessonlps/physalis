import {
  formatList,
  plural,
  type BulkChange,
  type MoveRequest,
  type PlanOperation,
  type PlanState,
  type TaskPatch,
} from '@physalis/ui';

import type { ArchivedRef, ArchiveResult, RestoreResult } from '../../../api/endpoints/archive';
import type { BulkResult, BulkUndoResult, BulkUndoStep, CorePatch } from '../../../api/endpoints/bulk';
import type { MoveResult, MoveUndoStep, ReparentResult, UndoMoveResult } from '../../../api/endpoints/organize';
import type { PlanDecisionResult } from '../../../api/endpoints/plans';
import { ARCHIVED_TASK_ACTION, RESTORED_TASK_ACTION, UNDID_MOVE_ACTION } from '../../../api/presenters/activity';
import * as content from './content';
import { appendActivity, getState, mutate, updateTask } from './store';
import { listOf, locationOf } from '../selectors/base';
import type { AppState, PlanPayload, TaskRecord } from './types';

function noteOn(current: AppState, taskId: string, action: string, to: string | null): AppState {
  return appendActivity(current, {
    taskId,
    actorId: current.currentActorId,
    at: current.now,
    kind: 'content',
    changes: [],
    sessionId: null,
    relatedTaskId: null,
    note: { action, to },
  });
}

function replaceTasks(current: AppState, tasks: TaskRecord[]): AppState {
  const next = { ...current.tasks };
  for (const task of tasks) next[task.id] = task;
  return { ...current, tasks: next };
}

export type { BulkResult, BulkSkipped, BulkUndoResult, BulkUndoStep } from '../../../api/endpoints/bulk';

function previousCore(task: TaskRecord, core: CorePatch): CorePatch {
  const before: CorePatch = {};
  if (core.statusId !== undefined) before.statusId = task.statusId;
  if (core.priority !== undefined) before.priority = task.priority;
  if (core.type !== undefined) before.type = task.type;
  if (core.startDate !== undefined) before.startDate = task.startDate;
  if (core.dueDate !== undefined) before.dueDate = task.dueDate;
  if (core.estimateMinutes !== undefined) before.estimateMinutes = task.estimateMinutes;
  if (core.assigneeId !== undefined) before.assigneeId = task.assigneeId;
  return before;
}

function stripPatch(patch: TaskPatch): CorePatch {
  const core: CorePatch = {};
  if (patch.title !== undefined) core.title = patch.title;
  if (patch.descriptionMd !== undefined) core.descriptionMd = patch.descriptionMd;
  if (patch.statusId !== undefined) core.statusId = patch.statusId;
  if (patch.priority !== undefined) core.priority = patch.priority;
  if (patch.type !== undefined) core.type = patch.type;
  if (patch.startDate !== undefined) core.startDate = patch.startDate;
  if (patch.dueDate !== undefined) core.dueDate = patch.dueDate;
  if (patch.estimateMinutes !== undefined) core.estimateMinutes = patch.estimateMinutes;
  if (patch.assigneeId !== undefined) core.assigneeId = patch.assigneeId;
  return core;
}

export function bulkChange(items: { id: string; revision: number }[], change: BulkChange): BulkResult {
  const result: BulkResult = { changed: 0, skipped: [], undo: [], spawned: [], failure: null };
  const core = stripPatch(change.patch);
  const hasCore = Object.keys(core).length > 0;
  for (const item of items) {
    const task = getState().tasks[item.id];
    if (!task || task.archived) {
      result.skipped.push({ ref: task?.ref ?? item.id, reason: 'not-found' });
      continue;
    }
    if (task.revision !== item.revision) {
      result.skipped.push({ ref: task.ref, reason: 'conflict' });
      continue;
    }
    const step: BulkUndoStep = { taskId: task.id, afterRevision: task.revision, core: previousCore(task, core) };
    if (hasCore) {
      const outcome = updateTask(task.id, core, item.revision);
      if (!outcome.ok) {
        result.skipped.push({ ref: task.ref, reason: outcome.reason === 'conflict' ? 'conflict' : 'not-found' });
        continue;
      }
      if (outcome.spawnedRef !== undefined) {
        result.spawned.push(outcome.spawnedRef);
        step.spawnedRef = outcome.spawnedRef;
      }
    }
    const nextTags = [
      ...task.tagIds.filter((id) => !(change.removeTagIds ?? []).includes(id)),
      ...(change.addTagIds ?? []).filter((id) => !task.tagIds.includes(id)),
    ];
    if (change.addTagIds !== undefined || change.removeTagIds !== undefined) {
      step.tagIds = task.tagIds;
      content.setTaskTags(task.id, nextTags);
    }
    if (change.patch.fields !== undefined) {
      step.fields = Object.fromEntries(Object.keys(change.patch.fields).map((id) => [id, task.fieldValues[id] ?? null]));
      content.setTaskFields(task.id, change.patch.fields);
    }
    step.afterRevision = getState().tasks[task.id]?.revision ?? step.afterRevision;
    result.changed += 1;
    result.undo.push(step);
  }
  return result;
}

export function undoBulkChange(steps: BulkUndoStep[]): BulkUndoResult {
  const result: BulkUndoResult = { restored: 0, kept: 0, occurrences: 0, failure: null };
  for (const step of steps) {
    if (step.spawnedRef !== undefined) result.occurrences += 1;
    const task = getState().tasks[step.taskId];
    if (!task || task.archived || task.revision !== step.afterRevision) {
      result.kept += 1;
      continue;
    }
    if (Object.keys(step.core).length > 0) updateTask(step.taskId, step.core, step.afterRevision);
    if (step.tagIds !== undefined) content.setTaskTags(step.taskId, step.tagIds);
    if (step.fields !== undefined) content.setTaskFields(step.taskId, step.fields);
    result.restored += 1;
  }
  return result;
}

function withSubtasks(current: AppState, ids: string[]): TaskRecord[] {
  const picked = new Set(ids);
  return Object.values(current.tasks).filter(
    (task) => picked.has(task.id) || (task.parentId !== null && picked.has(task.parentId)),
  );
}

function refsOf(state: AppState, ids: readonly string[]): ArchivedRef[] {
  return ids.flatMap((id) => {
    const task = state.tasks[id];
    return task ? [{ id, ref: task.ref, revision: task.revision }] : [];
  });
}

export function archiveTasks(ids: string[]): ArchiveResult {
  const archived: string[] = [];
  mutate((current) => {
    let next = current;
    const targets = withSubtasks(current, ids).filter((task) => !task.archived);
    next = replaceTasks(
      next,
      targets.map((task) => ({
        ...task,
        archived: true,
        archivedAt: current.now,
        archivedBy: current.currentActorId,
        revision: task.revision + 1,
      })),
    );
    for (const task of targets) {
      next = noteOn(next, task.id, ARCHIVED_TASK_ACTION, null);
      archived.push(task.id);
    }
    return next;
  });
  if (archived.length === 0) return { ok: false, reason: ids.some((id) => getState().tasks[id] !== undefined) ? 'already-archived' : 'not-found' };
  return { ok: true, archived: refsOf(getState(), archived) };
}

export function restoreTasks(ids: string[]): RestoreResult {
  const state = getState();
  const known = ids.flatMap((id) => (state.tasks[id] ? [state.tasks[id]] : []));
  if (known.length === 0) return { ok: false, reason: 'not-found' };
  if (known.every((task) => !task.archived)) return { ok: false, reason: 'not-archived' };
  if (known.some((task) => task.archived && task.parentId !== null && state.tasks[task.parentId]?.archived === true && !ids.includes(task.parentId))) {
    return { ok: false, reason: 'parent-archived' };
  }
  const restored: string[] = [];
  mutate((current) => {
    const stamps = new Map(ids.flatMap((id) => (current.tasks[id]?.archivedAt ? [[id, current.tasks[id].archivedAt] as const] : [])));
    const targets = Object.values(current.tasks).filter(
      (task) =>
        task.archived &&
        (stamps.has(task.id) || (task.parentId !== null && stamps.has(task.parentId) && task.archivedAt === stamps.get(task.parentId))),
    );
    let next = replaceTasks(
      current,
      targets.map((task) => ({ ...task, archived: false, archivedAt: null, archivedBy: null, revision: task.revision + 1 })),
    );
    for (const task of targets) {
      next = noteOn(next, task.id, RESTORED_TASK_ACTION, null);
      restored.push(task.id);
    }
    return next;
  });
  return { ok: true, restored: refsOf(getState(), restored) };
}

interface MoveMemory {
  listId: string;
  statusId: string;
  parentId: string | null;
  position: number;
}

const moveMemory = new Map<string, MoveMemory>();

function memoryKey(taskId: string, revision: number): string {
  return `${taskId}:${String(revision)}`;
}

type MoveFailure = 'not-found' | 'same-list' | 'mapping';

function planMove(state: AppState, taskIds: string[], request: MoveRequest): { moving: TaskRecord[]; rootIds: Set<string> } | MoveFailure {
  const destination = listOf(state, request.toListId);
  if (!destination) return 'not-found';
  const roots = taskIds.flatMap((id) => {
    const task = state.tasks[id];
    return task && !task.archived ? [task] : [];
  });
  if (roots.length === 0) return 'not-found';
  if (roots.some((task) => task.listId === request.toListId)) return 'same-list';
  const rootIds = new Set(roots.map((task) => task.id));
  const moving = Object.values(state.tasks).filter(
    (task) => !task.archived && (rootIds.has(task.id) || (task.parentId !== null && rootIds.has(task.parentId))),
  );
  for (const task of moving) {
    if (!destination.statuses.some((status) => status.id === request.statusMap[task.statusId])) return 'mapping';
  }
  return { moving, rootIds };
}

export function checkMove(taskIds: string[], request: MoveRequest): MoveFailure | null {
  const planned = planMove(getState(), taskIds, request);
  return typeof planned === 'string' ? planned : null;
}

export function moveTasks(taskIds: string[], request: MoveRequest): MoveResult {
  const state = getState();
  const planned = planMove(state, taskIds, request);
  if (typeof planned === 'string') return { ok: false, reason: planned };
  const { moving, rootIds } = planned;

  const undo: MoveUndoStep[] = [];
  let top = Object.values(state.tasks)
    .filter((task) => task.listId === request.toListId)
    .reduce((max, task) => Math.max(max, task.position), 0);
  mutate((current) => {
    let next = current;
    const moved = moving
      .sort((a, b) => a.position - b.position)
      .map((task) => {
        top += 1024;
        return {
          ...task,
          listId: request.toListId,
          statusId: request.statusMap[task.statusId] ?? task.statusId,
          parentId: task.parentId !== null && rootIds.has(task.parentId) ? task.parentId : null,
          position: top,
          revision: task.revision + 1,
          updatedBy: current.currentActorId,
          updatedAt: current.now,
        };
      });
    next = replaceTasks(next, moved);
    for (const task of moving) {
      const after = next.tasks[task.id];
      if (after) {
        moveMemory.set(memoryKey(task.id, after.revision), { listId: task.listId, statusId: task.statusId, parentId: task.parentId, position: task.position });
        undo.push({ taskId: task.id, revision: after.revision });
      }
      next = noteOn(next, task.id, `moved the task from ${locationOf(current, task.listId)} to`, locationOf(next, request.toListId));
    }
    return next;
  });
  return { ok: true, moved: moving.length, undo };
}

export function undoMove(steps: MoveUndoStep[]): UndoMoveResult {
  const restored: string[] = [];
  const kept: string[] = [];
  mutate((current) => {
    let next = current;
    for (const step of steps) {
      const task = next.tasks[step.taskId];
      const before = moveMemory.get(memoryKey(step.taskId, step.revision));
      if (!task || !before || task.revision !== step.revision) {
        kept.push(step.taskId);
        continue;
      }
      next = replaceTasks(next, [
        { ...task, listId: before.listId, statusId: before.statusId, parentId: before.parentId, position: before.position, revision: task.revision + 1, updatedBy: current.currentActorId, updatedAt: current.now },
      ]);
      next = noteOn(next, step.taskId, UNDID_MOVE_ACTION, locationOf(next, before.listId));
      moveMemory.delete(memoryKey(step.taskId, step.revision));
      restored.push(step.taskId);
    }
    return next;
  });
  return { ok: true, restored, kept };
}

export function setParent(taskId: string, parentId: string | null, expectedRevision: number): ReparentResult {
  const state = getState();
  const task = state.tasks[taskId];
  if (!task || task.archived) return { ok: false, reason: 'not-found', message: 'The task no longer exists.' };
  if (task.revision !== expectedRevision) {
    return { ok: false, reason: 'conflict', message: `${task.ref} changed while you were choosing. Open the task and try again.` };
  }
  let parentLabel: string | null = null;
  if (parentId !== null) {
    const parent = state.tasks[parentId];
    if (!parent || parent.archived) return { ok: false, reason: 'not-found', message: 'The parent task no longer exists.' };
    if (parent.listId !== task.listId) return { ok: false, reason: 'invalid', message: 'The parent task must be in the same list.' };
    if (parent.parentId !== null) return { ok: false, reason: 'invalid', message: `${parent.ref} is already a subtask: a subtask can't have subtasks.` };
    if (parent.id === task.id) return { ok: false, reason: 'invalid', message: "A task can't be its own parent." };
    if (Object.values(state.tasks).some((item) => item.parentId === task.id && !item.archived)) {
      return { ok: false, reason: 'invalid', message: `${task.ref} has subtasks: promote or move them first.` };
    }
    parentLabel = `${parent.ref} ${parent.title}`;
  } else if (task.parentId === null) {
    return { ok: false, reason: 'invalid', message: `${task.ref} is already a top-level task in the list.` };
  }
  mutate((current) => {
    const fresh = current.tasks[taskId];
    if (!fresh) return current;
    const next = replaceTasks(current, [
      { ...fresh, parentId, revision: fresh.revision + 1, updatedBy: current.currentActorId, updatedAt: current.now },
    ]);
    return noteOn(next, taskId, parentId === null ? 'promoted the subtask to a list task' : 'made the task a subtask of', parentLabel);
  });
  return { ok: true, parentTaskId: parentId, revision: task.revision + 1 };
}

function replacePlan(current: AppState, planId: string, patch: Partial<AppState['plans'][number]['plan']>): AppState {
  return {
    ...current,
    plans: current.plans.map((record) => (record.plan.id === planId ? { ...record, plan: { ...record.plan, ...patch } } : record)),
  };
}

function decided(state: PlanState, changed: boolean): PlanDecisionResult {
  return { ok: true, state, changed };
}

const PLAN_NOT_FOUND: PlanDecisionResult = { ok: false, reason: 'not-found' };

export function rejectPlan(planId: string): PlanDecisionResult {
  const state = getState();
  const record = state.plans.find((item) => item.plan.id === planId);
  if (record === undefined) return PLAN_NOT_FOUND;
  if (record.plan.state !== 'pending') return decided(record.plan.state, false);
  if (Date.parse(record.plan.expiresAt) <= Date.parse(state.now)) {
    mutate((current) => replacePlan(current, planId, { state: 'expired' }));
    return decided('expired', true);
  }
  mutate((current) =>
    replacePlan(current, planId, { state: 'rejected', decidedBy: current.actors[current.currentActorId] ?? null, decidedAt: current.now }),
  );
  return decided('rejected', true);
}

function applyPayload(payload: PlanPayload, operation: PlanOperation): void {
  switch (payload.kind) {
    case 'archive':
      archiveTasks([payload.taskId]);
      break;
    case 'move':
      moveTasks([payload.taskId], { toListId: payload.toListId, statusMap: payload.statusMap });
      break;
    case 'update': {
      const core = stripPatch(payload.patch);
      if (Object.keys(core).length > 0) updateTask(payload.taskId, core, operation.expectedRevision);
      if (payload.patch.tagIds !== undefined) content.setTaskTags(payload.taskId, payload.patch.tagIds);
      if (payload.patch.fields !== undefined) content.setTaskFields(payload.taskId, payload.patch.fields);
      break;
    }
  }
}

export function approvePlan(planId: string): PlanDecisionResult {
  const state = getState();
  const record = state.plans.find((item) => item.plan.id === planId);
  if (!record) return PLAN_NOT_FOUND;
  if (record.plan.state !== 'pending') return decided(record.plan.state, false);
  if (Date.parse(record.plan.expiresAt) <= Date.parse(state.now)) {
    mutate((current) => replacePlan(current, planId, { state: 'expired' }));
    return decided('expired', true);
  }

  const operations = record.plan.operations.map((operation) => {
    const payload = record.payloads[operation.id];
    const task = payload ? state.tasks[payload.taskId] : undefined;
    if (!payload || !task || task.archived) {
      return { ...operation, conflict: { actor: state.actors[state.currentActorId] ?? { id: '', name: 'You', kind: 'human' as const }, at: state.now, detail: 'the task was archived or no longer exists.' } };
    }
    if (task.revision === operation.expectedRevision) return operation;
    const author = state.actors[task.updatedBy];
    return {
      ...operation,
      conflict: {
        actor: author ?? { id: task.updatedBy, name: 'Someone', kind: 'human' as const },
        at: task.updatedAt,
        detail: `the task went from revision ${String(operation.expectedRevision)} to a ${String(task.revision)}.`,
      },
    };
  });

  const conflicts = operations.filter((operation) => operation.conflict !== null);
  const decidedBy = state.actors[state.currentActorId] ?? null;
  if (conflicts.length > 0) {
    const refs = formatList(conflicts.map((operation) => operation.ref));
    mutate((current) =>
      replacePlan(current, planId, {
        state: 'conflict',
        operations,
        decidedBy,
        decidedAt: current.now,
        outcome: `${refs} ${conflicts.length === 1 ? 'changed' : 'changed'} after the plan was proposed. None of the ${plural(operations.length, 'operation', 'operations')} was applied. Ask the agent for a new plan, with the current revisions.`,
      }),
    );
    return decided('conflict', true);
  }

  const blocked = operations.find((operation) => {
    const payload = record.payloads[operation.id];
    return payload?.kind === 'move' && checkMove([payload.taskId], { toListId: payload.toListId, statusMap: payload.statusMap }) !== null;
  });
  if (blocked) {
    mutate((current) =>
      replacePlan(current, planId, {
        state: 'failed',
        decidedBy,
        decidedAt: current.now,
        outcome: `Couldn't move ${blocked.ref}: the destination has no status for all the tasks. Nothing was changed. Ask the agent for a new plan.`,
      }),
    );
    return decided('failed', true);
  }

  for (const operation of operations) {
    const payload = record.payloads[operation.id];
    if (payload) applyPayload(payload, operation);
  }
  const tasks = new Set(operations.map((operation) => operation.ref)).size;
  mutate((current) =>
    replacePlan(current, planId, {
      state: 'applied',
      decidedBy,
      decidedAt: current.now,
      outcome: `${plural(operations.length, 'operation applied', 'operations applied')} in ${plural(tasks, 'task', 'tasks')}.`,
    }),
  );
  return decided('applied', true);
}
