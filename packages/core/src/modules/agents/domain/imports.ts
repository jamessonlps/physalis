import {
  BeginImportInput,
  DocRef,
  FinishImportInput,
  IdempotencyKey,
  IMPORT_LINK_TARGET_MAX,
  RecordImportNoteInput,
  RequestImportRetryInput,
  SOURCE_ACCOUNT_MAX,
  SOURCE_EXTERNAL_ID_MAX,
  TaskRef,
  TITLE_MAX_LENGTH,
  validation,
  type CreateDocInput,
  type CreateTaskInput,
  type DocLocation,
  type DomainError,
  type ImportErrorCode,
  type ImportNoteKind,
  type ValidationIssue,
} from '@physalis/contracts';
import { DomainFailure, parseOrFail } from '../../../shared/domain/index.ts';
import { wikilinkKey } from '../../brain/domain/link-extraction.ts';
import { normalizeText, hasNul } from '../../../shared/domain/index.ts';
import { normalizeItemTagNames } from '../../../shared/domain/index.ts';

export const BEGIN_IMPORT_OPERATION = 'begin_import';
export const RECORD_IMPORT_NOTE_OPERATION = 'record_import_note';
export const FINISH_IMPORT_OPERATION = 'finish_import';
export const REQUEST_IMPORT_RETRY_OPERATION = 'request_import_retry';

function parseKey(value: unknown): string {
  return parseOrFail(IdempotencyKey, value, ['idempotencyKey']);
}

export function parseImportKey(value: unknown): string {
  return parseKey(value);
}

export type NormalizedBeginImport = { readonly vault: string; readonly total: number };

export function normalizeBeginImportInput(value: unknown): NormalizedBeginImport {
  const parsed = parseOrFail(BeginImportInput, value);
  const issues: ValidationIssue[] = [];
  const vault = normalizeText(parsed.vault, ['vault'], SOURCE_ACCOUNT_MAX, issues);
  if (issues.length > 0) throw new DomainFailure(validation(issues));
  return { vault, total: parsed.total };
}

export function normalizeFinishImportInput(value: unknown): { readonly importId: string } {
  return { importId: parseOrFail(FinishImportInput, value).importId };
}

export type NotePlan =
  | {
      readonly status: 'imported';
      readonly importId: string;
      readonly path: string;
      readonly title: string;
      readonly kind: ImportNoteKind;
      readonly ref: string;
      readonly tags: readonly string[];
      readonly links: readonly string[];
    }
  | {
      readonly status: 'failed';
      readonly importId: string;
      readonly path: string;
      readonly title: string;
      readonly kind: ImportNoteKind;
      readonly errorCode: ImportErrorCode;
      readonly rawContent: string | null;
      readonly location: DocLocation | null;
      readonly tags: readonly string[];
      readonly links: readonly string[];
    };

export function planImportNote(value: unknown): NotePlan {
  const parsed = parseOrFail(RecordImportNoteInput, value);
  const issues: ValidationIssue[] = [];
  const path = normalizeText(parsed.path, ['path'], SOURCE_EXTERNAL_ID_MAX, issues);
  const title = normalizeText(parsed.title, ['title'], TITLE_MAX_LENGTH, issues);
  const seen = new Set<string>();
  const links: string[] = [];
  for (const [index, target] of parsed.unresolvedLinks.entries()) {
    const normalized = normalizeText(target, ['unresolvedLinks', String(index)], IMPORT_LINK_TARGET_MAX, issues).trim();
    const key = normalized.toLowerCase();
    if (normalized === '' || seen.has(key)) continue;
    seen.add(key);
    links.push(normalized);
  }
  const tags = normalizeItemTagNames(parsed.tags, issues);
  if (parsed.status === 'failed' && parsed.rawContent !== null && hasNul(parsed.rawContent)) {
    issues.push({ path: ['rawContent'], code: 'invalid_character' });
  }
  if (issues.length > 0) throw new DomainFailure(validation(issues));
  const common = { importId: parsed.importId, path, title, kind: parsed.kind, tags, links };
  if (parsed.status === 'imported') return { status: 'imported', ...common, ref: refKind(parsed.ref.toUpperCase()) === null ? parsed.ref.toLowerCase() : parsed.ref.toUpperCase() };
  return { status: 'failed', ...common, errorCode: parsed.errorCode, rawContent: parsed.rawContent, location: parsed.location };
}

export function refKind(ref: string): ImportNoteKind | null {
  if (DocRef.safeParse(ref).success) return 'doc';
  return TaskRef.safeParse(ref).success ? 'task' : null;
}

export function retryErrorCode(error: DomainError): ImportErrorCode {
  if (error.kind === 'validation') {
    const tooBig = (field: string) => error.issues.some((issue) => issue.code === 'too_big' && issue.path[0] === field);
    if (tooBig('contentMd')) return 'doc_too_large';
    if (tooBig('descriptionMd')) return 'description_too_large';
    return 'invalid_note';
  }
  if (error.kind === 'not_found' && (error.resource === 'space' || error.resource === 'folder' || error.resource === 'list')) {
    return 'location_not_found';
  }
  return 'retry_failed';
}

export interface RetryNote {
  readonly kind: ImportNoteKind;
  readonly title: string;
  readonly vaultPath: string;
  readonly rawContent: string | null;
  readonly tags: readonly string[];
  readonly spaceId: string | null;
  readonly folderId: string | null;
  readonly listId: string | null;
  readonly errorCode: ImportErrorCode;
}

export type RetryRequest =
  | { readonly kind: 'doc'; readonly input: CreateDocInput }
  | { readonly kind: 'task'; readonly input: CreateTaskInput }
  | { readonly kind: 'unrecoverable'; readonly errorCode: ImportErrorCode };

export function retryRequestFor(note: RetryNote, vault: string): RetryRequest {
  if (note.rawContent === null) return { kind: 'unrecoverable', errorCode: note.errorCode };
  const source = { system: 'obsidian', account: vault, externalId: note.vaultPath } as const;
  if (note.kind === 'task') {
    if (note.listId === null) return { kind: 'unrecoverable', errorCode: note.errorCode };
    return { kind: 'task', input: { listId: note.listId, title: note.title, descriptionMd: note.rawContent, source, tags: [...note.tags] } };
  }
  const location = noteLocation(note);
  if (location === null) return { kind: 'unrecoverable', errorCode: note.errorCode };
  return { kind: 'doc', input: { title: note.title, location, contentMd: note.rawContent, source, tags: [...note.tags] } };
}

function noteLocation(note: RetryNote): CreateDocInput['location'] | null {
  if (note.spaceId !== null) return { kind: 'space', id: note.spaceId };
  if (note.folderId !== null) return { kind: 'folder', id: note.folderId };
  if (note.listId !== null) return { kind: 'list', id: note.listId };
  return null;
}

export function retryIdempotencyKey(noteId: string, attempts: number): string {
  return `import-retry:${noteId}:${String(attempts + 1)}`;
}

export function linkTargetDoc(target: string, docs: readonly { readonly id: string; readonly title: string }[]): string | null {
  const key = wikilinkKey(target);
  if (key === '') return null;
  const matches = docs.filter((doc) => wikilinkKey(doc.title) === key);
  const [only] = matches;
  return matches.length === 1 && only !== undefined ? only.id : null;
}

export type NormalizedRetryRequest = { readonly importId: string | null; readonly noteId: string | null };

export function normalizeRequestImportRetryInput(value: unknown): NormalizedRetryRequest {
  const parsed = parseOrFail(RequestImportRetryInput, value);
  return { importId: parsed.importId ?? null, noteId: parsed.noteId ?? null };
}
