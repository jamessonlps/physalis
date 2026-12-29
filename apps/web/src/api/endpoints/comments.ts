import {
  ListCommentsOutput,
  PAGE_LIMIT_MAX,
  CreateCommentResponse,
  UpdateCommentResponse,
  DeleteCommentResponse,
  type Comment as ApiComment,
} from '@physalis/contracts';

import type { ApiClient } from '../core/client';
import { workspacePath, withSignal } from '../core/paths';

export async function fetchComments(client: ApiClient, workspaceId: string, taskId: string, signal?: AbortSignal): Promise<ApiComment[]> {
  const comments: ApiComment[] = [];
  let cursor: string | null = null;
  do {
    const page: ListCommentsOutput = await client.read({
      path: workspacePath(workspaceId, 'tasks', taskId, 'comments'),
      query: { limit: PAGE_LIMIT_MAX, cursor },
      schema: ListCommentsOutput,
      ...withSignal(signal),
    });
    comments.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor !== null);
  return comments;
}

export async function createComment(client: ApiClient, workspaceId: string, taskId: string, bodyMd: string): Promise<ApiComment> {
  return client.write({
    method: 'POST',
    path: workspacePath(workspaceId, 'tasks', taskId, 'comments'),
    body: { bodyMd },
    schema: CreateCommentResponse,
  });
}

export async function editComment(client: ApiClient, workspaceId: string, taskId: string, commentId: string, bodyMd: string): Promise<ApiComment> {
  return client.write({
    method: 'PATCH',
    path: workspacePath(workspaceId, 'tasks', taskId, 'comments', commentId),
    body: { bodyMd },
    schema: UpdateCommentResponse,
  });
}

export async function deleteComment(client: ApiClient, workspaceId: string, taskId: string, commentId: string): Promise<void> {
  await client.write({ method: 'DELETE', path: workspacePath(workspaceId, 'tasks', taskId, 'comments', commentId), schema: DeleteCommentResponse });
}
