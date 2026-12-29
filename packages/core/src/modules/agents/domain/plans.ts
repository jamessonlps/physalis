import { createHash } from 'node:crypto';
import {
  BulkChanges,
  ListPlansInput,
  PLAN_NO_EFFECT,
  PLAN_TTL_MINUTES,
  ProposePlanInput,
  validation,
  PlanConflictTask,
  PlanTaskBefore,
  ValidationIssue,
  type DomainError,
  type ListId,
  type PlanKind,
  type PlanLabels,
  type PlanOperation,
  type PlanOutcome,
  type PlanState,
  type StatusGroup,
  type StatusId,
  type TagId,
  type TaskId,
  type TaskRef,
} from '@physalis/contracts';
import { z } from 'zod';
import { finalTagIds, normalizeBulkChanges, planBulkTask, type BulkFieldWrite, type BulkTaskState, type NormalizedBulkChanges } from '../../tasks/domain/bulk-update.ts';
import { canonicalTaskLocator, decodeCursor, type TaskLocatorText } from '../../../shared/domain/index.ts';
import { PlanCursorKey } from './cursor.ts';
import { DomainFailure, parseOrFail } from '../../../shared/domain/index.ts';
import { DUPLICATE_TASK } from '../../tasks/domain/move-tasks.ts';
import { comparePositions } from '../../../shared/domain/index.ts';
import { canonicalJson, requestHash, type CanonicalValue } from '../../../shared/domain/index.ts';
import { hasNul } from '../../../shared/domain/index.ts';

export const PROPOSE_PLAN_OPERATION = 'propose_plan';
export const APPROVE_PLAN_OPERATION = 'approve_plan';
export const REJECT_PLAN_OPERATION = 'reject_plan';

export const PLAN_TTL_MS = PLAN_TTL_MINUTES * 60_000;

export type NormalizedProposePlan<Task extends string = TaskLocatorText> =
  | { readonly kind: 'archive'; readonly title: string; readonly taskIds: readonly Task[] }
  | { readonly kind: 'move'; readonly title: string; readonly taskIds: readonly Task[]; readonly toListId: ListId }
  | { readonly kind: 'bulk_update'; readonly title: string; readonly taskIds: readonly Task[]; readonly changes: NormalizedBulkChanges };

export type ResolvedProposePlan = NormalizedProposePlan<TaskId>;

export function withResolvedTasks(request: NormalizedProposePlan, taskIds: readonly TaskId[]): ResolvedProposePlan {
  return { ...request, taskIds };
}

export function repeatedTaskIssues(taskIds: readonly string[]): ValidationIssue[] {
  const seen = new Set<string>();
  const issues: ValidationIssue[] = [];
  taskIds.forEach((taskId, index) => {
    if (seen.has(taskId)) issues.push({ path: ['taskIds', index], code: DUPLICATE_TASK });
    seen.add(taskId);
  });
  return issues;
}

export function proposeRequestValue(request: NormalizedProposePlan): CanonicalValue {
  switch (request.kind) {
    case 'archive':
      return { kind: request.kind, title: request.title, taskIds: request.taskIds };
    case 'move':
      return { kind: request.kind, title: request.title, taskIds: request.taskIds, toListId: request.toListId };
    case 'bulk_update':
      return {
        kind: request.kind,
        title: request.title,
        taskIds: request.taskIds,
        changes: {
          core: request.changes.core,
          addTagIds: request.changes.addTagIds,
          removeTagIds: request.changes.removeTagIds,
          fields: request.changes.fields.map(({ fieldId, value }) => ({ fieldId, value })),
        },
      };
  }
}

export function proposeRequestHash(request: NormalizedProposePlan): string {
  return requestHash(PROPOSE_PLAN_OPERATION, proposeRequestValue(request));
}

