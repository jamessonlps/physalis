import type { ApiClient } from '../core/client';
import { fetchListPage } from '../endpoints/list-page';
import { parentCandidatesParams } from '../endpoints/organize';
import { fetchTask, fetchSubtasks } from '../endpoints/tasks';
import type { HierarchyIndex } from '../mappers/hierarchy';
import { toMoveSubjects, toParentCandidates, type MoveSelection, type MoveParts, type ParentCandidatesPage } from '../mappers/organize';

export async function fetchMoveSubjects(client: ApiClient, workspaceId: string, taskIds: readonly string[], index: HierarchyIndex): Promise<MoveSelection> {
  const parts: MoveParts[] = [];
  for (const taskId of taskIds) {
    const task = await fetchTask(client, workspaceId, taskId);
    if (task === null) continue;
    parts.push({ task, subtasks: await fetchSubtasks(client, workspaceId, task.id) });
  }
  return toMoveSubjects(parts, index);
}

export const PARENT_CANDIDATES_DEBOUNCE_MS = 250;

export async function fetchParentCandidatesPage(
  client: ApiClient,
  workspaceId: string,
  task: { id: string; ref: string; listId: string },
  index: HierarchyIndex,
  params: { q: string; cursor: string | null },
  signal?: AbortSignal,
): Promise<ParentCandidatesPage> {
  const page = await fetchListPage(client, workspaceId, task.listId, parentCandidatesParams(params.q), params.cursor, signal);
  return { items: toParentCandidates(task, page.items, index), nextCursor: page.nextCursor };
}
