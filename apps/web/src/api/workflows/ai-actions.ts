import { AiDescriptionPreview, AiSubtasksPreview, AiFilterPreview, type AiTaskInput, type FilterGroup, type AiFilterInput } from '@physalis/contracts';

import type { ApiClient } from '../core/client';
import { workspacePath, withSignal } from '../core/paths';
import { basisPhrases, NO_NEW_SUBTASKS_TEXT, FILTER_NOT_UNDERSTOOD_TEXT } from '../presenters/ai-actions';

export type AiReply<T> = { kind: 'ready'; result: T; basis: string[] } | { kind: 'empty'; message: string };

const TASK_BODY: AiTaskInput = {};

export async function generateDescription(client: ApiClient, workspaceId: string, task: string, signal?: AbortSignal): Promise<AiReply<string>> {
  const preview = await client.write({
    method: 'POST',
    path: workspacePath(workspaceId, 'tasks', task, 'ai', 'description'),
    body: TASK_BODY,
    schema: AiDescriptionPreview,
    maxAttempts: 1,
    ...withSignal(signal),
  });
  return { kind: 'ready', result: preview.markdown, basis: basisPhrases(preview.basis, 'description') };
}

export async function generateSubtasks(client: ApiClient, workspaceId: string, task: string, signal?: AbortSignal): Promise<AiReply<string[]>> {
  const preview = await client.write({
    method: 'POST',
    path: workspacePath(workspaceId, 'tasks', task, 'ai', 'subtasks'),
    body: TASK_BODY,
    schema: AiSubtasksPreview,
    maxAttempts: 1,
    ...withSignal(signal),
  });
  if (preview.titles.length === 0) return { kind: 'empty', message: NO_NEW_SUBTASKS_TEXT };
  return { kind: 'ready', result: preview.titles, basis: basisPhrases(preview.basis, 'subtasks') };
}

export async function generateFilter(client: ApiClient, workspaceId: string, listId: string, phrase: string, today: string, signal?: AbortSignal): Promise<AiReply<FilterGroup>> {
  const body: AiFilterInput = { phrase: phrase.trim(), today };
  const preview = await client.write({
    method: 'POST',
    path: workspacePath(workspaceId, 'lists', listId, 'ai', 'filter'),
    body,
    schema: AiFilterPreview,
    maxAttempts: 1,
    ...withSignal(signal),
  });
  if (preview.filter === null) return { kind: 'empty', message: FILTER_NOT_UNDERSTOOD_TEXT };
  return { kind: 'ready', result: preview.filter, basis: basisPhrases(preview.basis, 'filter') };
}