export function normalizeProposePlanInput(value: unknown): NormalizedProposePlan {
  const parsed = parseOrFail(ProposePlanInput, value);
  const title = parsed.title.normalize('NFC');
  const issues: ValidationIssue[] = [];
  if (hasNul(title)) issues.push({ path: ['title'], code: 'invalid_text' });
  issues.push(...repeatedTaskIssues(parsed.taskIds));
  if (issues.length > 0) throw new DomainFailure(validation(issues));
  const taskIds = parsed.taskIds.map((taskId) => canonicalTaskLocator(taskId));
  switch (parsed.kind) {
    case 'archive':
      return { kind: 'archive', title, taskIds };
    case 'move':
      return { kind: 'move', title, taskIds, toListId: parsed.toListId };
    case 'bulk_update': {
      return { kind: 'bulk_update', title, taskIds, changes: normalizeBulkChanges(parsed.changes) };
    }
  }
}

export function sortOperations<Operation extends PlanOperation>(operations: readonly Operation[]): Operation[] {
  return [...operations].sort((a, b) => comparePositions(a.taskId, b.taskId));
}

export type UpdateOperationPlan =
  | { readonly kind: 'operation'; readonly changes: z.output<typeof BulkChanges>; readonly before: PlanTaskBefore }
  | { readonly kind: 'refused'; readonly code: string };

export function planUpdateOperation(state: BulkTaskState, changes: NormalizedBulkChanges, fieldWrites: readonly BulkFieldWrite[]): UpdateOperationPlan {
  const plan = planBulkTask(state, state.revision, changes, fieldWrites);
  if (plan.kind === 'skip') return { kind: 'refused', code: plan.reason };
  if (plan.kind === 'unchanged') return { kind: 'refused', code: PLAN_NO_EFFECT };
  const current = new Set<string>(state.tagIds);
  const addTagIds = plan.tags === null ? [] : changes.addTagIds.filter((id) => !current.has(id));
  const removeTagIds = plan.tags === null ? [] : changes.removeTagIds.filter((id) => current.has(id));
  const fields = plan.fields === null ? [] : Object.entries(plan.fields.after).map(([fieldId, value]) => ({ fieldId, value }));
  const delta = {
    ...plan.core.after,
    ...(addTagIds.length === 0 ? {} : { addTagIds }),
    ...(removeTagIds.length === 0 ? {} : { removeTagIds }),
    ...(fields.length === 0 ? {} : { fields }),
  };
  const before = {
    ...plan.core.before,
    ...(plan.tags === null ? {} : { tagIds: [...plan.tags.before] }),
    ...(plan.fields === null ? {} : { fields: plan.fields.before }),
  };
  return { kind: 'operation', changes: BulkChanges.parse(delta), before: PlanTaskBefore.parse(before) };
}

export function tagsAfter(before: readonly TagId[], changes: { readonly addTagIds?: readonly TagId[]; readonly removeTagIds?: readonly TagId[] }): TagId[] {
  return finalTagIds(before, changes.addTagIds ?? [], changes.removeTagIds ?? []);
}

export function planHash(plan: { readonly kind: PlanKind; readonly title: string; readonly operations: readonly PlanOperation[]; readonly labels: PlanLabels }): string {
  const value: CanonicalValue = { kind: plan.kind, title: plan.title, operations: plan.operations, labels: plan.labels };
  return createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex');
}

export function planExpiresAt(now: Date): Date {
  return new Date(now.getTime() + PLAN_TTL_MS);
}

export function effectivePlanState(state: PlanState, expiresAt: Date, now: Date): PlanState {
  return state === 'pending' && expiresAt.getTime() <= now.getTime() ? 'expired' : state;
}

export type PlanDecision = 'unchanged' | 'expire' | 'decide';

export function planDecision(state: PlanState, expiresAt: Date, now: Date): PlanDecision {
  if (state !== 'pending') return 'unchanged';
  if (expiresAt.getTime() <= now.getTime()) return 'expire';
  return 'decide';
}

export interface PlanTaskNow {
  readonly revision: number;
  readonly archived: boolean;
  readonly actorId: string | null;
  readonly at: string | null;
}

