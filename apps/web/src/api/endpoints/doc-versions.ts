import {
  DOC_VERSION_BASE_MOVED,
  DOC_VERSION_UNCHANGED,
  DocRestoreOutcome,
  DocVersionOutput,
  ListDocVersionsOutput,
  RestoreDocVersionResponse,
  type DocVersionCompare,
} from '@physalis/contracts';

import type { ApiClient } from '../core/client';
import { isApiError } from '../core/errors';
import { withSignal, workspacePath } from '../core/paths';
import type { OnWriteError } from './trash';

export function fetchDocVersions(client: ApiClient, workspaceId: string, ref: string, cursor: string | null, signal?: AbortSignal): Promise<ListDocVersionsOutput> {
  return client.read({ path: workspacePath(workspaceId, 'docs', ref, 'versions'), query: { cursor }, schema: ListDocVersionsOutput, ...withSignal(signal) });
}

export function fetchDocVersion(client: ApiClient, workspaceId: string, ref: string, versionId: string, compare: DocVersionCompare, signal?: AbortSignal): Promise<DocVersionOutput> {
  return client.read({ path: workspacePath(workspaceId, 'docs', ref, 'versions', versionId), query: { compare }, schema: DocVersionOutput, ...withSignal(signal) });
}

export function fetchDocRestore(client: ApiClient, workspaceId: string, ref: string, operationId: string, signal?: AbortSignal): Promise<DocRestoreOutcome> {
  return client.read({ path: workspacePath(workspaceId, 'docs', ref, 'restores', operationId), schema: DocRestoreOutcome, ...withSignal(signal) });
}

export type RestoreDocVersionResult =
  | { ok: true; operationId: string }
  | { ok: false; reason: typeof DOC_VERSION_BASE_MOVED | typeof DOC_VERSION_UNCHANGED | 'not-found' }
  | { ok: false; reason: 'failed'; traceId: string | null };

export async function restoreDocVersion(
  client: ApiClient,
  workspaceId: string,
  ref: string,
  versionId: string,
  body: { baseVersionId: string; hunks?: string[] },
  onError?: OnWriteError,
): Promise<RestoreDocVersionResult> {
  try {
    const response = await client.write({ method: 'POST', path: workspacePath(workspaceId, 'docs', ref, 'versions', versionId, 'restore'), body, schema: RestoreDocVersionResponse });
    return { ok: true, operationId: response.operationId };
  } catch (error) {
    onError?.(error);
    if (!isApiError(error)) return { ok: false, reason: 'failed', traceId: null };
    if (error.kind === 'not-found') return { ok: false, reason: 'not-found' };
    if (error.kind === 'conflict' && error.reason === 'revision') return { ok: false, reason: DOC_VERSION_BASE_MOVED };
    if (error.kind === 'validation' && error.issues.some((issue) => issue.code === DOC_VERSION_UNCHANGED)) return { ok: false, reason: DOC_VERSION_UNCHANGED };
    return { ok: false, reason: 'failed', traceId: error.traceId };
  }
}
