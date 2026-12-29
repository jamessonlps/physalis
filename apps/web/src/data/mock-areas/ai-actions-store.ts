import { AI_IDLE, type AiRun, type FilterGroup } from '@physalis/ui';

import { draftDescription, filterFromPhrase, suggestSubtasks } from './ai-actions-sim';
import { getState } from './engine/store';
import { listFields } from './selectors/base';
import type { AppState } from './engine/types';

const GENERATE_MS = 1300;

export interface TaskAiState {
  description: AiRun<string>;
  subtasks: AiRun<string[]>;
}

export interface FilterAiState {
  run: AiRun<FilterGroup>;
  phrase: string;
}

interface AiStoreState {
  tasks: Record<string, TaskAiState>;
  filters: Record<string, FilterAiState>;
}

const IDLE_TASK: TaskAiState = { description: AI_IDLE, subtasks: AI_IDLE };
export const IDLE_FILTER: FilterAiState = { run: AI_IDLE, phrase: '' };

let state: AiStoreState = { tasks: {}, filters: {} };
const listeners = new Set<() => void>();
const timers = new Map<string, number>();

export function getAiState(): AiStoreState {
  return state;
}

export function subscribeAi(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function setState(next: AiStoreState) {
  state = next;
  for (const listener of listeners) listener();
}

export function taskAiOf(store: AiStoreState, taskId: string): TaskAiState {
  return store.tasks[taskId] ?? IDLE_TASK;
}

export function filterAiOf(store: AiStoreState, listId: string): FilterAiState {
  return store.filters[listId] ?? IDLE_FILTER;
}

function setTask(taskId: string, patch: Partial<TaskAiState>) {
  setState({ ...state, tasks: { ...state.tasks, [taskId]: { ...taskAiOf(state, taskId), ...patch } } });
}

function setFilter(listId: string, next: FilterAiState) {
  setState({ ...state, filters: { ...state.filters, [listId]: next } });
}

function schedule(key: string, action: () => void) {
  window.clearTimeout(timers.get(key));
  timers.set(
    key,
    window.setTimeout(() => {
      timers.delete(key);
      action();
    }, GENERATE_MS),
  );
}

function cancel(key: string) {
  window.clearTimeout(timers.get(key));
  timers.delete(key);
}

export function resetAi() {
  for (const key of [...timers.keys()]) cancel(key);
  setState({ tasks: {}, filters: {} });
}

function failureOf(kind: 'description' | 'subtasks' | 'filter'): string {
  switch (kind) {
    case 'description':
      return "Brain didn't respond. The description wasn't written and nothing was changed. Try again.";
    case 'subtasks':
      return "Brain didn't respond. No subtasks were created. Try again.";
    case 'filter':
      return "Brain didn't respond. The filter wasn't created and nothing was changed. Try again.";
  }
}

function taskContext(current: AppState, taskId: string) {
  const task = current.tasks[taskId];
  if (!task) return null;
  const parent = task.parentId ? current.tasks[task.parentId] : undefined;
  const subtasks = Object.values(current.tasks).filter((item) => item.parentId === task.id && !item.archived);
  const checklistItems = current.checklists.filter((item) => item.taskId === task.id).flatMap((item) => item.items.map((entry) => entry.text));
  return { task, parent, subtasks, checklistItems };
}

export function generateForTask(taskId: string, kind: 'description' | 'subtasks') {
  const key = `${taskId}:${kind}`;
  setTask(taskId, { [kind]: { status: 'generating' } });
  schedule(key, () => {
    const current = getState();
    const context = taskContext(current, taskId);
    if (current.simulation.aiError || !context) {
      setTask(taskId, { [kind]: { status: 'error', message: failureOf(kind) } });
      return;
    }
    if (kind === 'description') {
      const generated = draftDescription({
        title: context.task.title,
        type: context.task.type,
        subtasks: context.subtasks.map((item) => item.title),
        checklistItems: context.checklistItems,
        commentCount: current.comments.filter((item) => item.taskId === taskId).length,
        parentTitle: context.parent?.title ?? null,
      });
      setTask(taskId, { description: { status: 'ready', result: generated.result, basis: generated.basis } });
      return;
    }
    const generated = suggestSubtasks({
      title: context.task.title,
      type: context.task.type,
      existing: context.subtasks.map((item) => item.title),
    });
    if (generated.result.length === 0) {
      setTask(taskId, { subtasks: { status: 'error', message: "Brain didn't find new subtasks beyond the existing ones." } });
      return;
    }
    setTask(taskId, { subtasks: { status: 'ready', result: generated.result, basis: generated.basis } });
  });
}

export function discardForTask(taskId: string, kind: 'description' | 'subtasks') {
  cancel(`${taskId}:${kind}`);
  setTask(taskId, { [kind]: AI_IDLE });
}

export function generateFilter(listId: string, phrase: string) {
  const key = `filter:${listId}`;
  setFilter(listId, { run: { status: 'generating' }, phrase });
  schedule(key, () => {
    const current = getState();
    if (current.simulation.aiError) {
      setFilter(listId, { run: { status: 'error', message: failureOf('filter') }, phrase });
      return;
    }
    const assignees = Object.values(current.actors);
    const generated = filterFromPhrase(phrase, {
      today: current.today,
      fields: listFields(current, listId),
      assignees,
      tags: current.tags,
    });
    if (!generated) {
      setFilter(listId, {
        run: { status: 'error', message: 'Brain didn\'t understand the filter. Mention priority, due date, assignee, type, or tag, such as "urgent with no assignee".' },
        phrase,
      });
      return;
    }
    setFilter(listId, { run: { status: 'ready', result: generated.result, basis: generated.basis }, phrase });
  });
}

export function discardFilter(listId: string) {
  cancel(`filter:${listId}`);
  setFilter(listId, IDLE_FILTER);
}
