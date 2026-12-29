import type { ConflictReason, DomainError, ErrorBody, ErrorDetails, ErrorResponse } from '@physalis/contracts';
import { DomainFailure, PersistenceError, StorageFailure, type StorageFailureKind } from '@physalis/core';
import type { ContentfulStatusCode } from 'hono/utils/http-status';

const CONFLICT_MESSAGES: Record<ConflictReason, string> = {
  idempotency: 'The idempotency key was already used with another request.',
  revision: 'The expected revision is not the current one. Read the task again and repeat with the current revision.',
  order: 'The requested neighbors are no longer in that order in the column. Read the list again and repeat with the current neighbors.',
  backup_service_unavailable: 'The backup service has not published the key to store the destination secret yet.',
  ai_daily_limit: "Today's spending cap for this AI provider has been reached.",
  ai_too_many_calls: 'There are too many AI calls in progress for this provider.',
  ai_policy_local_only: 'A space in the context is local-only and cannot go to a cloud provider.',
  ai_reservation_released: 'The reservation for this AI call has already been released.',
};

const VALIDATION_HINTS: Readonly<Record<string, string>> = {
  parent_outside_list: 'The parent task must be in the same list: to move between lists, use propose_plan.',
  self_link: 'A task cannot be linked to itself.',
  links_limit:
    'One of the two items already has the maximum of links: 200 manual links between tasks (or the chain of blocks is too long to check), or, between a task and a doc, 100 docs on a task and 1000 tasks on a doc: remove a link before adding another.',
  already_linked: 'The two items already have this link: two tasks, or the task and the doc.',
  opposite_link: 'The pair already blocks in the opposite direction: remove that link first if the dependency changed.',
  would_cycle: 'This link would close a cycle of blocks: a task would end up waiting for itself.',
  due_date_required: 'A before_due reminder needs a due date: set the due date first or use an at trigger.',
  in_the_past: 'The reminder time has already passed: choose a time in the future.',
  cursor_query_mismatch: 'The cursor belongs to another query (other filters, sort or tool). Start again without a cursor.',
  owner_archived: 'This task or doc is archived and cannot be changed.',
  file_already_attached: 'This file is already attached to that item.',
  upload_tickets_limit: 'This connection already has 20 unused upload URLs; use them or wait 5 minutes for them to expire.',
  download_tickets_limit: 'This connection already has 20 unused download URLs; use them or wait 5 minutes for them to expire.',
  file_too_large: 'The file is larger than the 512 KiB inline limit; call begin_upload to get a single-use local upload URL for curl or HTTP POST.',
  empty_file: 'The file content cannot be empty.',
  invalid_base64: 'contentBase64 must be valid Base64.',
  file_not_available: 'The file is not available.',
  text_not_found: 'Read the doc with app://doc/DOC-n and pass the exact text currently in the doc in oldText.',
  ambiguous_match: 'Include more surrounding context in oldText to make the match unique, or set replaceAll: true.',
  no_change: 'The edit would leave the doc as it is: it already has that text. Nothing was written.',
  folder_cycle: 'A folder cannot go inside itself or inside one of its subfolders: choose a parent outside the moved folder.',
  folder_too_deep: 'The folder and its subfolders would pass the limit of 4 folder levels there: choose a parent closer to the space.',
};

type ErrorContent = Pick<ErrorBody, 'code' | 'message'> & { readonly details?: ErrorDetails };

export function describeToolError(error: DomainError): ErrorContent {
  switch (error.kind) {
    case 'not_found':
      return { code: 'not_found', message: 'Not found, or outside your reach: the places of your connection.', details: { resource: error.resource } };
    case 'forbidden':
      return error.scope === undefined
        ? { code: 'forbidden', message: 'Not allowed to perform this operation.' }
        : {
            code: 'forbidden',
            message: `Your connection does not have the permission this write needs: ${error.scope}. The person can add it to the connection in "Tokens do MCP".`,
            details: { scope: error.scope },
          };
    case 'conflict':
      return {
        code: 'conflict',
        message: CONFLICT_MESSAGES[error.reason],
        details: { reason: error.reason },
      };
    case 'validation':
      return {
        code: 'validation',
        message: error.issues.map((issue) => VALIDATION_HINTS[issue.code]).find((hint) => hint !== undefined) ?? 'The request has invalid fields.',
        details: { issues: error.issues },
      };
  }
}

const STORAGE_ERRORS: Record<StorageFailureKind, { readonly status: ContentfulStatusCode; readonly body: Omit<ErrorBody, 'traceId'> }> = {
  too_large: { status: 413, body: { code: 'payload_too_large', message: 'The file is over 25 MB.' } },
  length_mismatch: { status: 400, body: { code: 'validation', message: 'The request body size does not match Content-Length.' } },
  unavailable: { status: 503, body: { code: 'storage_unavailable', message: 'File storage is unavailable.' } },
};

const DOMAIN_HTTP_STATUS: Record<DomainError['kind'], ContentfulStatusCode> = {
  not_found: 404,
  forbidden: 403,
  conflict: 409,
  validation: 422,
};

export function toolErrorOf(error: unknown, traceId: string): { readonly body: ErrorBody; readonly unexpected: boolean } {
  if (error instanceof DomainFailure) return { body: { ...describeToolError(error.error), traceId }, unexpected: false };
  if (error instanceof StorageFailure) return { body: { ...STORAGE_ERRORS[error.kind].body, traceId }, unexpected: false };
  return { body: { code: 'internal', message: 'Unexpected error. Try again.', traceId }, unexpected: true };
}

export function httpFilesErrorOf(error: unknown, traceId: string): { readonly status: ContentfulStatusCode; readonly body: ErrorResponse; readonly unexpected: boolean } {
  if (error instanceof DomainFailure) {
    return { status: DOMAIN_HTTP_STATUS[error.error.kind], body: { error: { ...describeToolError(error.error), traceId } }, unexpected: false };
  }
  if (error instanceof StorageFailure) {
    const mapped = STORAGE_ERRORS[error.kind];
    return { status: mapped.status, body: { error: { ...mapped.body, traceId } }, unexpected: false };
  }
  return { status: 500, body: { error: { code: 'internal', message: 'Unexpected error. Try again.', traceId } }, unexpected: true };
}

export function errorLogFields(error: unknown): { error_type: string; sqlstate?: string } {
  const type = error instanceof Error ? error.name : typeof error;
  if (error instanceof PersistenceError && error.code !== undefined) return { error_type: type, sqlstate: error.code };
  return { error_type: type };
}
