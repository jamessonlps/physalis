import { MeResponse } from '@physalis/contracts';
import { AI_IDLE, type AiRun, type FilterGroup } from '@physalis/ui';
import { hashKey, type QueryClient } from '@tanstack/react-query';

import { aiFailureText, type AiActionKind } from '../../api/presenters/ai-actions';
import type { AiReply } from '../../api/workflows/ai-actions';
import { isApiError } from '../../api/core/errors';
import { queryKeys } from '../../api/query-keys/index';
import { routeWriteError } from '../query-client';

export interface TaskAiState {
  description: AiRun<string>;
  subtasks: AiRun<string[]>;
}

export interface FilterAiState {
  run: AiRun<FilterGroup>;
  phrase: string;
}

export interface AiActionsState {
  tasks: Record<string, TaskAiState>;
  filters: Record<string, FilterAiState>;
}

const IDLE_TASK: TaskAiState = { description: AI_IDLE, subtasks: AI_IDLE };
export const IDLE_FILTER: FilterAiState = { run: AI_IDLE, phrase: '' };

let state: AiActionsState = { tasks: {}, filters: {} };
let onSessionEnded: (error: unknown) => void = () => undefined;
const listeners = new Set<() => void>();
const flights = new Map<string, AbortController>();

export function getAiActionsState(): AiActionsState {
  return state;
}

export function subscribeAiActions(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function setState(next: AiActionsState) {
  state = next;
  for (const listener of listeners) listener();
}

const taskKey = (workspaceId: string, taskId: string) => `${workspaceId}:${taskId}`;
const filterKey = (workspaceId: string, listId: string) => `${workspaceId}:${listId}`;

export function taskAiOf(store: AiActionsState, workspaceId: string, taskId: string): TaskAiState {
  return store.tasks[taskKey(workspaceId, taskId)] ?? IDLE_TASK;
}

export function filterAiOf(store: AiActionsState, workspaceId: string, listId: string): FilterAiState {
  return store.filters[filterKey(workspaceId, listId)] ?? IDLE_FILTER;
}

function setTask(workspaceId: string, taskId: string, patch: Partial<TaskAiState>) {
  const key = taskKey(workspaceId, taskId);
  setState({ ...state, tasks: { ...state.tasks, [key]: { ...taskAiOf(state, workspaceId, taskId), ...patch } } });
}

function setFilter(workspaceId: string, listId: string, next: FilterAiState) {
  setState({ ...state, filters: { ...state.filters, [filterKey(workspaceId, listId)]: next } });
}

function runOf<T>(reply: AiReply<T>): AiRun<T> {
  return reply.kind === 'ready' ? { status: 'ready', result: reply.result, basis: reply.basis } : { status: 'error', message: reply.message };
}

function launch<T>(options: {
  key: string;
  kind: AiActionKind;
  request: (signal: AbortSignal) => Promise<AiReply<T>>;
  write: (run: AiRun<T>) => void;
  settled?: () => void;
}) {
  flights.get(options.key)?.abort();
  const flight = new AbortController();
  flights.set(options.key, flight);
  options.write({ status: 'generating' });
  const finish = (run: AiRun<T>) => {
    if (flights.get(options.key) !== flight) return;
    flights.delete(options.key);
    options.write(run);
    options.settled?.();
  };
  options.request(flight.signal).then(
    (reply) => {
      finish(runOf(reply));
    },
    (error: unknown) => {
      if (isApiError(error) && error.kind === 'unauthenticated') {
        if (flights.get(options.key) !== flight) return;
        flights.delete(options.key);
        options.write(AI_IDLE);
        onSessionEnded(error);
        return;
      }
      finish({ status: 'error', message: aiFailureText(error, options.kind) });
    },
  );
}

function discard(key: string) {
  flights.get(key)?.abort();
  flights.delete(key);
}

export function generateTaskDescription(workspaceId: string, taskId: string, request: (signal: AbortSignal) => Promise<AiReply<string>>, settled?: () => void) {
  launch({
    key: `${taskKey(workspaceId, taskId)}:description`,
    kind: 'description',
    request,
    write: (run) => {
      setTask(workspaceId, taskId, { description: run });
    },
    ...(settled === undefined ? {} : { settled }),
  });
}

export function generateTaskSubtasks(workspaceId: string, taskId: string, request: (signal: AbortSignal) => Promise<AiReply<string[]>>, settled?: () => void) {
  launch({
    key: `${taskKey(workspaceId, taskId)}:subtasks`,
    kind: 'subtasks',
    request,
    write: (run) => {
      setTask(workspaceId, taskId, { subtasks: run });
    },
    ...(settled === undefined ? {} : { settled }),
  });
}

export function discardTaskAi(workspaceId: string, taskId: string, kind: 'description' | 'subtasks') {
  discard(`${taskKey(workspaceId, taskId)}:${kind}`);
  setTask(workspaceId, taskId, { [kind]: AI_IDLE });
}

export function generateListFilter(workspaceId: string, listId: string, phrase: string, request: (signal: AbortSignal) => Promise<AiReply<FilterGroup>>, settled?: () => void) {
  launch({
    key: `${filterKey(workspaceId, listId)}:filter`,
    kind: 'filter',
    request,
    write: (run) => {
      setFilter(workspaceId, listId, { run, phrase });
    },
    ...(settled === undefined ? {} : { settled }),
  });
}

export function discardListFilter(workspaceId: string, listId: string) {
  discard(`${filterKey(workspaceId, listId)}:filter`);
  setFilter(workspaceId, listId, IDLE_FILTER);
}

export function resetAiActions() {
  for (const flight of flights.values()) flight.abort();
  flights.clear();
  setState({ tasks: {}, filters: {} });
}

const watched = new WeakSet<QueryClient>();
const meHash = hashKey(queryKeys.me);

function personOf(data: unknown): string | null {
  const parsed = MeResponse.safeParse(data);
  return parsed.success ? parsed.data.user.id : null;
}

export function watchAiSession(queryClient: QueryClient) {
  onSessionEnded = (error) => {
    routeWriteError(queryClient, error);
  };
  if (watched.has(queryClient)) return;
  watched.add(queryClient);
  let userId = personOf(queryClient.getQueryData(queryKeys.me));
  queryClient.getQueryCache().subscribe((event) => {
    if (event.query.queryHash !== meHash) return;
    if (event.type === 'removed') {
      userId = null;
      resetAiActions();
      return;
    }
    if (event.type !== 'updated') return;
    const next = personOf(event.query.state.data);
    if (next === null) return;
    if (userId !== null && userId !== next) resetAiActions();
    userId = next;
  });
}
