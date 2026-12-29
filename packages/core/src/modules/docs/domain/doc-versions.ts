import {
  DOC_VERSION_EDITOR_WINDOW_MINUTES,
  DOC_VERSION_FULL_RETENTION_DAYS,
  ListDocVersionsInput,
  ReadDocVersionInput,
  RESTORE_DOC_VERSION_OPERATION,
  RestoreDocVersionInput,
  type DocOperationKind,
  type DocVersionCompare,
  type DocVersionVia,
  type ParsedRestoreDocVersionInput,
} from '@physalis/contracts';
import { z } from 'zod';
import { decodeCursor, encodeCursor, parseOrFail, requestHash } from '../../../shared/domain/index.ts';
import { parseDocLocator, type DocLocator } from './docs.ts';

export { RESTORE_DOC_VERSION_OPERATION };
export const LIST_DOC_VERSIONS_OPERATION = 'list_doc_versions';

export type OperationVia = Extract<DocVersionVia, 'mcp' | 'brain' | 'restore' | 'undo'>;
const OPERATION_VIAS: ReadonlySet<DocVersionVia> = new Set<DocVersionVia>(['mcp', 'brain', 'restore', 'undo']);

export function hasOperation(via: DocVersionVia): boolean {
  return OPERATION_VIAS.has(via);
}

export function operationVia(operation: { readonly kind: DocOperationKind; readonly sessionId: string | null; readonly actorSystemKey: string | null }): OperationVia {
  if (operation.kind === 'restore') return 'restore';
  if (operation.kind === 'undo') return 'undo';
  if (operation.sessionId !== null) return 'mcp';
  return operation.actorSystemKey === 'brain' ? 'brain' : 'mcp';
}

export interface LastVersion {
  readonly id: string;
  readonly seq: number;
  readonly via: DocVersionVia;
  readonly createdAt: Date;
  readonly contentHash: string;
}

export interface VersionOperation {
  readonly via: OperationVia;
  readonly operationId: string;
  readonly actorId: string;
}

export type VersionWriteDecision =
  | { readonly kind: 'none' }
  | { readonly kind: 'absorb'; readonly version: LastVersion }
  | { readonly kind: 'insert'; readonly via: Exclude<DocVersionVia, 'baseline'>; readonly operation: VersionOperation | null };

export function editorWindowOpen(createdAt: Date, now: Date): boolean {
  return now.getTime() - createdAt.getTime() < DOC_VERSION_EDITOR_WINDOW_MINUTES * 60_000;
}

export function decideVersionWrite(input: {
  readonly last: LastVersion | null;
  readonly operation: VersionOperation | null;
  readonly authors: readonly string[];
  readonly contentHash: string;
  readonly now: Date;
}): VersionWriteDecision {
  const { last, operation } = input;
  if (last !== null && last.contentHash === input.contentHash) return { kind: 'none' };
  if (operation !== null) return { kind: 'insert', via: operation.via, operation };
  if (last === null) return input.authors.length === 0 ? { kind: 'none' } : { kind: 'insert', via: 'editor', operation: null };
  if (last.via === 'editor' && editorWindowOpen(last.createdAt, input.now)) return { kind: 'absorb', version: last };
  return { kind: 'insert', via: 'editor', operation: null };
}

export function headerAuthor(version: { readonly operationActorId: string | null; readonly authors: readonly string[] }): string | null {
  if (version.operationActorId !== null) return version.operationActorId;
  return [...version.authors].sort()[0] ?? null;
}

export interface PruneCandidate {
  readonly id: string;
  readonly seq: number;
  readonly via: DocVersionVia;
  readonly createdAt: Date;
  readonly protected: boolean;
}

function utcDay(at: Date): string {
  return at.toISOString().slice(0, 10);
}

export function selectPrunableVersions(versions: readonly PruneCandidate[], now: Date): string[] {
  const cutoff = now.getTime() - DOC_VERSION_FULL_RETENTION_DAYS * 86_400_000;
  const ordered = [...versions].sort((left, right) => left.seq - right.seq);
  const lastOfDay = new Map<string, number>();
  for (const version of ordered) if (version.via === 'editor') lastOfDay.set(utcDay(version.createdAt), version.seq);
  return ordered
    .filter((version, index) => {
      const next = ordered[index + 1];
      if (next === undefined) return false;
      if (version.via !== 'editor' || version.protected || version.createdAt.getTime() >= cutoff) return false;
      if (hasOperation(next.via)) return false;
      return lastOfDay.get(utcDay(version.createdAt)) !== version.seq;
    })
    .map((version) => version.id);
}

export const DocVersionCursorKey = z.strictObject({ s: z.int().min(1) });

export interface NormalizedListDocVersions {
  readonly locator: DocLocator;
  readonly afterSeq: number | null;
  readonly queryHash: string;
  readonly limit: number;
}

export function normalizeListDocVersionsInput(doc: string, input: ListDocVersionsInput): NormalizedListDocVersions {
  const locator = parseDocLocator(doc);
  const parsed = parseOrFail(ListDocVersionsInput, input);
  const queryHash = requestHash(LIST_DOC_VERSIONS_OPERATION, { doc: locator.by === 'id' ? locator.id : locator.ref });
  const afterSeq = parsed.cursor === undefined ? null : decodeCursor(parsed.cursor, queryHash, DocVersionCursorKey).s;
  return { locator, afterSeq, queryHash, limit: parsed.limit };
}

export function docVersionCursor(queryHash: string, seq: number): string {
  return encodeCursor(queryHash, { s: seq });
}

export function normalizeReadDocVersionInput(doc: string, versionId: string, input: ReadDocVersionInput): { readonly locator: DocLocator; readonly versionId: string; readonly compare: DocVersionCompare } {
  const locator = parseDocLocator(doc);
  const parsedId = parseOrFail(z.object({ versionId: z.uuid() }), { versionId });
  return { locator, versionId: parsedId.versionId, compare: parseOrFail(ReadDocVersionInput, input).compare };
}

export type NormalizedRestoreDocVersion = {
  readonly doc: string;
  readonly versionId: string;
  readonly baseVersionId: string;
  readonly hunks: readonly string[] | null;
};

export function normalizeRestoreDocVersionInput(doc: string, versionId: string, input: RestoreDocVersionInput): { readonly locator: DocLocator; readonly request: NormalizedRestoreDocVersion } {
  const locator = parseDocLocator(doc);
  const parsedId = parseOrFail(z.object({ versionId: z.uuid() }), { versionId });
  const parsed: ParsedRestoreDocVersionInput = parseOrFail(RestoreDocVersionInput, input);
  return {
    locator,
    request: {
      doc: locator.by === 'id' ? locator.id : locator.ref,
      versionId: parsedId.versionId,
      baseVersionId: parsed.baseVersionId,
      hunks: parsed.hunks ?? null,
    },
  };
}

export function brainMessageIdOf(key: string): string | null {
  const [messageId, seq, ...rest] = key.split(':');
  if (rest.length > 0 || seq === undefined || !/^[1-9][0-9]*$/.test(seq)) return null;
  const parsed = z.uuid().safeParse(messageId);
  return parsed.success ? parsed.data : null;
}
