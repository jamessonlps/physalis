import { m } from '@physalis/i18n';
import {
  MoveTasksResponse,
  UndoMoveTasksResponse,
  SEARCH_QUERY_MAX_LENGTH,
  SetTaskParentResponse,
  type MoveTasksInput,
  type UndoMoveTasksInput,
} from '@physalis/contracts';

import type { ApiClient } from '../core/client';
import { isApiError, writeFailureOf } from '../core/errors';
import { workspacePath } from '../core/paths';
import type { ListTasksParams } from './list-page';
import { fetchTask } from './tasks';

export interface MoveItem {
  taskId: string;
  expectedRevision: number;
}

export interface MoveTarget {
  toListId: string;
  statusMap?: Record<string, string>;
}

export interface MoveUndoStep {
  taskId: string;
  revision: number;
}

export type MoveFailureReason = 'not-found' | 'same-list' | 'mapping';

export type MoveResult =
  | { ok: true; moved: number; undo: MoveUndoStep[] }
  | { ok: false; reason: MoveFailureReason | 'conflict' }
  | { ok: false; reason: 'failed'; traceId: string | null };

const MAPPING_CODES = new Set(['status_mapping', 'status_outside_list']);

export function toMoveBody(items: readonly MoveItem[], target: MoveTarget): MoveTasksInput {
  return {
    tasks: items.map((item) => ({ taskId: item.taskId, expectedRevision: item.expectedRevision })),
    toListId: target.toListId,
    ...(target.statusMap === undefined
      ? {}
      : { statusMap: Object.entries(target.statusMap).map(([fromStatusId, toStatusId]) => ({ fromStatusId, toStatusId })) }),
  };
}

function moveFailureOf(error: unknown): Exclude<MoveResult, { ok: true }> {
  if (!isApiError(error)) return { ok: false, reason: 'failed', traceId: null };
  const codes = error.issues.map((issue) => issue.code);
  if (error.kind === 'not-found') return { ok: false, reason: 'not-found' };
  if (error.kind === 'conflict' && error.reason === 'revision') return { ok: false, reason: 'conflict' };
  if (error.kind === 'validation' && codes.includes('same_list')) return { ok: false, reason: 'same-list' };
  if (error.kind === 'validation' && codes.some((code) => MAPPING_CODES.has(code))) return { ok: false, reason: 'mapping' };
  return { ok: false, reason: 'failed', traceId: error.traceId };
}

export async function moveTasks(client: ApiClient, workspaceId: string, items: readonly MoveItem[], target: MoveTarget): Promise<MoveResult> {
  try {
    const response = await client.write({
      method: 'POST',
      path: workspacePath(workspaceId, 'tasks', 'move'),
      body: toMoveBody(items, target),
      schema: MoveTasksResponse,
    });
    return { ok: true, moved: response.moved.length, undo: response.moved.map((task) => ({ taskId: task.id, revision: task.revision })) };
  } catch (error) {
    return moveFailureOf(error);
  }
}

export type UndoMoveResult = { ok: true; restored: string[]; kept: string[] } | { ok: false; reason: 'not-found' } | { ok: false; reason: 'failed'; traceId: string | null };

export async function undoMove(client: ApiClient, workspaceId: string, steps: readonly MoveUndoStep[]): Promise<UndoMoveResult> {
  const body: UndoMoveTasksInput = { moves: steps.map((step) => ({ taskId: step.taskId, revision: step.revision })) };
  try {
    const response = await client.write({ method: 'POST', path: workspacePath(workspaceId, 'tasks', 'move', 'undo'), body, schema: UndoMoveTasksResponse });
    return {
      ok: true,
      restored: response.items.filter((item) => item.effect === 'restored').map((item) => item.id),
      kept: response.items.filter((item) => item.effect === 'kept').map((item) => item.id),
    };
  } catch (error) {
    return { ok: false, ...writeFailureOf(error) };
  }
}

export const PARENT_CANDIDATES_PAGE_SIZE = 50;

export function parentCandidatesParams(q: string): ListTasksParams {
  const text = q.trim().slice(0, SEARCH_QUERY_MAX_LENGTH).trim();
  return {
    sort: 'manual',
    priority: [],
    type: [],
    tag: [],
    showClosed: true,
    q: text === '' ? null : text,
    filter: null,
    today: null,
    limit: PARENT_CANDIDATES_PAGE_SIZE,
  };
}

export interface ParentChange {
  task: { id: string; ref: string };
  parent: { id: string; ref: string } | null;
  expectedRevision: number;
}

export type ReparentResult =
  | { ok: true; parentTaskId: string | null; revision: number }
  | { ok: false; reason: 'not-found' | 'conflict' | 'invalid'; message: string }
  | { ok: false; reason: 'failed'; traceId: string | null };

const PARENT_GONE = m.errors.parentGone;

function invalidMessage(code: string, change: ParentChange): string | null {
  const parentRef = change.parent?.ref ?? '';
  const messages: Record<string, string> = {
    parent_outside_list: m.errors.parentOutsideList,
    parent_is_subtask: m.errors.parentIsSubtask({ ref: parentRef }),
    parent_is_self: m.errors.parentIsSelf,
    task_has_subtasks: m.errors.taskHasSubtasks({ ref: change.task.ref }),
    already_root: m.errors.alreadyRoot({ ref: change.task.ref }),
  };
  return messages[code] ?? null;
}

export async function setParent(client: ApiClient, workspaceId: string, change: ParentChange): Promise<ReparentResult> {
  try {
    const response = await client.write({
      method: 'POST',
      path: workspacePath(workspaceId, 'tasks', change.task.id, 'parent'),
      body: { expectedRevision: change.expectedRevision, parentTaskId: change.parent?.id ?? null },
      schema: SetTaskParentResponse,
    });
    return { ok: true, parentTaskId: response.parentTaskId, revision: response.revision };
  } catch (error) {
    if (!isApiError(error)) return { ok: false, reason: 'failed', traceId: null };
    if (error.kind === 'conflict' && error.reason === 'revision') {
      return { ok: false, reason: 'conflict', message: m.errors.taskChangedWhileChoosing({ ref: change.task.ref }) };
    }
    const code = error.kind === 'validation' ? (error.issues[0]?.code ?? '') : '';
    if (code === 'parent_archived') return { ok: false, reason: 'not-found', message: PARENT_GONE };
    const message = invalidMessage(code, change);
    if (message !== null) return { ok: false, reason: 'invalid', message };
    if (error.kind !== 'not-found') return { ok: false, reason: 'failed', traceId: error.traceId };
    const task = await fetchTask(client, workspaceId, change.task.id);
    return { ok: false, reason: 'not-found', message: task === null || task.archivedAt !== null ? m.errors.taskGone : PARENT_GONE };
  }
}

export async function setParentByRef(
  client: ApiClient,
  workspaceId: string,
  change: { task: { id: string; ref: string }; parentRef: string | null; expectedRevision: number },
): Promise<ReparentResult> {
  if (change.parentRef === null) return setParent(client, workspaceId, { task: change.task, parent: null, expectedRevision: change.expectedRevision });
  const parent = await fetchTask(client, workspaceId, change.parentRef);
  if (parent === null || parent.archivedAt !== null) return { ok: false, reason: 'not-found', message: PARENT_GONE };
  return setParent(client, workspaceId, {
    task: change.task,
    parent: { id: parent.id, ref: parent.ref },
    expectedRevision: change.expectedRevision,
  });
}
