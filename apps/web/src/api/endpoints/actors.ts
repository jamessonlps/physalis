import { ListActorsOutput } from '@physalis/contracts';

import type { ApiClient } from '../core/client';
import { workspacePath, withSignal } from '../core/paths';

export async function fetchActors(client: ApiClient, workspaceId: string, signal?: AbortSignal): Promise<ListActorsOutput> {
  return client.read({
    path: workspacePath(workspaceId, 'actors'),
    schema: ListActorsOutput,
    ...withSignal(signal),
  });
}
