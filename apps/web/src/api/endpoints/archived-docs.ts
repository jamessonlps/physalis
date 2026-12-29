import { RestoreDocResponse, ListArchivedDocsOutput, PAGE_LIMIT_MAX } from '@physalis/contracts';

import type { ApiClient } from '../core/client';
import { isApiError } from '../core/errors';
import { workspacePath, withSignal } from '../core/paths';

export type RestoreDocFailureReason = 'not-found' | 'not-archived' | 'location-archived';

export type RestoreDocResult =
  | { ok: true; ref: string; revision: number }
  | { ok: false; reason: RestoreDocFailureReason }
  | { ok: false; reason: 'failed'; traceId: string | null };

function restoreDocFailureOf(error: unknown): Exclude<RestoreDocResult, { ok: true }> {
  if (!isApiError(error)) return { ok: false, reason: 'failed', traceId: null };
  const codes = error.issues.map((issue) => issue.code);
  if (error.kind === 'not-found') return { ok: false, reason: 'not-found' };
  if (error.kind === 'validation' && codes.includes('not_archived')) return { ok: false, reason: 'not-archived' };
  if (error.kind === 'validation' && codes.includes('location_archived')) return { ok: false, reason: 'location-archived' };
  return { ok: false, reason: 'failed', traceId: error.traceId };
}

export async function restoreDoc(client: ApiClient, workspaceId: string, ref: string): Promise<RestoreDocResult> {
  try {
    const response = await client.write({
      method: 'POST',
      path: workspacePath(workspaceId, 'docs', ref, 'restore'),
      schema: RestoreDocResponse,
    });
    return { ok: true, ref: response.ref, revision: response.revision };
  } catch (error) {
    return restoreDocFailureOf(error);
  }
}

export interface ArchivedDocsPageParams {
  q?: string;
  cursor?: string | null;
}

export async function fetchArchivedDocsPage(
  client: ApiClient,
  workspaceId: string,
  params: ArchivedDocsPageParams = {},
  signal?: AbortSignal,
): Promise<ListArchivedDocsOutput> {
  const q = (params.q ?? '').trim();
  return client.read({
    path: workspacePath(workspaceId, 'archived-docs'),
    query: { q: q === '' ? null : q, cursor: params.cursor ?? null, limit: PAGE_LIMIT_MAX },
    schema: ListArchivedDocsOutput,
    ...withSignal(signal),
  });
}
