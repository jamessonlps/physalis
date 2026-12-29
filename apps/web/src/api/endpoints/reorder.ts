import { ReorderTaskResponse, type ReorderTaskInput } from '@physalis/contracts';

import type { ApiClient } from '../core/client';
import { isApiError } from '../core/errors';
import { workspacePath } from '../core/paths';
import { isTaskArchived } from './tasks';

export type ReorderBody = Omit<ReorderTaskInput, 'taskId'>;

export interface MoveRequest {
  taskId: string;
  body: ReorderBody;
}

export type ReorderOutcome =
  | { kind: 'moved'; response: ReorderTaskResponse }
  | { kind: 'order' }
  | { kind: 'revision' }
  | { kind: 'archived' }
  | { kind: 'not-found' };

export async function sendReorder(client: ApiClient, workspaceId: string, request: MoveRequest): Promise<ReorderOutcome> {
  try {
    const response = await client.write({
      method: 'POST',
      path: workspacePath(workspaceId, 'tasks', request.taskId, 'reorder'),
      body: request.body,
      schema: ReorderTaskResponse,
    });
    return { kind: 'moved', response };
  } catch (error) {
    if (isTaskArchived(error)) return { kind: 'archived' };
    if (isApiError(error)) {
      if (error.kind === 'not-found') return { kind: 'not-found' };
      if (error.kind === 'conflict' && error.reason === 'order') return { kind: 'order' };
      if (error.kind === 'conflict' && error.reason === 'revision') return { kind: 'revision' };
    }
    throw error;
  }
}
