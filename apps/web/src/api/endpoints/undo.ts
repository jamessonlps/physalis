import { UndoAgentSessionPreview, UndoAgentSessionResponse } from '@physalis/contracts';

import type { ApiClient } from '../core/client';
import { workspacePath, withSignal } from '../core/paths';

export async function fetchUndoPreview(client: ApiClient, workspaceId: string, sessionId: string, signal?: AbortSignal): Promise<UndoAgentSessionPreview> {
  return client.read({
    path: workspacePath(workspaceId, 'agent-sessions', sessionId, 'undo'),
    schema: UndoAgentSessionPreview,
    ...withSignal(signal),
  });
}

export async function applyUndo(client: ApiClient, workspaceId: string, sessionId: string): Promise<UndoAgentSessionResponse> {
  return client.write({
    method: 'POST',
    path: workspacePath(workspaceId, 'agent-sessions', sessionId, 'undo'),
    schema: UndoAgentSessionResponse,
  });
}
