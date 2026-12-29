import { GetLatestImportOutput, RequestImportRetryResponse } from '@physalis/contracts';

import type { ApiClient } from '../core/client';
import { isApiError } from '../core/errors';
import { workspacePath, withSignal } from '../core/paths';

export async function fetchLatestImport(client: ApiClient, workspaceId: string, signal?: AbortSignal): Promise<GetLatestImportOutput> {
  return client.read({ path: workspacePath(workspaceId, 'imports', 'latest'), schema: GetLatestImportOutput, ...withSignal(signal) });
}

export type RetryRequestResult =
  | { ok: true; queued: number }
  | { ok: false; reason: 'not-found' }
  | { ok: false; reason: 'failed'; traceId: string | null };

async function requestRetry(client: ApiClient, path: string): Promise<RetryRequestResult> {
  try {
    const response = await client.write({ method: 'POST', path, schema: RequestImportRetryResponse });
    return { ok: true, queued: response.queued };
  } catch (error) {
    if (!isApiError(error)) return { ok: false, reason: 'failed', traceId: null };
    if (error.kind === 'not-found') return { ok: false, reason: 'not-found' };
    return { ok: false, reason: 'failed', traceId: error.traceId };
  }
}

export function requestNoteRetry(client: ApiClient, workspaceId: string, noteId: string): Promise<RetryRequestResult> {
  return requestRetry(client, workspacePath(workspaceId, 'import-notes', noteId, 'retry'));
}

export function requestFailedRetry(client: ApiClient, workspaceId: string, importId: string): Promise<RetryRequestResult> {
  return requestRetry(client, workspacePath(workspaceId, 'imports', importId, 'retry-failed'));
}
