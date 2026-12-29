import {
  AppendToDocInput,
  CreateDocInput,
  DOC_MAX_BYTES,
  DOC_REF_PATTERN,
  DOC_REF_PREFIX,
  DocId,
  DocRef,
  EditDocInput,
  ListDocsInput,
  RenameDocInput,
  TITLE_MAX_LENGTH,
  applyDocMarkdownEdit,
  docEditPayloadFits,
  normalizeDocText,
  toDocEditPayload,
  utf8Bytes,
  validation,
  type DocEditPayload,
  type DocListOrder,
  type DocLocation,
  type DocMarkdownEditOutcome,
  type DocListState,
  type ParsedListDocsInput,
  type ValidationIssue,
} from '@physalis/contracts';
import { z } from 'zod';
import { decodeCursor } from '../../../shared/domain/index.ts';
import { DocCursorKey, DocManualCursorKey } from './cursor.ts';
import { DomainFailure, parseOrFail } from '../../../shared/domain/index.ts';
import { normalizeItemSource, normalizeItemTagNames, type NormalizedItemSource } from '../../../shared/domain/index.ts';
import { requestHash } from '../../../shared/domain/index.ts';
import { normalizeText } from '../../../shared/domain/index.ts';

export const CREATE_DOC_OPERATION = 'create_doc';
export const RENAME_DOC_OPERATION = 'rename_doc';
export const APPEND_TO_DOC_OPERATION = 'append_to_doc';
export const EDIT_DOC_OPERATION = 'edit_doc';
export const LIST_DOCS_OPERATION = 'list_docs';

export const DOC_EXCERPT_LENGTH = 180;

export function formatDocRef(number: number): DocRef {
  return DocRef.parse(`${DOC_REF_PREFIX}-${String(number)}`);
}

export function docRefFrom(text: string): DocRef | null {
  const candidate = text.trim().toUpperCase();
  return DOC_REF_PATTERN.test(candidate) ? DocRef.parse(candidate) : null;
}

export type DocLocator = { readonly by: 'id'; readonly id: DocId } | { readonly by: 'ref'; readonly ref: DocRef };

export function parseDocLocator(value: string): DocLocator {
  const id = DocId.safeParse(value);
  if (id.success) return { by: 'id', id: id.data };
  const ref = docRefFrom(value);
  if (ref !== null) return { by: 'ref', ref };
  throw new DomainFailure(validation([{ path: ['doc'], code: 'invalid_locator' }]));
}

export type NormalizedCreateDoc = {
  readonly title: string;
  readonly location: DocLocation;
  readonly contentMd: string;
  readonly source: NormalizedItemSource | null;
  readonly tags: readonly string[];
};

export function normalizeCreateDocInput(value: unknown): NormalizedCreateDoc {
  const parsed = parseOrFail(CreateDocInput, value);
  const issues: ValidationIssue[] = [];
  const title = normalizeText(parsed.title, ['title'], TITLE_MAX_LENGTH, issues);
  const contentMd = parsed.contentMd.normalize('NFC');
  if (contentMd.includes('\u0000')) issues.push({ path: ['contentMd'], code: 'invalid_character' });
  if (utf8Bytes(contentMd) > DOC_MAX_BYTES) issues.push({ path: ['contentMd'], code: 'too_big' });
  const source = normalizeItemSource(parsed.source, issues);
  const tags = normalizeItemTagNames(parsed.tags, issues);
  if (issues.length > 0) throw new DomainFailure(validation(issues));
  return { title, location: parsed.location, contentMd, source, tags };
}

export type NormalizedRenameDoc = { readonly locator: DocLocator; readonly title: string };

export function normalizeRenameDocInput(doc: unknown, value: unknown): NormalizedRenameDoc {
  const locator = parseDocLocator(parseOrFail(z.string(), doc, ['doc']));
  const parsed = parseOrFail(RenameDocInput, value);
  const issues: ValidationIssue[] = [];
  const title = normalizeText(parsed.title, ['title'], TITLE_MAX_LENGTH, issues);
  if (issues.length > 0) throw new DomainFailure(validation(issues));
  return { locator, title };
}

export type NormalizedListDocs = {
  readonly limit: number;
  readonly queryHash: string;
} & (
  | {
      readonly order: 'recent';
      readonly location: DocLocation | null;
      readonly after: DocCursorKey | null;
    }
  | { readonly order: 'manual'; readonly location: DocLocation; readonly after: DocManualCursorKey | null }
);

function filterLocation(parsed: ParsedListDocsInput): DocLocation | null {
  if (parsed.spaceId !== undefined) return { kind: 'space', id: parsed.spaceId };
  if (parsed.folderId !== undefined) return { kind: 'folder', id: parsed.folderId };
  if (parsed.listId !== undefined) return { kind: 'list', id: parsed.listId };
  return null;
}

export const DOC_ORDER_REQUIRES_LOCATION = 'order_requires_location';
export const DOC_ORDER_REQUIRES_ACTIVE = 'order_requires_active';

