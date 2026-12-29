import './zod-runtime.ts';
import { z } from 'zod';
import { DocContentMd, DocLocation } from './docs.ts';
import { ActorId, AgentSessionId, DocRef, ItemIdOrRef, TaskRef } from './ids.ts';
import { IsoDateTime, TITLE_MAX_LENGTH } from './tasks.ts';
import { TAG_IDS_MAX, TagName } from './tags.ts';
import { SOURCE_ACCOUNT_MAX } from './item-source.ts';

export const ImportJobId = z.uuid().brand<'ImportJobId'>();
export type ImportJobId = z.infer<typeof ImportJobId>;
export const ImportNoteId = z.uuid().brand<'ImportNoteId'>();
export type ImportNoteId = z.infer<typeof ImportNoteId>;

export const IMPORT_TOTAL_MAX = 5000;
export const IMPORT_PATH_MAX = 1024;
export const IMPORT_NOTE_LINKS_MAX = 20;
export const IMPORT_LINK_TARGET_MAX = 500;
export const IMPORT_JOB_LINKS_MAX = 1000;
export const IMPORT_RETRY_BATCH_SIZE = 100;
export const IMPORT_NOTES_MAX = IMPORT_TOTAL_MAX;

export const IMPORT_NOTE_KINDS = ['doc', 'task'] as const;
export const ImportNoteKind = z.enum(IMPORT_NOTE_KINDS);
export type ImportNoteKind = z.infer<typeof ImportNoteKind>;

export const IMPORT_NOTE_STATUSES = ['imported', 'failed'] as const;
export const ImportNoteStatus = z.enum(IMPORT_NOTE_STATUSES);
export type ImportNoteStatus = z.infer<typeof ImportNoteStatus>;

export const IMPORT_ERROR_CODES = [
  'doc_too_large',
  'description_too_large',
  'invalid_frontmatter',
  'unreadable',
  'location_not_found',
  'invalid_note',
  'quota_exhausted',
  'retry_failed',
  'other',
] as const;
export const ImportErrorCode = z.enum(IMPORT_ERROR_CODES);
export type ImportErrorCode = z.infer<typeof ImportErrorCode>;

const VaultName = z.string().trim().min(1).max(SOURCE_ACCOUNT_MAX);

export const BeginImportInput = z.object({
  vault: VaultName.describe('The name of the Obsidian vault (the same one that goes in source.account of each note).'),
  total: z.int().min(0).max(IMPORT_TOTAL_MAX).describe('How many notes you found in the vault, from 0 to 5000.'),
});
export type BeginImportInput = z.input<typeof BeginImportInput>;
export type ParsedBeginImportInput = z.output<typeof BeginImportInput>;

export const BeginImportResponse = z.object({ importId: ImportJobId });
export type BeginImportResponse = z.infer<typeof BeginImportResponse>;

export const RecordImportNoteFields = z.object({
  importId: ImportJobId,
  path: z.string().min(1).max(IMPORT_PATH_MAX).describe('The path of the note in the vault (the same one that went in source.externalId).'),
  title: z.string().trim().min(1).max(TITLE_MAX_LENGTH),
  kind: ImportNoteKind,
  status: ImportNoteStatus,
  ref: ItemIdOrRef.nullish().describe('imported: the created item, by its ref (TASK-n or DOC-n) or its id (UUID). Not sent with failed.'),
  errorCode: ImportErrorCode.nullish().describe('failed: why the note failed. Not sent with imported.'),
  rawContent: DocContentMd.nullish().describe('failed: the raw content of the note (up to 1 MiB), so the server can try again. Not sent with imported.'),
  location: DocLocation.nullish().describe('failed: the intended place (space, folder or list; a task only in a list). Not sent with imported.'),
  tags: z.array(TagName).max(TAG_IDS_MAX).nullish().describe('The tags of the note, by name.'),
  unresolvedLinks: z
    .array(z.string().trim().min(1).max(IMPORT_LINK_TARGET_MAX))
    .max(IMPORT_NOTE_LINKS_MAX)
    .nullish()
    .describe('The targets of the note [[links]] that have no note in the vault (up to 20, 1 to 500 characters each).'),
});

function present(value: unknown): boolean {
  return value !== undefined && value !== null;
}

type RecordFields = z.output<typeof RecordImportNoteFields>;

export type ParsedRecordImportNoteInput =
  | (Pick<RecordFields, 'importId' | 'path' | 'title' | 'kind'> & {
      readonly status: 'imported';
      readonly ref: NonNullable<RecordFields['ref']>;
      readonly tags: string[];
      readonly unresolvedLinks: string[];
    })
  | (Pick<RecordFields, 'importId' | 'path' | 'title' | 'kind'> & {
      readonly status: 'failed';
      readonly errorCode: ImportErrorCode;
      readonly rawContent: string | null;
      readonly location: DocLocation | null;
      readonly tags: string[];
      readonly unresolvedLinks: string[];
    });

