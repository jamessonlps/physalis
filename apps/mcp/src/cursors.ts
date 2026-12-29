import { validation } from '@physalis/contracts';
import { DomainFailure, requestHash } from '@physalis/core';
import { z } from 'zod';

const CURSOR_VERSION = 1;

const COLLECTION_TOOLS = ['list_hierarchy', 'list_actors', 'list_tags', 'get_doc_version'] as const;

const Envelope = z.strictObject({
  v: z.literal(CURSOR_VERSION),
  t: z.enum(['item', 'attachment', ...COLLECTION_TOOLS]),
  h: z.string().min(1),
  o: z.int().min(0),
  r: z.int().min(1).optional(),
  g: z.int().min(0).optional(),
  f: z.string().min(1).optional(),
});

export type CollectionTool = (typeof COLLECTION_TOOLS)[number];

export type CursorScope =
  | { readonly kind: 'item'; readonly taskId: string; readonly revision: number }
  | { readonly kind: 'attachment'; readonly fileId: string; readonly generation: number }
  | { readonly kind: CollectionTool; readonly fingerprint: string };

function hashOf(scope: CursorScope): string {
  if (scope.kind === 'item') return requestHash('mcp_get_item', { taskId: scope.taskId });
  if (scope.kind === 'attachment') return requestHash('mcp_read_attachment', { fileId: scope.fileId });
  return requestHash(`mcp_${scope.kind}`, {});
}

function failure(code: 'invalid_cursor' | 'cursor_query_mismatch' | 'cursor_stale'): DomainFailure {
  return new DomainFailure(validation([{ path: ['cursor'], code }]));
}

function stateOf(scope: CursorScope): { r: number } | { g: number } | { f: string } {
  if (scope.kind === 'item') return { r: scope.revision };
  return scope.kind === 'attachment' ? { g: scope.generation } : { f: scope.fingerprint };
}

function isStale(envelope: z.infer<typeof Envelope>, scope: CursorScope): boolean {
  if (scope.kind === 'item') return envelope.r !== scope.revision;
  return scope.kind === 'attachment' ? envelope.g !== scope.generation : envelope.f !== scope.fingerprint;
}

export function encodeMcpCursor(scope: CursorScope, offset: number): string {
  return Buffer.from(JSON.stringify({ v: CURSOR_VERSION, t: scope.kind, h: hashOf(scope), o: offset, ...stateOf(scope) }), 'utf8').toString('base64url');
}

export function decodeMcpCursor(cursor: string, scope: CursorScope): number {
  const bytes = Buffer.from(cursor, 'base64url');
  if (bytes.toString('base64url') !== cursor) throw failure('invalid_cursor');
  let json: unknown;
  try {
    json = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw failure('invalid_cursor');
  }
  const envelope = Envelope.safeParse(json);
  if (!envelope.success) throw failure('invalid_cursor');
  if (envelope.data.h !== hashOf(scope)) throw failure('cursor_query_mismatch');
  if (isStale(envelope.data, scope)) throw failure('cursor_stale');
  return envelope.data.o;
}
