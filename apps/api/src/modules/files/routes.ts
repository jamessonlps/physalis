import { ATTACHMENT_MAX_BYTES, AttachmentId, FileId } from '@physalis/contracts';
import { contentDisposition, StorageFailure } from '@physalis/core';
import { createRoute, z, type RouteHandler } from '@hono/zod-openapi';
import type { AppDeps, AppEnv } from '../../platform/deps.ts';
import {
  AddAttachmentBodySchema,
  AttachmentSchema,
  DiscardFileResponseSchema,
  FileResponseSchema,
  ListAttachmentsOutputSchema,
  RemoveAttachmentResponseSchema,
  OCTET_STREAM,
} from './schemas.ts';
import { ERROR_RESPONSES, executionContext, IdempotencyHeader, SESSION_SECURITY, WorkspaceParam } from '../../platform/http/route-kit.ts';

const TAG = 'Files and attachments';

const FileParam = WorkspaceParam.extend({ fileId: FileId });
const OwnerParam = WorkspaceParam.extend({ ownerId: z.uuid().describe('The id (UUID) of the task or doc; the ref is not valid.') });
const AttachmentParam = OwnerParam.extend({ attachmentId: AttachmentId });

const READ_ERRORS = {
  401: ERROR_RESPONSES.unauthenticated,
  403: ERROR_RESPONSES.forbidden,
  404: ERROR_RESPONSES.notFound,
  422: ERROR_RESPONSES.validation,
  500: ERROR_RESPONSES.internal,
} as const;

const WRITE_ERRORS = {
  ...READ_ERRORS,
  409: ERROR_RESPONSES.idempotencyConflict,
  413: ERROR_RESPONSES.payloadTooLarge,
  415: ERROR_RESPONSES.unsupportedMediaType,
} as const;

const REPLAYED = z.object({ 'Idempotency-Replayed': z.literal('true').optional() });

const WRITE_NOTE =
  'Only the person writes attachments (an agent gets 403). Requires the `Idempotency-Key` header: the same key with the same request returns the stored response, ' +
  'with `Idempotency-Replayed: true`; with a different request, 409 with `details.reason: idempotency`.';

export const uploadFileRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/files',
  tags: [TAG],
  summary: 'Upload a file',
  description:
    'The body is the raw file (`application/octet-stream`, any `Content-Type`), up to 25 MB, streamed to the storage; the name goes in `?name=` ' +
    '(1 to 255 characters, with no control characters). `Content-Length` is required (422 on `header.content-length` with `required`), and above 25 MB ' +
    'it returns 413 before opening the storage; a body that exceeds the limit or the declared size mid-upload also returns 413, and one that ends early returns 422 ' +
    '`length_mismatch`. An empty body is 422 on `body` with `empty`. The served type comes from the first bytes (PNG, JPEG, GIF, WebP and PDF) or from a closed list of ' +
    'declared types; everything else is `application/octet-stream`. **It takes no `Idempotency-Key`**: a streamed body does not repeat; trying again is a new upload, and the ' +
    'file left unfinished is removed by the worker cleanup. The file arrives ready but loose: attach it to a task or a doc, or discard it. Only the person uploads (an agent, 403). ' +
    'Storage down or turned off returns 503 `storage_unavailable`.',
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam,
    query: z.object({ name: z.string().describe('The name of the file.') }),
    body: { required: true, description: 'The raw file.', content: OCTET_STREAM },
  },
  responses: {
    201: { description: 'The stored file.', content: { 'application/json': { schema: FileResponseSchema } } },
    401: ERROR_RESPONSES.unauthenticated,
    403: ERROR_RESPONSES.forbidden,
    404: ERROR_RESPONSES.notFound,
    413: ERROR_RESPONSES.fileTooLarge,
    422: ERROR_RESPONSES.lengthMismatch,
    500: ERROR_RESPONSES.internal,
    503: ERROR_RESPONSES.storageUnavailable,
  },
});

export const getFileContentRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/files/{fileId}/content',
  tags: [TAG],
  summary: 'Download the content of a file',
  description:
    'The content goes through the API, streamed (never a presigned URL). `Content-Type` is the stored type, with `X-Content-Type-Options: nosniff`; `Content-Disposition` is ' +
    '`inline` only for PNG, JPEG, GIF, WebP and PDF and `attachment` for everything else (SVG never inline), with an ASCII `filename` and a UTF-8 `filename*`. Only a ready file of the workspace ' +
    '(anything else is 404). Only the person downloads (an agent, 403).',
  security: SESSION_SECURITY,
  request: { params: FileParam },
  responses: {
    200: { description: 'The bytes of the file.', content: OCTET_STREAM },
    401: ERROR_RESPONSES.unauthenticated,
    403: ERROR_RESPONSES.forbidden,
    404: ERROR_RESPONSES.notFound,
    422: ERROR_RESPONSES.validation,
    500: ERROR_RESPONSES.internal,
    503: ERROR_RESPONSES.storageUnavailable,
  },
});

