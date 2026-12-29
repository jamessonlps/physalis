import { ListWorkPeriodsOutput, WorkPeriodOutput } from '@physalis/contracts';

import type { ApiClient } from '../core/client';
import { isApiError } from '../core/errors';
import { workspacePath, withSignal } from '../core/paths';

export const SESSIONS_PAGE_SIZE = 20;

export async function fetchSessionsPage(
  client: ApiClient,
  workspaceId: string,
  connectionId: string,
  cursor: string | null,
  signal?: AbortSignal,
): Promise<ListWorkPeriodsOutput> {
  return client.read({
    path: workspacePath(workspaceId, 'agent-sessions'),
    query: { connectionId, limit: SESSIONS_PAGE_SIZE, cursor },
    schema: ListWorkPeriodsOutput,
    ...withSignal(signal),
  });
}

export async function fetchSession(client: ApiClient, workspaceId: string, sessionId: string, signal?: AbortSignal): Promise<WorkPeriodOutput | null> {
  try {
    return await client.read({ path: workspacePath(workspaceId, 'agent-sessions', sessionId), schema: WorkPeriodOutput, ...withSignal(signal) });
  } catch (error) {
    if (isApiError(error) && error.kind === 'not-found') return null;
    throw error;
  }
}
