import type { CustomFieldData } from '@physalis/ui';
import { TaskFieldsOutput, SetTaskFieldsResponse } from '@physalis/contracts';

import type { ApiClient } from '../core/client';
import { workspacePath, withSignal } from '../core/paths';
import { toFieldChanges } from '../endpoints/task-fields';
import { toFieldData } from '../mappers/task-fields';

export async function fetchTaskFields(client: ApiClient, workspaceId: string, idOrRef: string, signal?: AbortSignal): Promise<Record<string, CustomFieldData>> {
  const output = await client.read({
    path: workspacePath(workspaceId, 'tasks', idOrRef, 'fields'),
    schema: TaskFieldsOutput,
    ...withSignal(signal),
  });
  return toFieldData(output.fields);
}

export async function setTaskFields(
  client: ApiClient,
  workspaceId: string,
  taskId: string,
  values: Readonly<Record<string, CustomFieldData>>,
): Promise<Record<string, CustomFieldData>> {
  const output = await client.write({
    method: 'PATCH',
    path: workspacePath(workspaceId, 'tasks', taskId, 'fields'),
    body: { changes: toFieldChanges(values) },
    schema: SetTaskFieldsResponse,
  });
  return toFieldData(output.fields);
}