export const discardFileRoute = createRoute({
  method: 'delete',
  path: '/workspaces/{workspaceId}/files/{fileId}',
  tags: [TAG],
  summary: 'Discard a file that was not attached',
  description:
    `${WRITE_NOTE} It is the "cancel" and the "remove" of an upload that was left unattached: a pending or ready file with no active link becomes deleted (the object is removed by the worker cleanup). ` +
    'With an active link it is 422 `file_in_use` on `fileId`; already deleted, nonexistent or from another workspace, 404.',
  security: SESSION_SECURITY,
  request: { params: FileParam, headers: IdempotencyHeader },
  responses: {
    200: {
      description: 'The id of the discarded file; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: REPLAYED,
      content: { 'application/json': { schema: DiscardFileResponseSchema } },
    },
    ...WRITE_ERRORS,
  },
});

export const listAttachmentsRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/items/{ownerId}/attachments',
  tags: [TAG],
  summary: 'Attachments of a task or a doc',
  description:
    'In creation order, without the detached ones. An owner that is deleted, archived, from another workspace or does not exist is 404; of another type, 422 `owner_not_supported` on `ownerId`. ' +
    'Only the person reads (an agent, 403).',
  security: SESSION_SECURITY,
  request: { params: OwnerParam },
  responses: {
    200: { description: 'The attachments of the owner.', content: { 'application/json': { schema: ListAttachmentsOutputSchema } } },
    ...READ_ERRORS,
  },
});

export const addAttachmentRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/items/{ownerId}/attachments',
  tags: [TAG],
  summary: 'Attach a file to a task or a doc',
  description:
    `${WRITE_NOTE} The file must be ready and not already actively linked to this same owner (422 \`file_not_available\` or \`file_already_attached\` on \`fileId\`; from another workspace, nonexistent, or private to another person's chat, 404). Multiple owners may share the same file. ` +
    'The owner is a visible task or doc (404; of another type, 422 `owner_not_supported`; archived, 422 `owner_archived`, both on `ownerId`). ' +
    'Attaching to a task writes `add_attachment` in its activity, without changing the revision; a doc does not write.',
  security: SESSION_SECURITY,
  request: {
    params: OwnerParam,
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: AddAttachmentBodySchema } } },
  },
  responses: {
    201: { description: 'The created attachment.', content: { 'application/json': { schema: AttachmentSchema } } },
    200: {
      description: 'Idempotent replay: the attachment this key already created, as it was the first time.',
      headers: z.object({ 'Idempotency-Replayed': z.literal('true') }),
      content: { 'application/json': { schema: AttachmentSchema } },
    },
    ...WRITE_ERRORS,
  },
});

export const removeAttachmentRoute = createRoute({
  method: 'delete',
  path: '/workspaces/{workspaceId}/items/{ownerId}/attachments/{attachmentId}',
  tags: [TAG],
  summary: 'Detach an attachment',
  description:
    `${WRITE_NOTE} The link is detached, and the file becomes deleted only when no active link remains on any owner (the worker cleanup then removes the object). A link that does not exist, belongs to another owner or was already detached returns 404. ` +
    'Detaching from a task writes `remove_attachment` in its activity.',
  security: SESSION_SECURITY,
  request: { params: AttachmentParam, headers: IdempotencyHeader },
  responses: {
    200: {
      description: 'The id of the detached attachment; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: REPLAYED,
      content: { 'application/json': { schema: RemoveAttachmentResponseSchema } },
    },
    ...WRITE_ERRORS,
  },
});

function declaredLength(value: string | undefined): number | null {
  if (value === undefined) return null;
  return /^\d+$/.test(value) ? Number(value) : Number.NaN;
}

export function uploadFileHandler(deps: AppDeps): RouteHandler<typeof uploadFileRoute, AppEnv> {
  return async (c) => {
    const { workspaceId } = c.req.valid('param');
    const { name } = c.req.valid('query');
    const contentLength = declaredLength(c.req.header('content-length'));
    if (contentLength !== null && contentLength > ATTACHMENT_MAX_BYTES) throw new StorageFailure('too_large');
    const ctx = await executionContext(deps, c, workspaceId);
    const file = await deps.core.uploadFile(ctx, {
      name,
      contentType: c.req.header('content-type') ?? null,
      contentLength,
      body: c.req.raw.body ?? new Blob([]).stream(),
    });
    return c.json(file, 201);
  };
}

export function getFileContentHandler(deps: AppDeps): RouteHandler<typeof getFileContentRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, fileId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { file, body } = await deps.core.openFile(ctx, fileId);
    return c.body(body, 200, {
      'Content-Type': file.mimeType,
      'Content-Length': String(file.sizeBytes),
      'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': contentDisposition(file.name, file.mimeType),
    });
  };
}

export function discardFileHandler(deps: AppDeps): RouteHandler<typeof discardFileRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, fileId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.discardFile(ctx, fileId, c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function listAttachmentsHandler(deps: AppDeps): RouteHandler<typeof listAttachmentsRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, ownerId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    return c.json(await deps.core.listAttachments(ctx, ownerId), 200);
  };
}

export function addAttachmentHandler(deps: AppDeps): RouteHandler<typeof addAttachmentRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, ownerId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.addAttachment(ctx, ownerId, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
    if (!replayed) return c.json(response, 201);
    c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function removeAttachmentHandler(deps: AppDeps): RouteHandler<typeof removeAttachmentRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, ownerId, attachmentId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.removeAttachment(ctx, ownerId, attachmentId, c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}
