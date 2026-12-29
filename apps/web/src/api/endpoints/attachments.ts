import {
  ListAttachmentsOutput,
  AddAttachmentResponse,
  RemoveAttachmentResponse,
  DiscardFileResponse,
  type Attachment as ApiAttachment,
} from '@physalis/contracts';

import type { ApiClient } from '../core/client';
import { isApiError, writeFailureOf, type WriteFailure } from '../core/errors';
import { workspacePath, withSignal } from '../core/paths';

export async function fetchAttachments(client: ApiClient, workspaceId: string, ownerId: string, signal?: AbortSignal): Promise<ApiAttachment[]> {
  const output = await client.read({
    path: workspacePath(workspaceId, 'items', ownerId, 'attachments'),
    schema: ListAttachmentsOutput,
    ...withSignal(signal),
  });
  return output.items;
}

export async function linkAttachment(client: ApiClient, workspaceId: string, ownerId: string, fileId: string): Promise<ApiAttachment> {
  return client.write({
    method: 'POST',
    path: workspacePath(workspaceId, 'items', ownerId, 'attachments'),
    body: { fileId },
    schema: AddAttachmentResponse,
  });
}

export async function unlinkAttachment(client: ApiClient, workspaceId: string, ownerId: string, attachmentId: string): Promise<void> {
  await client.write({ method: 'DELETE', path: workspacePath(workspaceId, 'items', ownerId, 'attachments', attachmentId), schema: RemoveAttachmentResponse });
}

export type RemoveAttachmentOutcome = { ok: true } | ({ ok: false } & WriteFailure);

export async function removeAttachmentOutcome(client: ApiClient, workspaceId: string, ownerId: string, attachmentId: string): Promise<RemoveAttachmentOutcome> {
  try {
    await unlinkAttachment(client, workspaceId, ownerId, attachmentId);
    return { ok: true };
  } catch (error) {
    if (isApiError(error) && error.kind === 'not-found') return { ok: true };
    return { ok: false, ...writeFailureOf(error) };
  }
}

export async function discardFile(client: ApiClient, workspaceId: string, fileId: string): Promise<void> {
  await client.write({ method: 'DELETE', path: workspacePath(workspaceId, 'files', fileId), schema: DiscardFileResponse });
}