export function normalizeListDocsInput(value: unknown, state: DocListState = 'active', order: DocListOrder = 'recent'): NormalizedListDocs {
  const parsed = parseOrFail(ListDocsInput, value);
  const location = filterLocation(parsed);
  const cursor = parsed.cursor ?? null;
  if (order === 'recent') {
    const queryHash = requestHash(LIST_DOCS_OPERATION, state === 'active' ? { location } : { location, state });
    return { order, location, limit: parsed.limit, after: cursor === null ? null : decodeCursor(cursor, queryHash, DocCursorKey), queryHash };
  }
  if (location === null) throw new DomainFailure(validation([{ path: ['order'], code: DOC_ORDER_REQUIRES_LOCATION }]));
  if (state !== 'active') throw new DomainFailure(validation([{ path: ['order'], code: DOC_ORDER_REQUIRES_ACTIVE }]));
  const queryHash = requestHash(LIST_DOCS_OPERATION, { location, order });
  return { order, location, limit: parsed.limit, after: cursor === null ? null : decodeCursor(cursor, queryHash, DocManualCursorKey), queryHash };
}

export function docExcerpt(markdown: string, limit: number = DOC_EXCERPT_LENGTH): string {
  const plain = markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[\[([^\]|]*)\|?([^\]]*)\]\]/g, (_match, target: string, label: string) => (label === '' ? target : label))
    .replace(/^\s*(?:#{1,6}|[-*+]|>|\d+\.)\s+/gm, '')
    .replace(/[*_`|]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return plain.length <= limit ? plain : `${plain.slice(0, limit).trimEnd()}…`;
}

export function docWordCount(markdown: string): number {
  const plain = docExcerpt(markdown, Number.MAX_SAFE_INTEGER);
  return plain === '' ? 0 : plain.split(/\s+/).length;
}

export function docLocatorText(locator: DocLocator): DocId | DocRef {
  return locator.by === 'id' ? locator.id : locator.ref;
}

export type NormalizedAppendToDoc = { readonly locator: DocLocator; readonly contentMd: string };

export function normalizeAppendToDocInput(doc: unknown, value: unknown): NormalizedAppendToDoc {
  const locator = parseDocLocator(parseOrFail(z.string(), doc, ['doc']));
  const parsed = parseOrFail(AppendToDocInput, value);
  const contentMd = parsed.contentMd.normalize('NFC');
  const issues: ValidationIssue[] = [];
  if (contentMd.includes('\u0000')) issues.push({ path: ['contentMd'], code: 'invalid_character' });
  if (utf8Bytes(contentMd) > DOC_MAX_BYTES) issues.push({ path: ['contentMd'], code: 'too_big' });
  if (issues.length > 0) throw new DomainFailure(validation(issues));
  return { locator, contentMd };
}

export interface DocGrowth {
  readonly projectionBytes: number;
  readonly pendingBytes: number;
  readonly addedBytes: number;
}

export function docGrowthExceedsLimit(growth: DocGrowth): boolean {
  return growth.projectionBytes + growth.pendingBytes + growth.addedBytes > DOC_MAX_BYTES;
}

export type NormalizedEditDoc = { readonly locator: DocLocator; readonly payload: DocEditPayload };

export function docEditField(mode: DocEditPayload['mode']): 'contentMd' | 'edits' {
  return mode === 'replace_doc' ? 'contentMd' : 'edits';
}

export function normalizeEditDocInput(doc: unknown, value: unknown): NormalizedEditDoc {
  const locator = parseDocLocator(parseOrFail(z.string(), doc, ['doc']));
  const payload = toDocEditPayload(parseOrFail(EditDocInput, value));
  if (!docEditPayloadFits(payload)) throw new DomainFailure(validation([{ path: [docEditField(payload.mode)], code: 'too_big' }]));
  return { locator, payload };
}

export function docEditChangesNothing(beforeMd: string, afterMd: string): boolean {
  return beforeMd.trimEnd() === afterMd.trimEnd();
}

export type PendingDocMarkdownOp =
  | { readonly kind: 'append'; readonly contentMd: string }
  | { readonly kind: 'edit'; readonly payload: DocEditPayload };

export function projectPendingDocMarkdown(baseMd: string, pending: readonly PendingDocMarkdownOp[]): string {
  let current = normalizeDocText(baseMd);
  for (const op of pending) {
    if (op.kind === 'append') {
      const piece = normalizeDocText(op.contentMd);
      current = current === '' ? piece : `${current}\n\n${piece}`;
    } else {
      const outcome = applyDocMarkdownEdit(current, op.payload);
      if (outcome.ok) current = outcome.markdown;
    }
  }
  return current;
}

export function docEditFailureIssues(
  failure: Extract<DocMarkdownEditOutcome, { readonly ok: false }>,
  mode: DocEditPayload['mode'],
): ValidationIssue[] {
  if (failure.code === 'too_big') {
    return [{ path: [docEditField(mode)], code: 'too_big' }];
  }
  return [{ path: ['edits', failure.editIndex, 'oldText'], code: failure.code }];
}
