import type { TagUsage, NewTagInput, Tag, CategoryColor } from '@physalis/ui';
import { ListTagsOutput, CreateTagResponse, UpdateTagResponse } from '@physalis/contracts';

import type { ApiClient } from '../core/client';
import { isApiError } from '../core/errors';
import { workspacePath, withSignal } from '../core/paths';
import { toTagUsage, toTag } from '../mappers/tags';

export async function fetchTags(client: ApiClient, workspaceId: string, signal?: AbortSignal): Promise<TagUsage[]> {
  const output = await client.read({ path: workspacePath(workspaceId, 'tags'), schema: ListTagsOutput, ...withSignal(signal) });
  return output.items.map(toTagUsage);
}

export async function createTag(client: ApiClient, workspaceId: string, input: NewTagInput): Promise<Tag> {
  const created = await client.write({
    method: 'POST',
    path: workspacePath(workspaceId, 'tags'),
    body: { name: input.name, color: input.color },
    schema: CreateTagResponse,
  });
  return toTag(created);
}

export async function renameTag(client: ApiClient, workspaceId: string, tagId: string, name: string): Promise<Tag> {
  const renamed = await client.write({
    method: 'PATCH',
    path: workspacePath(workspaceId, 'tags', tagId),
    body: { name },
    schema: UpdateTagResponse,
  });
  return toTag(renamed);
}

export async function setTagColor(client: ApiClient, workspaceId: string, tagId: string, color: CategoryColor): Promise<Tag> {
  const recolored = await client.write({
    method: 'PATCH',
    path: workspacePath(workspaceId, 'tags', tagId),
    body: { color },
    schema: UpdateTagResponse,
  });
  return toTag(recolored);
}

export function isNameTaken(error: unknown): boolean {
  return isApiError(error) && error.kind === 'validation' && error.issues.some((issue) => issue.code === 'name_taken');
}
