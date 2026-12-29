import './zod-runtime.ts';
import { z } from 'zod';
import { Cursor } from './cursor.ts';
import { DOC_MAX_BYTES, DocOperationError, type DocOperation } from './docs.ts';
import { ActorKind } from './enums.ts';
import { ActorId, AgentSessionId, DocOperationId } from './ids.ts';
import { IsoDateTime } from './tasks.ts';

export const DOC_VERSION_VIAS = ['baseline', 'editor', 'mcp', 'brain', 'restore', 'undo'] as const;
export const DocVersionVia = z.enum(DOC_VERSION_VIAS);
export type DocVersionVia = z.infer<typeof DocVersionVia>;

export const DOC_VERSION_EDITOR_WINDOW_MINUTES = 10;
export const DOC_VERSION_FULL_RETENTION_DAYS = 30;
export const DOC_VERSION_PAGE_SIZE = 50;
export const DOC_VERSION_PRUNE_BATCH_SIZE = 200;
export const DOC_VERSION_RESTORE_HUNKS_MAX = 1_000;

export const RESTORE_DOC_VERSION_OPERATION = 'restore_doc_version' satisfies DocOperation;
export const DOC_VERSION_BASE_MOVED = 'doc_changed';
export const DOC_VERSION_UNCHANGED = 'unchanged';

export const DocVersionId = z.uuid().brand<'DocVersionId'>();
export type DocVersionId = z.infer<typeof DocVersionId>;

export const DocBlockFingerprint = z.string().regex(/^[0-9a-f]{16}$/);
export const DocContentHash = z.string().regex(/^[0-9a-f]{64}$/);

export const DocBlockDigest = z.strictObject({ id: z.string().min(1).nullable(), fingerprint: DocBlockFingerprint, markdown: z.string() });
export type DocBlockDigest = z.infer<typeof DocBlockDigest>;

export const DocVersionSummary = z.object({
  added: z.int().min(0),
  removed: z.int().min(0),
  changed: z.int().min(0),
});
export type DocVersionSummary = z.infer<typeof DocVersionSummary>;

export const DocVersionAuthor = z.object({ id: ActorId, name: z.string(), kind: ActorKind });
export type DocVersionAuthor = z.infer<typeof DocVersionAuthor>;

export const DocVersionOrigin = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('session'), sessionId: AgentSessionId, sessionName: z.string() }),
  z.object({ kind: z.literal('brain'), conversationId: z.uuid().nullable(), messageId: z.uuid().nullable() }),
  z.object({ kind: z.literal('restore'), versionId: DocVersionId, seq: z.int().min(1), createdAt: IsoDateTime }),
  z.object({ kind: z.literal('none') }),
]);
export type DocVersionOrigin = z.infer<typeof DocVersionOrigin>;

export const DocVersionListItem = z.object({
  id: DocVersionId,
  seq: z.int().min(1),
  via: DocVersionVia,
  authors: z.array(DocVersionAuthor),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  summary: DocVersionSummary,
  origin: DocVersionOrigin,
  current: z.boolean(),
});
export type DocVersionListItem = z.infer<typeof DocVersionListItem>;

export const ListDocVersionsInput = z.object({
  cursor: Cursor.optional(),
  limit: z.int().min(1).max(DOC_VERSION_PAGE_SIZE).default(DOC_VERSION_PAGE_SIZE).describe('How many versions the page brings (1 to 50, default 50).'),
});
export type ListDocVersionsInput = z.input<typeof ListDocVersionsInput>;

export const ListDocVersionsOutput = z.object({
  items: z.array(DocVersionListItem),
  nextCursor: z.string().nullable(),
  current: DocVersionId.nullable(),
});
export type ListDocVersionsOutput = z.infer<typeof ListDocVersionsOutput>;

export const DOC_VERSION_COMPARES = ['previous', 'current'] as const;
export const DocVersionCompare = z.enum(DOC_VERSION_COMPARES);
export type DocVersionCompare = z.infer<typeof DocVersionCompare>;

export const ReadDocVersionInput = z.object({ compare: DocVersionCompare.default('previous') });
export type ReadDocVersionInput = z.input<typeof ReadDocVersionInput>;

