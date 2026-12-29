import {
  conflict,
  DeleteTaskInput,
  ListTrashInput,
  notFound,
  TaskId,
  TRASH_ERROR_CODES,
  TRASH_RETENTION_DAYS,
  validation,
  type TaskRef,
} from '@physalis/contracts';
import { z } from 'zod';
import { decodeCursor } from '../../../shared/domain/index.ts';
import { ArchivedCursorKey } from './cursor.ts';
import { DomainFailure, parseOrFail } from '../../../shared/domain/index.ts';
import { comparePositions } from '../../../shared/domain/index.ts';
import { requestHash } from '../../../shared/domain/index.ts';
import { firstOfGroup, type RankedStatus } from '../../hierarchy/domain/statuses.ts';

export const DELETE_TASK_OPERATION = 'delete_task';
export const RESTORE_FROM_TRASH_OPERATION = 'restore_from_trash';
export const PURGE_TASK_OPERATION = 'purge_task';
export const PURGE_TRASHED_TASK_OPERATION = 'purge_trashed_task';
export const LIST_TRASH_OPERATION = 'list_trash';

const DAY_MS = 24 * 60 * 60 * 1000;

export function trashPurgeAt(deletedAt: Date): Date {
  return new Date(deletedAt.getTime() + TRASH_RETENTION_DAYS * DAY_MS);
}

export function trashDaysLeft(deletedAt: Date, now: Date): number {
  const left = Math.ceil((trashPurgeAt(deletedAt).getTime() - now.getTime()) / DAY_MS);
  return Math.min(TRASH_RETENTION_DAYS, Math.max(0, left));
}

export function trashPurgeCutoff(now: Date): Date {
  return new Date(now.getTime() - TRASH_RETENTION_DAYS * DAY_MS);
}

export function isTrashExpired(deletedAt: Date, now: Date): boolean {
  return deletedAt.getTime() <= trashPurgeCutoff(now).getTime();
}

function refuse(code: string): DomainFailure {
  return new DomainFailure(validation([{ path: ['taskId'], code }]));
}

export type NormalizedDeleteTask = { readonly taskId: TaskId; readonly expectedRevision: number };

export function normalizeDeleteTaskInput(taskId: unknown, value: unknown): NormalizedDeleteTask {
  const id = parseOrFail(TaskId, taskId);
  const parsed = parseOrFail(DeleteTaskInput, value);
  return { taskId: id, expectedRevision: parsed.expectedRevision };
}

export interface DeletingRow {
  readonly id: TaskId;
  readonly ref: TaskRef;
  readonly parentTaskId: TaskId | null;
  readonly revision: number;
  readonly deleted: boolean;
}

export function planDeleteTask(request: NormalizedDeleteTask, rows: readonly DeletingRow[]): readonly DeletingRow[] {
  const requested = rows.find((row) => row.id === request.taskId);
  if (requested === undefined || requested.deleted) throw new DomainFailure(notFound('task'));
  if (requested.revision !== request.expectedRevision) throw new DomainFailure(conflict('revision'));
  const children = rows.filter((row) => row.parentTaskId === requested.id && !row.deleted);
  return [requested, ...children].sort((a, b) => comparePositions(a.id, b.id));
}

export type NormalizedTrashTask = { readonly taskId: TaskId };

export function normalizeTrashTaskInput(taskId: unknown): NormalizedTrashTask {
  return { taskId: parseOrFail(TaskId, taskId) };
}

export interface TrashRow {
  readonly id: TaskId;
  readonly ref: TaskRef;
  readonly parentTaskId: TaskId | null;
  readonly revision: number;
  readonly deletedStamp: string | null;
  readonly expired: boolean;
}

export interface TrashPlan {
  readonly tasks: readonly TrashRow[];
}

function byId(rows: readonly TrashRow[]): TrashRow[] {
  return [...rows].sort((a, b) => comparePositions(a.id, b.id));
}

export function planRestoreFromTrash(request: NormalizedTrashTask, rows: readonly TrashRow[], listAvailable: boolean): TrashPlan {
  const requested = rows.find((row) => row.id === request.taskId);
  if (requested === undefined) throw new DomainFailure(notFound('task'));
  if (requested.deletedStamp === null || requested.expired) throw refuse(TRASH_ERROR_CODES.notInTrash);
  const parent = requested.parentTaskId === null ? undefined : rows.find((row) => row.id === requested.parentTaskId);
  if (parent !== undefined && parent.deletedStamp !== null) throw refuse(TRASH_ERROR_CODES.parentInTrash);
  if (!listAvailable) throw refuse(TRASH_ERROR_CODES.listGone);
  const together = rows.filter((row) => row.parentTaskId === requested.id && row.deletedStamp === requested.deletedStamp && !row.expired);
  return { tasks: byId([requested, ...together]) };
}

export function planPurgeTrashedTask(request: NormalizedTrashTask, rows: readonly TrashRow[]): TrashPlan {
  const requested = rows.find((row) => row.id === request.taskId);
  if (requested === undefined) throw new DomainFailure(notFound('task'));
  if (requested.deletedStamp === null) throw refuse(TRASH_ERROR_CODES.notInTrash);
  const children = rows.filter((row) => row.parentTaskId === requested.id);
  if (children.some((child) => child.deletedStamp === null)) throw refuse(TRASH_ERROR_CODES.notInTrash);
  return { tasks: byId([requested, ...children]) };
}

export type RestoreStatus = RankedStatus;

export function statusAfterRestore(current: string, statuses: readonly RestoreStatus[]): string {
  if (statuses.some((status) => status.id === current)) return current;
  return z.string().parse(firstOfGroup(statuses, 'not_started')?.id);
}

export interface NormalizedListTrash {
  readonly limit: number;
  readonly after: ArchivedCursorKey | null;
  readonly queryHash: string;
}

export function normalizeListTrashInput(value: unknown): NormalizedListTrash {
  const parsed = parseOrFail(ListTrashInput, value);
  const queryHash = requestHash(LIST_TRASH_OPERATION, {});
  const after = parsed.cursor === undefined || parsed.cursor === null ? null : decodeCursor(parsed.cursor, queryHash, ArchivedCursorKey);
  return { limit: parsed.limit, after, queryHash };
}

export interface TrashKey {
  readonly kind: 'task' | 'doc';
  readonly id: string;
  readonly deletedStamp: string;
}

function compareTrashKeys(a: TrashKey, b: TrashKey): number {
  if (a.deletedStamp !== b.deletedStamp) return a.deletedStamp < b.deletedStamp ? 1 : -1;
  return a.id < b.id ? 1 : -1;
}

export function mergeTrashPage(tasks: readonly TrashKey[], docs: readonly TrashKey[], limit: number): { readonly page: readonly TrashKey[]; readonly hasMore: boolean } {
  const merged = [...tasks, ...docs].sort(compareTrashKeys);
  return { page: merged.slice(0, limit), hasMore: merged.length > limit };
}

export function purgeableOfBatch(batch: readonly string[], childrenOf: ReadonlyMap<string, readonly string[]>): string[] {
  const inBatch = new Set(batch);
  return batch.filter((id) => (childrenOf.get(id) ?? []).every((child) => inBatch.has(child)));
}
