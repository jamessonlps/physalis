import {
  ArchiveDocResponse,
  DeleteDocResponse,
  DOC_ARCHIVED_CODE,
  PurgeTrashedDocResponse,
  RestoreDocFromTrashResponse,
  TRASH_ERROR_CODES,
} from '@physalis/contracts';

import type { ApiClient } from '../core/client';
import { isApiError } from '../core/errors';
import { workspacePath } from '../core/paths';
import type { OnWriteError } from './trash';

type Failed = { ok: false; reason: 'failed'; traceId: string | null };

export type ArchiveDocResult = { ok: true; ref: string; revision: number; archivedAt: string } | { ok: false; reason: 'not-found' | 'already-archived' } | Failed;

export type DeleteDocResult = { ok: true; ref: string; revision: number; deletedAt: string } | { ok: false; reason: 'not-found' } | Failed;

export type RestoreDocFromTrashResult =
  | { ok: true; ref: string; revision: number }
  | { ok: false; reason: 'not-found' | 'not-in-trash' | 'location-archived' }
  | Failed;

export type PurgeDocResult = { ok: true; ref: string } | { ok: false; reason: 'not-found' | 'not-in-trash' } | Failed;

function failureOf<Reason extends string>(error: unknown, codes: Readonly<Record<string, Reason>>): { ok: false; reason: Reason | 'not-found' } | Failed {
  if (!isApiError(error)) return { ok: false, reason: 'failed', traceId: null };
  if (error.kind === 'not-found') return { ok: false, reason: 'not-found' };
  if (error.kind === 'validation') {
    for (const issue of error.issues) {
      const reason = codes[issue.code];
      if (reason !== undefined) return { ok: false, reason };
    }
  }
  return { ok: false, reason: 'failed', traceId: error.traceId };
}

export async function archiveDoc(client: ApiClient, workspaceId: string, ref: string, onError?: OnWriteError): Promise<ArchiveDocResult> {
  try {
    const response = await client.write({ method: 'POST', path: workspacePath(workspaceId, 'docs', ref, 'archive'), schema: ArchiveDocResponse });
    return { ok: true, ref: response.ref, revision: response.revision, archivedAt: response.archivedAt };
  } catch (error) {
    onError?.(error);
    return failureOf(error, { [DOC_ARCHIVED_CODE]: 'already-archived' });
  }
}

export async function deleteDoc(client: ApiClient, workspaceId: string, ref: string, onError?: OnWriteError): Promise<DeleteDocResult> {
  try {
    const response = await client.write({ method: 'DELETE', path: workspacePath(workspaceId, 'docs', ref), schema: DeleteDocResponse });
    return { ok: true, ref: response.ref, revision: response.revision, deletedAt: response.deletedAt };
  } catch (error) {
    onError?.(error);
    return failureOf(error, {});
  }
}

export async function restoreDocFromTrash(client: ApiClient, workspaceId: string, ref: string, onError?: OnWriteError): Promise<RestoreDocFromTrashResult> {
  try {
    const response = await client.write({ method: 'POST', path: workspacePath(workspaceId, 'docs', ref, 'restore-from-trash'), schema: RestoreDocFromTrashResponse });
    return { ok: true, ref: response.ref, revision: response.revision };
  } catch (error) {
    onError?.(error);
    return failureOf(error, { [TRASH_ERROR_CODES.notInTrash]: 'not-in-trash', [TRASH_ERROR_CODES.locationArchived]: 'location-archived' });
  }
}

export async function purgeDocFromTrash(client: ApiClient, workspaceId: string, ref: string, onError?: OnWriteError): Promise<PurgeDocResult> {
  try {
    const response = await client.write({ method: 'DELETE', path: workspacePath(workspaceId, 'trash', 'docs', ref), schema: PurgeTrashedDocResponse });
    return { ok: true, ref: response.ref };
  } catch (error) {
    onError?.(error);
    return failureOf(error, { [TRASH_ERROR_CODES.notInTrash]: 'not-in-trash' });
  }
}