export const DocVersionBlock = z.object({ id: z.string().nullable(), markdown: z.string() });
export type DocVersionBlock = z.infer<typeof DocVersionBlock>;

export const DocVersionHunkId = z.string().regex(/^[pc]:[0-9a-f]{16}$/);
export const RestoreHunkId = z.string().regex(/^c:[0-9a-f]{16}$/);

export const DOC_VERSION_HUNK_KINDS = ['added', 'removed', 'changed'] as const;
export const DocVersionHunkKind = z.enum(DOC_VERSION_HUNK_KINDS);
export type DocVersionHunkKind = z.infer<typeof DocVersionHunkKind>;

export const DocVersionHunk = z.object({
  id: DocVersionHunkId,
  kind: DocVersionHunkKind,
  before: z.array(DocVersionBlock),
  after: z.array(DocVersionBlock),
});
export type DocVersionHunk = z.infer<typeof DocVersionHunk>;

export const DocVersionOutput = z.object({
  version: DocVersionListItem,
  contentMd: z.string(),
  blocks: z.array(DocVersionBlock),
  compare: DocVersionCompare,
  comparedWith: DocVersionId.nullable(),
  hunks: z.array(DocVersionHunk),
});
export type DocVersionOutput = z.infer<typeof DocVersionOutput>;

export const RestoreDocVersionInput = z.strictObject({
  baseVersionId: DocVersionId,
  hunks: z
    .array(RestoreHunkId)
    .min(1)
    .max(DOC_VERSION_RESTORE_HUNKS_MAX)
    .refine((ids) => new Set(ids).size === ids.length, { error: 'Passages must not repeat.' })
    .optional()
    .describe('The passages of the comparison with the current version to restore; absent restores the whole version.'),
});
export type RestoreDocVersionInput = z.input<typeof RestoreDocVersionInput>;
export type ParsedRestoreDocVersionInput = z.output<typeof RestoreDocVersionInput>;

export const DocRestoreHunk = z
  .strictObject({
    id: RestoreHunkId,
    versionStart: z.int().min(0),
    versionCount: z.int().min(0),
    baseStart: z.int().min(0),
    baseCount: z.int().min(0),
    expected: z.array(DocBlockFingerprint),
    anchorBefore: DocBlockFingerprint.nullable(),
    anchorAfter: DocBlockFingerprint.nullable(),
  })
  .refine((hunk) => hunk.expected.length === hunk.baseCount && hunk.versionCount + hunk.baseCount > 0, { error: 'Invalid passage.' });
export type DocRestoreHunk = z.infer<typeof DocRestoreHunk>;

export const RestoreDocVersionPayload = z.strictObject({
  versionId: DocVersionId,
  baseVersionId: DocVersionId,
  baseContentHash: DocContentHash,
  hunks: z.array(DocRestoreHunk).min(1).nullable(),
});
export type RestoreDocVersionPayload = z.infer<typeof RestoreDocVersionPayload>;

export const DocSessionUndoPayload = z.strictObject({ sessionId: AgentSessionId });
export type DocSessionUndoPayload = z.infer<typeof DocSessionUndoPayload>;

export const DocOperationUndoPayload = z.strictObject({ operationId: DocOperationId });
export type DocOperationUndoPayload = z.infer<typeof DocOperationUndoPayload>;

export const DocUndoPayload = z.union([DocSessionUndoPayload, DocOperationUndoPayload]);
export type DocUndoPayload = z.infer<typeof DocUndoPayload>;

export const RestoreDocVersionResponse = z.object({ kind: z.literal('queued'), operationId: DocOperationId });
export type RestoreDocVersionResponse = z.infer<typeof RestoreDocVersionResponse>;

export const DOC_RESTORE_STATES = ['pending', 'applied', 'failed'] as const;
export const DocRestoreState = z.enum(DOC_RESTORE_STATES);
export type DocRestoreState = z.infer<typeof DocRestoreState>;

export const DocRestoreOutcome = z.object({
  state: DocRestoreState,
  errorCode: DocOperationError.nullable(),
  versionId: DocVersionId.nullable(),
  previousVersionId: DocVersionId.nullable(),
});
export type DocRestoreOutcome = z.infer<typeof DocRestoreOutcome>;

export const DOC_VERSION_MAX_BYTES = DOC_MAX_BYTES;
