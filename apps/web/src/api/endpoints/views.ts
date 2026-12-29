import { View, ListViewsOutput } from '@physalis/contracts';

import type { ApiClient } from '../core/client';
import { workspacePath, withSignal } from '../core/paths';

export async function fetchViews(client: ApiClient, workspaceId: string, listId: string, signal?: AbortSignal): Promise<View[]> {
  const output = await client.read({ path: workspacePath(workspaceId, 'lists', listId, 'views'), schema: ListViewsOutput, ...withSignal(signal) });
  return output.items;
}
