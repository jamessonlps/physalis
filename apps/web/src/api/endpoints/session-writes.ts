import { ListSessionWritesOutput } from '@physalis/contracts';

import type { ApiClient } from '../core/client';
import { workspacePath, withSignal } from '../core/paths';

export const SESSION_WRITES_PAGE_SIZE = 50;

export async function fetchSessionWritesPage(
  client: ApiClient,
  workspaceId: string,
  sessionId: string,
  cursor: string | null,
  signal?: AbortSignal,
): Promise<ListSessionWritesOutput> {
  return client.read({
    path: workspacePath(workspaceId, 'agent-sessions', sessionId, 'writes'),
    query: { limit: SESSION_WRITES_PAGE_SIZE, cursor },
    schema: ListSessionWritesOutput,
    ...withSignal(signal),
  });
}
