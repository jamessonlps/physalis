import type { Recurrence } from '@physalis/ui';
import { TaskRecurrenceOutput, SetTaskRecurrenceResponse } from '@physalis/contracts';

import type { ApiClient } from '../core/client';
import { workspacePath, withSignal } from '../core/paths';
import { toApiRecurrence } from '../endpoints/recurrence';
import { toRecurrence } from '../mappers/recurrence';

export async function fetchTaskRecurrence(client: ApiClient, workspaceId: string, idOrRef: string, signal?: AbortSignal): Promise<Recurrence | null> {
  const output = await client.read({
    path: workspacePath(workspaceId, 'tasks', idOrRef, 'recurrence'),
    schema: TaskRecurrenceOutput,
    ...withSignal(signal),
  });
  return toRecurrence(output.recurrence);
}

export async function setTaskRecurrence(client: ApiClient, workspaceId: string, taskId: string, recurrence: Recurrence | null): Promise<Recurrence | null> {
  const output = await client.write({
    method: 'PUT',
    path: workspacePath(workspaceId, 'tasks', taskId, 'recurrence'),
    body: { recurrence: recurrence === null ? null : toApiRecurrence(recurrence) },
    schema: SetTaskRecurrenceResponse,
  });
  return toRecurrence(output.recurrence);
}
