import { MyWorkOutput } from '@physalis/contracts';

import type { ApiClient } from '../core/client';
import { workspacePath, withSignal } from '../core/paths';

export async function fetchMyWork(client: ApiClient, workspaceId: string, today: string, weekStart: string, signal?: AbortSignal): Promise<MyWorkOutput> {
  return client.read({
    path: workspacePath(workspaceId, 'my-work'),
    query: { today, weekStart },
    schema: MyWorkOutput,
    ...withSignal(signal),
  });
}
