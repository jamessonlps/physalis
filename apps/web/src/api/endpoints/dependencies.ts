import { TaskLinksOutput, LINK_CANDIDATES_QUERY_MAX, LinkCandidatesOutput, TaskOutput, type TaskLink, type LinkedTask } from '@physalis/contracts';

import type { ApiClient } from '../core/client';
import { isApiError } from '../core/errors';
import { workspacePath, withSignal } from '../core/paths';

export async function fetchTaskLinks(client: ApiClient, workspaceId: string, idOrRef: string, signal?: AbortSignal): Promise<TaskLink[]> {
  const output = await client.read({ path: workspacePath(workspaceId, 'tasks', idOrRef, 'links'), schema: TaskLinksOutput, ...withSignal(signal) });
  return output.items;
}

export const LINK_CANDIDATES_PAGE_SIZE = 100;

function candidatesQuery(q: string): string | null {
  const text = q.trim().slice(0, LINK_CANDIDATES_QUERY_MAX).trim();
  return text === '' ? null : text;
}

export async function fetchLinkCandidates(
  client: ApiClient,
  workspaceId: string,
  idOrRef: string,
  q: string,
  signal?: AbortSignal,
): Promise<{ items: LinkedTask[]; hasMore: boolean }> {
  const output = await client.read({
    path: workspacePath(workspaceId, 'tasks', idOrRef, 'link-candidates'),
    query: { q: candidatesQuery(q), limit: LINK_CANDIDATES_PAGE_SIZE },
    schema: LinkCandidatesOutput,
    ...withSignal(signal),
  });
  return { items: output.items, hasMore: output.items.length >= LINK_CANDIDATES_PAGE_SIZE };
}

export async function activeTaskIdOf(client: ApiClient, workspaceId: string, ref: string): Promise<string | null> {
  try {
    const task = await client.read({ path: workspacePath(workspaceId, 'tasks', ref), schema: TaskOutput });
    return task.archivedAt === null ? task.id : null;
  } catch (error) {
    if (isApiError(error) && error.kind === 'not-found') return null;
    throw error;
  }
}
