import {
  addDays,
  daysBetween,
  nextDueDate,
  toIsoDate,
  type ConnectionEdit,
  type NewConnectionInput,
  type HierarchyMoveRequest,
  type Priority,
  type TaskPatch,
  type TaskType,
} from '@physalis/ui';

import { isIanaTimeZone, localDateIn } from '@physalis/contracts';

import { NEXT_OCCURRENCE_ACTION, nextOccurrenceDetail } from '../../../api/presenters/activity';
import { createSeed } from '../seed/seed';
import { DEFAULT_VIEW } from '../../list-defaults';
import type { CreateTaskInput, HierarchyKind, Simulation } from '../../hook-types';
import { canNestFolder } from './folders';
import { moveStructureIn, type MockMoveOutcome } from './structure-move';
import type { ActivityRecord, AppState, FieldChange, FieldValue, ScheduledEdit, TaskRecord } from './types';

let state: AppState = createSeed(new Date());
const listeners = new Set<() => void>();

export function getState(): AppState {
  return state;
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function setState(next: AppState) {
  state = next;
  for (const listener of listeners) listener();
}

export function mutate(update: (current: AppState) => AppState) {
  setState(update(state));
}

export function resetState() {
  setState(createSeed(new Date()));
}

function todayIn(now: Date, timeZone: string): string {
  return isIanaTimeZone(timeZone) ? localDateIn(now, timeZone) : toIsoDate(now);
}

export function tick(now: Date) {
  setState({ ...state, now: now.toISOString(), today: todayIn(now, state.account.timeZone) });
}

export { DEFAULT_VIEW };

export function setSimulation(patch: Partial<Simulation>) {
  setState({ ...state, simulation: { ...state.simulation, ...patch } });
}

function nextActivityId(current: AppState): [string, AppState] {
  return [`act-n${String(current.nextId)}`, { ...current, nextId: current.nextId + 1 }];
}

export function appendActivity(current: AppState, entry: Omit<ActivityRecord, 'id'>): AppState {
  const [id, next] = nextActivityId(current);
  return { ...next, activity: [...next.activity, { id, ...entry }] };
}

const PATCH_FIELDS = [
  'title',
  'descriptionMd',
  'statusId',
  'priority',
  'type',
  'startDate',
  'dueDate',
  'estimateMinutes',
  'assigneeId',
] as const;

type PatchField = (typeof PATCH_FIELDS)[number];

interface PatchChange extends FieldChange {
  field: PatchField;
}

function isPatchChange(change: FieldChange): change is PatchChange {
  return change.field !== 'position';
}

function patchValue(patch: TaskPatch, field: PatchField): FieldValue | undefined {
  return patch[field];
}

export function isPriority(value: FieldValue): value is Priority {
  return value === 'urgent' || value === 'high' || value === 'normal' || value === 'none';
}

export function isTaskType(value: FieldValue): value is TaskType {
  return value === 'task' || value === 'bug' || value === 'improvement' || value === 'research' || value === 'milestone';
}

function applyValues(task: TaskRecord, changes: PatchChange[]): TaskRecord {
  const next = { ...task };
  for (const { field, after: value } of changes) {
    switch (field) {
      case 'title':
      case 'descriptionMd':
      case 'statusId':
        if (typeof value === 'string') next[field] = value;
        break;
      case 'priority':
        if (isPriority(value)) next.priority = value;
        break;
      case 'type':
        if (isTaskType(value)) next.type = value;
        break;
      case 'startDate':
      case 'dueDate':
        if (typeof value === 'string' || value === null) next[field] = value;
        break;
      case 'estimateMinutes':
        if (typeof value === 'number' || value === null) next.estimateMinutes = value;
        break;
      case 'assigneeId':
        if (typeof value === 'string' || value === null) next.assigneeId = value;
        break;
    }
  }
  return next;
}

function diff(task: TaskRecord, patch: TaskPatch): PatchChange[] {
  const changes: PatchChange[] = [];
  for (const field of PATCH_FIELDS) {
    const value = patchValue(patch, field);
    if (value === undefined) continue;
    const before = task[field];
    if (before !== value) changes.push({ field, before, after: value });
  }
  return changes;
}

function applyScheduledEdit(current: AppState, edit: ScheduledEdit): AppState {
  const task = current.tasks[edit.taskId];
  if (!task) return current;
  const patch: TaskPatch = { ...edit.changes };
  const changes = diff(task, patch);
  const at = new Date(new Date(current.now).getTime() - 60_000).toISOString();
  const updated = applyValues(task, changes);
  const withTask: AppState = {
    ...current,
    scheduledEdits: current.scheduledEdits.filter((item) => item !== edit),
    tasks: {
      ...current.tasks,
      [task.id]: { ...updated, revision: task.revision + 1, updatedBy: edit.actorId, updatedAt: at },
    },
  };
  return appendActivity(withTask, {
    taskId: task.id,
    actorId: edit.actorId,
    at,
    kind: 'updated',
    changes,
    sessionId: null,
    relatedTaskId: null,
  });
}

export interface ConflictInfo {
  actorId: string;
  at: string;
  theirFields: FieldChange['field'][];
  yourFields: FieldChange['field'][];
}

export type UpdateResult =
  | { ok: true; changed: boolean; spawnedRef?: string }
  | { ok: false; reason: 'conflict'; conflict: ConflictInfo }
  | { ok: false; reason: 'not-found' };

export function updateTask(taskId: string, patch: TaskPatch, expectedRevision: number): UpdateResult {
  let current = state;

  const scheduled = current.scheduledEdits.find((edit) => edit.taskId === taskId);
  if (scheduled) {
    current = applyScheduledEdit(current, scheduled);
    setState(current);
  }

  const task = current.tasks[taskId];
  if (!task || task.archived) return { ok: false, reason: 'not-found' };

  if (task.revision !== expectedRevision) {
    const newer = current.activity.filter(
      (entry) => entry.taskId === taskId && entry.kind === 'updated' && entry.actorId !== current.currentActorId,
    );
    const last = newer[newer.length - 1];
    return {
      ok: false,
      reason: 'conflict',
      conflict: {
        actorId: last?.actorId ?? task.updatedBy,
        at: last?.at ?? task.updatedAt,
        theirFields: last ? last.changes.map((item) => item.field) : [],
        yourFields: diff(task, patch).map((item) => item.field),
      },
    };
  }

  const changes = diff(task, patch);
  if (changes.length === 0) return { ok: true, changed: false };

  const updated = applyValues(task, changes);
  const next: AppState = {
    ...current,
    tasks: {
      ...current.tasks,
      [taskId]: { ...updated, revision: task.revision + 1, updatedBy: current.currentActorId, updatedAt: current.now },
    },
  };
  setState(
    appendActivity(next, {
      taskId,
      actorId: current.currentActorId,
      at: current.now,
      kind: 'updated',
      changes,
      sessionId: null,
      relatedTaskId: null,
    }),
  );
  const closedNow = changes.some((change) => change.field === 'statusId' && isClosedStatus(state, task.listId, change.after));
  const wasClosed = isClosedStatus(current, task.listId, task.statusId);
  if (closedNow && !wasClosed) {
    const spawnedRef = spawnNextOccurrence(taskId);
    if (spawnedRef !== null) return { ok: true, changed: true, spawnedRef };
  }
  return { ok: true, changed: true };
}

function isClosedStatus(current: AppState, listId: string, statusId: FieldValue): boolean {
  const list = current.lists.find((item) => item.id === listId);
  return list?.statuses.find((status) => status.id === statusId)?.group === 'closed';
}

function spawnNextOccurrence(sourceId: string): string | null {
  const source = state.tasks[sourceId];
  const list = source ? state.lists.find((item) => item.id === source.listId) : undefined;
  if (!source?.recurrence || !list) return null;
  const firstStatus = list.statuses.find((status) => status.group === 'not-started') ?? list.statuses[0];
  const due = nextDueDate(source.recurrence, source.dueDate, state.today);
  if (!firstStatus || due === null) return null;
  const [id, ref, afterRef] = nextRef(state);
  const shift = source.dueDate !== null && source.startDate !== null ? daysBetween(source.dueDate, due) : null;
  const position = Object.values(afterRef.tasks).reduce((max, item) => (item.listId === source.listId ? Math.max(max, item.position) : max), 0) + 1024;
  const task: TaskRecord = {
    ...source,
    id,
    ref,
    statusId: firstStatus.id,
    dueDate: due,
    startDate: source.startDate !== null && shift !== null ? addDays(source.startDate, shift) : null,
    position,
    revision: 1,
    createdBy: afterRef.currentActorId,
    createdAt: afterRef.now,
    updatedBy: afterRef.currentActorId,
    updatedAt: afterRef.now,
    favorite: false,
  };
  const copies = afterRef.checklists
    .filter((checklist) => checklist.taskId === source.id)
    .map((checklist, index) => ({
      ...checklist,
      id: `${checklist.id}-${ref}-${String(index)}`,
      taskId: id,
      items: checklist.items.map((item) => ({ ...item, id: `${item.id}-${ref}`, done: false })),
    }));
  let next: AppState = {
    ...afterRef,
    tasks: { ...afterRef.tasks, [id]: task },
    checklists: [...afterRef.checklists, ...copies],
  };
  next = appendActivity(next, {
    taskId: id,
    actorId: next.currentActorId,
    at: next.now,
    kind: 'created',
    changes: [],
    sessionId: null,
    relatedTaskId: null,
  });
  next = appendActivity(next, {
    taskId: source.id,
    actorId: next.currentActorId,
    at: next.now,
    kind: 'content',
    changes: [],
    sessionId: null,
    relatedTaskId: id,
    note: { action: NEXT_OCCURRENCE_ACTION, to: nextOccurrenceDetail(ref, due) },
  });
  setState(next);
  return ref;
}

export function scheduleAgentEdit(taskId: string) {
  const task = state.tasks[taskId];
  if (!task) return;
  const list = state.lists.find((item) => item.id === task.listId);
  const otherStatus = list?.statuses.find((status) => status.id !== task.statusId && status.group !== 'closed');
  const edit: ScheduledEdit = {
    taskId,
    actorId: 'a-codex',
    changes: {
      ...(otherStatus ? { statusId: otherStatus.id } : {}),
      priority: task.priority === 'urgent' ? 'high' : 'urgent',
    },
  };
  setState({ ...state, scheduledEdits: [...state.scheduledEdits.filter((item) => item.taskId !== taskId), edit] });
}

function nextRef(current: AppState): [string, string, AppState] {
  const n = current.nextRef;
  return [`t-${String(n)}`, `TASK-${String(n)}`, { ...current, nextRef: n + 1 }];
}

export function createTask(input: CreateTaskInput): string | null {
  const list = state.lists.find((item) => item.id === input.listId);
  const firstStatus = list?.statuses[0];
  if (!list || !firstStatus) return null;
  const [id, ref, afterRef] = nextRef(state);
  const siblings = Object.values(afterRef.tasks).filter((task) => task.listId === input.listId);
  const position = siblings.reduce((max, task) => Math.max(max, task.position), 0) + 1024;
  const task: TaskRecord = {
    id,
    ref,
    listId: input.listId,
    parentId: input.parentId ?? null,
    title: input.title,
    descriptionMd: input.descriptionMd ?? '',
    statusId: input.statusId ?? firstStatus.id,
    priority: input.priority ?? 'normal',
    type: 'task',
    startDate: null,
    dueDate: input.dueDate ?? null,
    estimateMinutes: null,
    assigneeId: null,
    position,
    revision: 1,
    createdBy: afterRef.currentActorId,
    createdAt: afterRef.now,
    updatedBy: afterRef.currentActorId,
    updatedAt: afterRef.now,
    archived: false,
    archivedAt: null,
    archivedBy: null,
    tagIds: [],
    fieldValues: {},
    recurrence: null,
    favorite: false,
  };
  let next: AppState = { ...afterRef, tasks: { ...afterRef.tasks, [id]: task } };
  next = appendActivity(next, {
    taskId: id,
    actorId: next.currentActorId,
    at: next.now,
    kind: 'created',
    changes: [],
    sessionId: null,
    relatedTaskId: null,
  });
  if (input.parentId) {
    next = appendActivity(next, {
      taskId: input.parentId,
      actorId: next.currentActorId,
      at: next.now,
      kind: 'subtask-created',
      changes: [],
      sessionId: null,
      relatedTaskId: id,
    });
  }
  setState(next);
  return ref;
}

export function moveTask(
  taskId: string,
  statusId: string,
  neighbors: { beforeId: string | null; afterId: string | null } | null,
  expectedRevision: number,
): UpdateResult {
  const task = state.tasks[taskId];
  if (!task) return { ok: false, reason: 'not-found' };
  const result = updateTask(taskId, { statusId }, expectedRevision);
  if (!result.ok || !neighbors) return result;

  const current = state;
  const moved = current.tasks[taskId];
  if (!moved) return result;
  const before = neighbors.beforeId ? current.tasks[neighbors.beforeId]?.position : undefined;
  const after = neighbors.afterId ? current.tasks[neighbors.afterId]?.position : undefined;
  let position = moved.position;
  if (before !== undefined && after !== undefined) position = (before + after) / 2;
  else if (before !== undefined) position = before + 1024;
  else if (after !== undefined) position = after - 1024;
  if (position === moved.position) return result;

  const next: AppState = {
    ...current,
    tasks: {
      ...current.tasks,
      [taskId]: {
        ...moved,
        position,
        revision: result.changed ? moved.revision : moved.revision + 1,
        updatedBy: current.currentActorId,
        updatedAt: current.now,
      },
    },
  };
  setState(
    result.changed
      ? next
      : appendActivity(next, {
          taskId,
          actorId: current.currentActorId,
          at: current.now,
          kind: 'updated',
          changes: [{ field: 'position', before: moved.position, after: position }],
          sessionId: null,
          relatedTaskId: null,
        }),
  );
  return { ok: true, changed: true };
}

function sessionById(current: AppState, sessionId: string) {
  return current.sessions.find((session) => session.id === sessionId);
}

function replaceSession(current: AppState, sessionId: string, patch: Partial<AppState['sessions'][number]>): AppState {
  return {
    ...current,
    sessions: current.sessions.map((session) => (session.id === sessionId ? { ...session, ...patch } : session)),
  };
}

export function hideSession() {
  setState({ ...state, sessionHidden: true });
}

export type UndoEffect = 'archive' | 'restore' | 'preserve' | 'conflict';

export interface UndoPlanItem {
  taskId: string;
  effect: UndoEffect;
  restore: FieldChange[];
  reason: string;
}

export function undoPlan(current: AppState, sessionId: string): UndoPlanItem[] {
  const session = sessionById(current, sessionId);
  if (!session || session.undone) return [];
  const sessionEntries = current.activity.filter((entry) => entry.sessionId === session.id);
  const touched = [...new Set(sessionEntries.map((entry) => entry.taskId))];
  const plan: UndoPlanItem[] = [];

  for (const id of touched) {
    const task = current.tasks[id];
    if (!task || task.archived) continue;
    const entries = sessionEntries.filter((entry) => entry.taskId === id);
    const lastSessionAt = entries.reduce((max, entry) => (entry.at > max ? entry.at : max), '');
    const later = current.activity.filter(
      (entry) => entry.taskId === id && entry.sessionId !== session.id && entry.at > lastSessionAt,
    );
    const createdBySession = entries.some((entry) => entry.kind === 'created');
    const childLater = later.find((entry) => entry.kind === 'subtask-created');

    if (childLater) {
      plan.push({ taskId: id, effect: 'conflict', restore: [], reason: 'child' });
      continue;
    }
    if (later.some((entry) => entry.kind === 'updated')) {
      plan.push({ taskId: id, effect: 'preserve', restore: [], reason: 'changed' });
      continue;
    }
    if (createdBySession) {
      plan.push({ taskId: id, effect: 'archive', restore: [], reason: 'created' });
      continue;
    }
    const firstByField = new Map<FieldChange['field'], FieldChange>();
    for (const entry of entries) {
      for (const item of entry.changes) {
        if (!firstByField.has(item.field)) firstByField.set(item.field, item);
      }
    }
    plan.push({ taskId: id, effect: 'restore', restore: [...firstByField.values()], reason: 'updated' });
  }
  return plan;
}

export function applyUndo(sessionId: string): number {
  const plan = undoPlan(state, sessionId);
  let next = replaceSession(state, sessionId, sessionById(state, sessionId)?.state === 'open' ? { state: 'closed', endedAt: state.now } : {});
  let count = 0;
  for (const item of plan) {
    const task = next.tasks[item.taskId];
    if (!task) continue;
    if (item.effect === 'archive') {
      next = {
        ...next,
        tasks: { ...next.tasks, [task.id]: { ...task, archived: true, revision: task.revision + 1 } },
      };
      next = appendActivity(next, {
        taskId: task.id,
        actorId: next.currentActorId,
        at: next.now,
        kind: 'archived',
        changes: [],
        sessionId: null,
        relatedTaskId: null,
      });
      count += 1;
    }
    if (item.effect === 'restore') {
      const changes: PatchChange[] = item.restore.filter(isPatchChange).map((change) => ({
        field: change.field,
        before: task[change.field],
        after: change.before,
      }));
      const restored = applyValues(task, changes);
      next = {
        ...next,
        tasks: {
          ...next.tasks,
          [task.id]: { ...restored, revision: task.revision + 1, updatedBy: next.currentActorId, updatedAt: next.now },
        },
      };
      next = appendActivity(next, {
        taskId: task.id,
        actorId: next.currentActorId,
        at: next.now,
        kind: 'undone',
        changes,
        sessionId: null,
        relatedTaskId: null,
      });
      count += 1;
    }
  }
  next = replaceSession(next, sessionId, { undone: true });
  setState(next);
  return count;
}

export function reorderTask(
  taskId: string,
  neighbors: { beforeId: string | null; afterId: string | null },
  expectedRevision: number,
): UpdateResult {
  const task = state.tasks[taskId];
  if (!task) return { ok: false, reason: 'not-found' };
  return moveTask(taskId, task.statusId, neighbors, expectedRevision);
}

const DEFAULT_STATUSES = [
  { key: 'to-do', name: 'To do', group: 'not-started', color: 'gray' },
  { key: 'in-progress', name: 'In progress', group: 'active', color: 'blue' },
  { key: 'completed', name: 'Done', group: 'closed', color: 'green' },
] as const;

export function createNode(kind: HierarchyKind, parent: { kind: HierarchyKind; id: string } | null, name: string): string | null {
  const id = `${kind}-n${String(state.nextId)}`;
  const base = { ...state, nextId: state.nextId + 1 };
  if (kind === 'space') {
    setState({ ...base, spaces: [...state.spaces, { id, name }] });
    return id;
  }
  if (!parent) return null;
  if (kind === 'folder') {
    if (parent.kind === 'space') {
      setState({ ...base, folders: [...state.folders, { id, name, spaceId: parent.id, parentFolderId: null }] });
      return id;
    }
    const parentFolder = parent.kind === 'folder' ? state.folders.find((item) => item.id === parent.id) : undefined;
    if (parentFolder === undefined || !canNestFolder(state.folders, parentFolder.id)) return null;
    setState({ ...base, folders: [...state.folders, { id, name, spaceId: parentFolder.spaceId, parentFolderId: parentFolder.id }] });
    return id;
  }
  const folder = parent.kind === 'folder' ? state.folders.find((item) => item.id === parent.id) : undefined;
  const spaceId = parent.kind === 'space' ? parent.id : folder?.spaceId;
  if (!spaceId) return null;
  setState({
    ...base,
    lists: [
      ...state.lists,
      {
        id,
        name,
        spaceId,
        folderId: folder?.id ?? null,
        statuses: DEFAULT_STATUSES.map((status) => ({ id: `${id}:${status.key}`, name: status.name, group: status.group, color: status.color })),
      },
    ],
  });
  return id;
}

export function moveStructure(move: HierarchyMoveRequest, localOnly: ReadonlySet<string>): Exclude<MockMoveOutcome, { ok: true }> | { ok: true; undo: HierarchyMoveRequest; destination: string | null } {
  const outcome = moveStructureIn(state, move, localOnly);
  if (!outcome.ok) return outcome;
  setState(outcome.state);
  return { ok: true, undo: outcome.undo, destination: outcome.destination };
}

export function renameNode(kind: HierarchyKind, id: string, name: string) {
  if (kind === 'space') setState({ ...state, spaces: state.spaces.map((item) => (item.id === id ? { ...item, name } : item)) });
  if (kind === 'folder') setState({ ...state, folders: state.folders.map((item) => (item.id === id ? { ...item, name } : item)) });
  if (kind === 'list') setState({ ...state, lists: state.lists.map((item) => (item.id === id ? { ...item, name } : item)) });
}

export function createToken(input: NewConnectionInput): { tokenId: string; secret: string } {
  const agentId = `a-n${String(state.nextId)}`;
  const tokenId = `tok-n${String(state.nextId + 1)}`;
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const random = Array.from({ length: 43 }, () => alphabet.charAt(Math.floor(Math.random() * alphabet.length))).join('');
  setState({
    ...state,
    nextId: state.nextId + 2,
    actors: { ...state.actors, [agentId]: { id: agentId, name: input.name, kind: 'agent' } },
    tokens: [
      {
        id: tokenId,
        name: input.name,
        agentId,
        createdBy: state.currentActorId,
        scopes: [...input.scopes],
        places: [...input.places],
        createdAt: state.now,
        lastUsedAt: null,
        expiresAt: input.expiresInDays === null ? null : new Date(new Date(state.now).getTime() + input.expiresInDays * 86_400_000).toISOString(),
        revokedAt: null,
      },
      ...state.tokens,
    ],
  });
  return { tokenId, secret: `psp_${random}` };
}

export function updateToken(tokenId: string, edit: ConnectionEdit): boolean {
  const token = state.tokens.find((item) => item.id === tokenId && item.revokedAt === null);
  if (!token) return false;
  const agent = state.actors[token.agentId];
  setState({
    ...state,
    actors: agent ? { ...state.actors, [agent.id]: { ...agent, name: edit.name } } : state.actors,
    tokens: state.tokens.map((item) => (item.id === tokenId ? { ...item, name: edit.name, scopes: [...edit.scopes], places: [...edit.places] } : item)),
  });
  return true;
}

export function revokeToken(tokenId: string) {
  setState({ ...state, tokens: state.tokens.map((item) => (item.id === tokenId && item.revokedAt === null ? { ...item, revokedAt: state.now } : item)) });
}

export const MAX_SIGN_IN_ATTEMPTS = 5;

export type SignInResult = 'ok' | 'invalid-credentials' | 'too-many-attempts';

export function signIn(email: string, password: string): SignInResult {
  if (state.failedSignIns >= MAX_SIGN_IN_ATTEMPTS) return 'too-many-attempts';
  const valid = email.toLowerCase() === state.account.email.toLowerCase() && password === state.account.password;
  if (valid) {
    setState({ ...state, failedSignIns: 0 });
    return 'ok';
  }
  const failed = state.failedSignIns + 1;
  setState({ ...state, failedSignIns: failed });
  return failed >= MAX_SIGN_IN_ATTEMPTS ? 'too-many-attempts' : 'invalid-credentials';
}

export function unlockSignIn() {
  setState({ ...state, failedSignIns: 0 });
}

function withCurrentUserName(current: AppState, name: string): AppState {
  const actor = current.actors[current.currentActorId];
  if (!actor) return current;
  return { ...current, actors: { ...current.actors, [actor.id]: { ...actor, name } } };
}

export function saveProfile(profile: { name: string; email: string; timeZone: string; currentPassword?: string }): 'ok' | 'wrong-password' {
  const { name, email, timeZone } = profile;
  if (email !== state.account.email && profile.currentPassword !== state.account.password) return 'wrong-password';
  const today = todayIn(new Date(state.now), timeZone);
  setState(withCurrentUserName({ ...state, today, account: { ...state.account, name, email, timeZone } }, name));
  return 'ok';
}

export function changePassword(currentPassword: string, nextPassword: string): 'ok' | 'wrong-password' {
  if (currentPassword !== state.account.password) return 'wrong-password';
  setState({ ...state, account: { ...state.account, password: nextPassword } });
  return 'ok';
}

export function completeOnboarding(input: { name: string; email: string; password: string; workspace: string; timeZone: string }) {
  setState(withCurrentUserName({ ...state, today: todayIn(new Date(state.now), input.timeZone), account: { ...input }, failedSignIns: 0 }, input.name));
}

export function pushRecent(item: AppState['recent'][number]) {
  const same = (other: AppState['recent'][number]) =>
    other.kind === item.kind && (other.kind === 'task' && item.kind === 'task' ? other.ref === item.ref : other.kind === 'list' && item.kind === 'list' && other.id === item.id);
  const first = state.recent[0];
  if (first && same(first)) return;
  setState({ ...state, recent: [item, ...state.recent.filter((other) => !same(other))].slice(0, 6) });
}

export function forgetRecent(ref: string) {
  if (!state.recent.some((item) => item.kind === 'task' && item.ref === ref)) return;
  setState({ ...state, recent: state.recent.filter((item) => !(item.kind === 'task' && item.ref === ref)) });
}

export const PAGE_SIZE = 8;

export function loadMore(listId: string) {
  const loaded = state.listPages[listId] ?? PAGE_SIZE;
  setState({ ...state, listPages: { ...state.listPages, [listId]: loaded + PAGE_SIZE } });
}