export function failureCode(error: DomainError): string {
  switch (error.kind) {
    case 'validation':
      return ValidationIssue.parse(error.issues[0]).code;
    case 'conflict':
      return error.reason;
    case 'not_found':
      return `${error.resource}_not_found`;
    case 'forbidden':
      return 'forbidden';
  }
}

export function failedOutcome(operations: readonly PlanOperation[], current: ReadonlyMap<string, PlanTaskNow>, error: DomainError): PlanOutcome {
  const tasks: PlanConflictTask[] = [];
  for (const operation of operations) {
    const now = current.get(operation.taskId);
    if (now === undefined) {
      tasks.push({ taskId: operation.taskId, expectedRevision: operation.expectedRevision, currentRevision: null, archived: false, actorId: null, at: null });
    } else if (now.archived || now.revision !== operation.expectedRevision) {
      tasks.push(
        PlanConflictTask.parse({
          taskId: operation.taskId,
          expectedRevision: operation.expectedRevision,
          currentRevision: now.revision,
          archived: now.archived,
          actorId: now.actorId,
          at: now.at,
        }),
      );
    }
  }
  if (tasks.length > 0) return { kind: 'conflict', tasks };
  return { kind: 'failed', code: failureCode(error) };
}

export function appliedOutcome(operations: number, tasks: number, spawnedRefs: readonly TaskRef[]): PlanOutcome {
  return { kind: 'applied', operations, tasks, spawnedRefs: [...spawnedRefs] };
}

export interface UpdateGroup {
  readonly changes: z.output<typeof BulkChanges>;
  readonly tasks: readonly { readonly taskId: TaskId; readonly expectedRevision: number }[];
}

export function updateGroups(operations: readonly PlanOperation[]): UpdateGroup[] {
  const groups = new Map<string, { changes: z.output<typeof BulkChanges>; tasks: { taskId: TaskId; expectedRevision: number }[] }>();
  for (const operation of operations) {
    if (operation.kind !== 'update') continue;
    const changes: CanonicalValue = operation.changes;
    const key = canonicalJson(changes);
    const group = groups.get(key) ?? { changes: operation.changes, tasks: [] };
    group.tasks.push({ taskId: operation.taskId, expectedRevision: operation.expectedRevision });
    groups.set(key, group);
  }
  return [...groups.values()];
}

export interface SourceStatus {
  readonly id: StatusId;
  readonly group: StatusGroup;
}

export function moveStatusMap(
  operations: readonly PlanOperation[],
  sourceStatuses: readonly SourceStatus[],
  destination: readonly { readonly id: StatusId; readonly group: StatusGroup; readonly isDefault: boolean }[],
): { fromStatusId: StatusId; toStatusId: StatusId }[] {
  const map = new Map<StatusId, StatusId>();
  for (const operation of operations.filter((item) => item.kind === 'move')) map.set(operation.fromStatusId, operation.toStatusId);
  const defaults = new Map(destination.filter((status) => status.isDefault).map((status) => [status.group, status.id]));
  for (const status of sourceStatuses) {
    const fallback = defaults.get(status.group);
    if (!map.has(status.id) && fallback !== undefined) map.set(status.id, fallback);
  }
  return [...map.entries()].map(([fromStatusId, toStatusId]) => ({ fromStatusId, toStatusId }));
}

export interface NormalizedListPlans {
  readonly state: PlanState | null;
  readonly limit: number;
  readonly after: PlanCursorKey | null;
  readonly queryHash: string;
}

export function normalizeListPlansInput(value: unknown): NormalizedListPlans {
  const parsed = parseOrFail(ListPlansInput, value);
  const state = parsed.state ?? null;
  const queryHash = requestHash('list_plans', { state });
  const after = parsed.cursor === undefined || parsed.cursor === null ? null : decodeCursor(parsed.cursor, queryHash, PlanCursorKey);
  return { state, limit: parsed.limit, after, queryHash };
}
