import { TaskTagsOutput, DeleteTagResponse, SetTaskTagsResponse, type Tag as ApiTag } from '@physalis/contracts';

import type { ApiClient } from '../core/client';
import { workspacePath, withSignal } from '../core/paths';

export async function fetchTaskTags(client: ApiClient, workspaceId: string, idOrRef: string, signal?: AbortSignal): Promise<ApiTag[]> {
  const output = await client.read({
    path: workspacePath(workspaceId, 'tasks', idOrRef, 'tags'),
    schema: TaskTagsOutput,
    ...withSignal(signal),
  });
  return output.items;
}

export async function deleteTag(client: ApiClient, workspaceId: string, tagId: string): Promise<void> {
  await client.write({ method: 'DELETE', path: workspacePath(workspaceId, 'tags', tagId), schema: DeleteTagResponse });
}

export async function setTaskTags(client: ApiClient, workspaceId: string, taskId: string, tagIds: readonly string[]): Promise<string[]> {
  const result = await client.write({
    method: 'PUT',
    path: workspacePath(workspaceId, 'tasks', taskId, 'tags'),
    body: { tagIds },
    schema: SetTaskTagsResponse,
  });
  return result.tagIds;
}