export function splitRecordImportNote(value: RecordFields, context: z.RefinementCtx): ParsedRecordImportNoteInput {
  const flag = (path: (string | number)[]) => {
    context.addIssue({ code: 'custom', path, input: value });
  };
  const common = { importId: value.importId, path: value.path, title: value.title, kind: value.kind };
  const tags = value.tags ?? [];
  const unresolvedLinks = value.unresolvedLinks ?? [];
  if (value.status === 'imported') {
    if (!present(value.ref)) flag(['ref']);
    if (present(value.errorCode)) flag(['errorCode']);
    if (present(value.rawContent)) flag(['rawContent']);
    if (present(value.location)) flag(['location']);
    return value.ref === undefined || value.ref === null ? z.NEVER : { ...common, status: 'imported', ref: value.ref, tags, unresolvedLinks };
  }
  if (!present(value.errorCode)) flag(['errorCode']);
  if (present(value.ref)) flag(['ref']);
  const location = value.location ?? null;
  if (value.kind === 'task' && location !== null && location.kind !== 'list') flag(['location', 'kind']);
  return value.errorCode === undefined || value.errorCode === null
    ? z.NEVER
    : { ...common, status: 'failed', errorCode: value.errorCode, rawContent: value.rawContent ?? null, location, tags, unresolvedLinks };
}

export const RecordImportNoteInput = RecordImportNoteFields.transform(splitRecordImportNote);
export type RecordImportNoteInput = z.input<typeof RecordImportNoteInput>;

export const RecordImportNoteResponse = z.object({
  noteId: ImportNoteId,
  status: ImportNoteStatus,
  unresolvedKept: z.int().min(0),
});
export type RecordImportNoteResponse = z.infer<typeof RecordImportNoteResponse>;

export const FinishImportInput = z.object({ importId: ImportJobId });
export type FinishImportInput = z.input<typeof FinishImportInput>;

export const FinishImportResponse = z.object({
  importId: ImportJobId,
  imported: z.int().min(0),
  failed: z.int().min(0),
  unresolvedLinks: z.int().min(0),
  finishedAt: IsoDateTime,
});
export type FinishImportResponse = z.infer<typeof FinishImportResponse>;

export const RequestImportRetryInput = z
  .object({ importId: ImportJobId.optional(), noteId: ImportNoteId.optional() })
  .refine((value) => (value.importId === undefined) !== (value.noteId === undefined), { error: 'Provide either importId or noteId, only one of the two.' });
export type RequestImportRetryInput = z.input<typeof RequestImportRetryInput>;
export type ParsedRequestImportRetryInput = z.output<typeof RequestImportRetryInput>;

export const RequestImportRetryResponse = z.object({ importId: ImportJobId, queued: z.int().min(0) });
export type RequestImportRetryResponse = z.infer<typeof RequestImportRetryResponse>;

export const ImportNoteOutput = z.object({
  id: ImportNoteId,
  title: z.string(),
  vaultPath: z.string(),
  kind: ImportNoteKind,
  status: ImportNoteStatus,
  targetRef: z.union([TaskRef, DocRef]).nullable(),
  location: DocLocation.nullable(),
  tags: z.array(z.string()),
  unresolvedLinkCount: z.int().min(0),
  errorCode: ImportErrorCode.nullable(),
  attempts: z.int().min(0),
});
export type ImportNoteOutput = z.infer<typeof ImportNoteOutput>;

export const ImportLinkOutput = z.object({ id: z.uuid(), target: z.string(), fromNoteId: ImportNoteId });
export type ImportLinkOutput = z.infer<typeof ImportLinkOutput>;

export const ImportJobOutput = z.object({
  id: ImportJobId,
  vault: z.string(),
  sessionId: AgentSessionId,
  sessionName: z.string(),
  agent: z.object({ id: ActorId, name: z.string() }),
  startedAt: IsoDateTime,
  finishedAt: IsoDateTime.nullable(),
  total: z.int().min(0),
  notes: z.array(ImportNoteOutput).max(IMPORT_NOTES_MAX),
  unresolvedLinks: z.array(ImportLinkOutput),
});
export type ImportJobOutput = z.infer<typeof ImportJobOutput>;

export const GetLatestImportOutput = z.object({ job: ImportJobOutput.nullable() });
export type GetLatestImportOutput = z.infer<typeof GetLatestImportOutput>;
