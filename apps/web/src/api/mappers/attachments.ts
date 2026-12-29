import type { Attachment as ApiAttachment } from '@physalis/contracts';
import type { Attachment } from '@physalis/ui';

import { workspacePath } from '../core/paths';
import { toActor } from './actors';

const PREVIEW_MIME_TYPES: ReadonlySet<string> = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf']);

export const DEFAULT_BASE_URL = '/api';

export function fileContentPath(workspaceId: string, fileId: string, baseUrl: string = DEFAULT_BASE_URL): string {
  return `${baseUrl}${workspacePath(workspaceId, 'files', fileId, 'content')}`;
}

export function toAttachment(attachment: ApiAttachment, workspaceId: string, selfActorId: string | null, baseUrl: string = DEFAULT_BASE_URL): Attachment {
  return {
    id: attachment.id,
    name: attachment.file.name,
    mime: attachment.file.mimeType,
    sizeBytes: attachment.file.sizeBytes,
    status: 'ready',
    progress: 100,
    error: null,
    uploadedBy: toActor(attachment.author, selfActorId),
    at: attachment.createdAt,
    previewUrl: PREVIEW_MIME_TYPES.has(attachment.file.mimeType) ? fileContentPath(workspaceId, attachment.file.id, baseUrl) : null,
    downloadUrl: fileContentPath(workspaceId, attachment.file.id, baseUrl),
  };
}
