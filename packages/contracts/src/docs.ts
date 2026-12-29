import './zod-runtime.ts';
import { z } from 'zod';
import { Cursor } from './cursor.ts';
import { AiPolicyChange } from './structure.ts';
import { DocLocation } from './doc-location.ts';
import { ActorId, DocId, DocIdOrRef, DocOperationId, DocRef, FolderId, ListId, SpaceId, WorkspaceId } from './ids.ts';
import { PAGE_LIMIT_DEFAULT, PAGE_LIMIT_MAX } from './reads.ts';
import { ItemSourceInput, ItemTagNames } from './item-source.ts';
import { IsoDateTime, TITLE_MAX_LENGTH } from './tasks.ts';

export const DOC_MAX_BYTES = 1_048_576;

export const DOC_STATE_MAX_BYTES = 4 * 1_048_576;

export const DOC_EDITOR_SCHEMA_VERSION = 2;

export const AGENT_EDITING_WINDOW_SECONDS = 120;

export const DOC_EDIT_ITEMS_MAX = 20;

export const DOC_OPERATIONS = [
  'create_doc',
  'rename_doc',
  'append_to_doc',
  'edit_doc',
  'restore_doc',
  'archive_doc',
  'delete_doc',
  'restore_doc_from_trash',
  'purge_doc',
  'move_doc',
  'restore_doc_version',
] as const;
export type DocOperation = (typeof DOC_OPERATIONS)[number];

export function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

export const COLLAB_REJECTIONS = ['forbidden', 'schema_outdated', 'schema_unsupported', 'too_big'] as const;
export const CollabRejection = z.enum(COLLAB_REJECTIONS);
export type CollabRejection = z.infer<typeof CollabRejection>;

export const COLLAB_UNAVAILABLE_REASON = 'unavailable';

export const COLLAB_STORED_TYPE = 'stored';

export const CollabStoredMessage = z.object({
  type: z.literal(COLLAB_STORED_TYPE),
  snapshot: z.base64(),
  storedAt: IsoDateTime.nullable(),
});
export type CollabStoredMessage = z.infer<typeof CollabStoredMessage>;

export function parseCollabStoredMessage(payload: string): CollabStoredMessage | null {
  let value: unknown;
  try {
    value = JSON.parse(payload);
  } catch {
    return null;
  }
  const parsed = CollabStoredMessage.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export const DOC_OPERATION_KINDS = ['append', 'edit', 'restore', 'undo'] as const;
export const DocOperationKind = z.enum(DOC_OPERATION_KINDS);
export type DocOperationKind = z.infer<typeof DocOperationKind>;

export const DOC_OPERATION_ERRORS = ['too_big', 'doc_not_found', 'invalid_content', 'text_not_found', 'ambiguous_match', 'apply_failed', 'changed_after'] as const;
export const DocOperationError = z.enum(DOC_OPERATION_ERRORS);
export type DocOperationError = z.infer<typeof DocOperationError>;

export interface CollabDocument {
  readonly workspaceId: WorkspaceId;
  readonly docId: DocId;
}

export function collabDocumentName(workspaceId: WorkspaceId, docId: DocId): string {
  return `${workspaceId}:${docId}`;
}

export function parseCollabDocumentName(name: string): CollabDocument | null {
  const parts = name.split(':');
  if (parts.length !== 2) return null;
  const workspaceId = WorkspaceId.safeParse(parts[0]);
  const docId = DocId.safeParse(parts[1]);
  return workspaceId.success && docId.success ? { workspaceId: workspaceId.data, docId: docId.data } : null;
}

export const DocContentMd = z
  .string()
  .superRefine((value, ctx) => {
    if (utf8Bytes(value) > DOC_MAX_BYTES) {
      ctx.addIssue({ code: 'too_big', origin: 'string', maximum: DOC_MAX_BYTES, inclusive: true, input: value });
    }
  });

export { DocLocation } from './doc-location.ts';

export const DocAgentEditor = z.object({ actorId: ActorId, since: IsoDateTime });
export type DocAgentEditor = z.infer<typeof DocAgentEditor>;

export const DocSummary = z.object({
  id: DocId,
  ref: DocRef,
  title: z.string(),
  location: DocLocation,
  excerpt: z.string(),
  wordCount: z.int().min(0),
  revision: z.int().min(1),
  updatedAt: IsoDateTime,
  updatedByActorId: ActorId.nullable(),
  agentEditors: z.array(DocAgentEditor),
});
export type DocSummary = z.infer<typeof DocSummary>;

export const DocOutput = DocSummary.extend({
  contentMd: z.string(),
  createdAt: IsoDateTime,
  createdByActorId: ActorId,
});
export type DocOutput = z.infer<typeof DocOutput>;

export const CreateDocInput = z.object({
  title: z.string().trim().min(1).max(TITLE_MAX_LENGTH),
  location: DocLocation,
  contentMd: DocContentMd.default(''),
  source: ItemSourceInput.nullish(),
  tags: ItemTagNames.nullish(),
});
export type CreateDocInput = z.input<typeof CreateDocInput>;
export type ParsedCreateDocInput = z.output<typeof CreateDocInput>;

export const CreateDocResponse = z.object({ id: DocId, ref: DocRef, revision: z.int().min(1) });
export type CreateDocResponse = z.infer<typeof CreateDocResponse>;

export const RenameDocInput = z.object({ title: z.string().trim().min(1).max(TITLE_MAX_LENGTH) });
export type RenameDocInput = z.input<typeof RenameDocInput>;
export type ParsedRenameDocInput = z.output<typeof RenameDocInput>;

export const RenameDocResponse = z.object({ id: DocId, ref: DocRef, title: z.string(), revision: z.int().min(1) });
export type RenameDocResponse = z.infer<typeof RenameDocResponse>;

export const MoveDocInput = z.object({
  location: DocLocation.describe('Destination of the doc: a space, a folder or a list.'),
  beforeDocId: DocId.nullable().describe('The sibling doc that sits right before the moved one; null at the start.'),
  afterDocId: DocId.nullable().describe('The sibling doc that sits right after the moved one; null at the end.'),
  aiPolicyChange: AiPolicyChange.nullish(),
});
export type MoveDocInput = z.input<typeof MoveDocInput>;
export type ParsedMoveDocInput = z.output<typeof MoveDocInput>;

export const MoveDocResponse = z.object({ id: DocId, ref: DocRef, location: DocLocation });
export type MoveDocResponse = z.infer<typeof MoveDocResponse>;

export const AgentMoveDocInput = z.object({
  location: MoveDocInput.shape.location,
  beforeDocId: DocIdOrRef.nullable().default(null).describe('The sibling doc that sits right before the moved one: its id (UUID) or its ref (DOC-7); null at the start.'),
  afterDocId: DocIdOrRef.nullable().default(null).describe('The sibling doc that sits right after the moved one: its id (UUID) or its ref (DOC-7); null at the end.'),
});
export type AgentMoveDocInput = z.input<typeof AgentMoveDocInput>;
export type ParsedAgentMoveDocInput = z.output<typeof AgentMoveDocInput>;

export const AgentMoveDocResponse = MoveDocResponse.extend({ changed: z.boolean() });
export type AgentMoveDocResponse = z.infer<typeof AgentMoveDocResponse>;

export const DOC_LIST_ORDERS = ['recent', 'manual'] as const;
export const DocListOrder = z.enum(DOC_LIST_ORDERS);
export type DocListOrder = z.infer<typeof DocListOrder>;

function filterCount(value: { spaceId?: unknown; folderId?: unknown; listId?: unknown }): number {
  return [value.spaceId, value.folderId, value.listId].filter((entry) => entry !== undefined).length;
}

export function hasAtMostOneDocLocation(value: { spaceId?: unknown; folderId?: unknown; listId?: unknown }): boolean {
  return filterCount(value) <= 1;
}

export const ListDocsFields = z.object({
  spaceId: SpaceId.optional(),
  folderId: FolderId.optional(),
  listId: ListId.optional(),
  cursor: Cursor.nullish(),
  limit: z.int().min(1).max(PAGE_LIMIT_MAX).default(PAGE_LIMIT_DEFAULT),
});

export const ListDocsInput = ListDocsFields.refine(hasAtMostOneDocLocation, { error: 'Provide at most one location.' });
export type ListDocsInput = z.input<typeof ListDocsInput>;
export type ParsedListDocsInput = z.output<typeof ListDocsInput>;

export const ListDocsOutput = z.object({
  items: z.array(DocSummary),
  nextCursor: z.string().nullable(),
});
export type ListDocsOutput = z.infer<typeof ListDocsOutput>;

export const AppendToDocInput = z.object({
  contentMd: DocContentMd.superRefine((value, ctx) => {
    if (value.trim() === '') ctx.addIssue({ code: 'too_small', origin: 'string', minimum: 1, inclusive: true, input: value });
  }),
});
export type AppendToDocInput = z.input<typeof AppendToDocInput>;
export type ParsedAppendToDocInput = z.output<typeof AppendToDocInput>;

export const AppendToDocResponse = z.object({ id: DocId, ref: DocRef, operationId: DocOperationId, status: z.literal('queued') });
export type AppendToDocResponse = z.infer<typeof AppendToDocResponse>;

export function normalizeDocText(text: string): string {
  return text.replace(/\r\n?/g, '\n').normalize('NFC');
}

export const DocTextEdit = z.strictObject({
  oldText: z.string().min(1).describe('Exact Markdown text currently in the doc to replace or delete (must be unique unless replaceAll is true).'),
  newText: z.string().describe('Replacement Markdown text, or "" (empty string) to delete oldText.'),
  replaceAll: z.boolean().default(false).describe('When true, replaces every occurrence of oldText; otherwise requires a single unique match.'),
});
export type DocTextEdit = z.input<typeof DocTextEdit>;
export type ParsedDocTextEdit = z.output<typeof DocTextEdit>;

export function refineEditDocFields(value: { readonly edits?: readonly ParsedDocTextEdit[] | undefined; readonly contentMd?: string | undefined }, ctx: z.RefinementCtx): void {
  const hasEdits = value.edits !== undefined;
  const hasContent = value.contentMd !== undefined;
  if (!hasEdits && !hasContent) {
    ctx.addIssue({ code: 'custom', path: ['edits'], message: 'Provide either edits or contentMd.' });
    return;
  }
  if (hasEdits && hasContent) {
    ctx.addIssue({ code: 'custom', path: ['edits'], message: 'Provide either edits or contentMd, not both.' });
    return;
  }
  if (value.contentMd !== undefined) {
    const normalized = normalizeDocText(value.contentMd);
    if (normalized.includes('\u0000')) ctx.addIssue({ code: 'custom', path: ['contentMd'], message: 'Invalid NUL character.' });
  }
  if (value.edits === undefined) return;
  for (const [index, edit] of value.edits.entries()) {
    const oldNorm = normalizeDocText(edit.oldText);
    const newNorm = normalizeDocText(edit.newText);
    if (oldNorm.includes('\u0000')) ctx.addIssue({ code: 'custom', path: ['edits', index, 'oldText'], message: 'Invalid NUL character.' });
    if (newNorm.includes('\u0000')) ctx.addIssue({ code: 'custom', path: ['edits', index, 'newText'], message: 'Invalid NUL character.' });
    if (utf8Bytes(oldNorm) > DOC_MAX_BYTES) {
      ctx.addIssue({ code: 'too_big', origin: 'string', maximum: DOC_MAX_BYTES, inclusive: true, input: edit.oldText, path: ['edits', index, 'oldText'] });
    }
    if (utf8Bytes(newNorm) > DOC_MAX_BYTES) {
      ctx.addIssue({ code: 'too_big', origin: 'string', maximum: DOC_MAX_BYTES, inclusive: true, input: edit.newText, path: ['edits', index, 'newText'] });
    }
    if (oldNorm === newNorm) {
      ctx.addIssue({ code: 'custom', path: ['edits', index, 'newText'], message: 'newText must differ from oldText.' });
    }
  }
}

export const EditDocFieldsShape = {
  edits: z
    .array(DocTextEdit)
    .min(1)
    .max(DOC_EDIT_ITEMS_MAX)
    .optional()
    .describe('Targeted search-and-replace or deletion operations applied in sequence (mutually exclusive with contentMd).'),
  contentMd: DocContentMd.optional().describe('Full Markdown replacement for the entire doc; pass "" to clear all content (mutually exclusive with edits).'),
} as const;

export const EditDocInput = z.strictObject(EditDocFieldsShape).superRefine(refineEditDocFields);
export type EditDocInput = z.input<typeof EditDocInput>;
export type ParsedEditDocInput = z.output<typeof EditDocInput>;

const DocEditPayloadItem = z.strictObject({
  oldText: z.string().min(1),
  newText: z.string(),
  replaceAll: z.boolean(),
});

export const DocEditPayload = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('replace_text'), edits: z.array(DocEditPayloadItem).min(1).max(DOC_EDIT_ITEMS_MAX) }),
  z.strictObject({ mode: z.literal('replace_doc'), contentMd: DocContentMd }),
]);
export type DocEditPayload = z.infer<typeof DocEditPayload>;

export function toDocEditPayload(input: Pick<ParsedEditDocInput, 'edits' | 'contentMd'>): DocEditPayload {
  if (input.edits !== undefined) {
    return {
      mode: 'replace_text',
      edits: input.edits.map((edit) => ({
        oldText: normalizeDocText(edit.oldText),
        newText: normalizeDocText(edit.newText),
        replaceAll: edit.replaceAll,
      })),
    };
  }
  return { mode: 'replace_doc', contentMd: normalizeDocText(String(input.contentMd)) };
}

export const DOC_EDIT_PAYLOAD_MAX_BYTES = 2 * DOC_MAX_BYTES;

const DOC_EDIT_PAYLOAD_SLACK_BYTES = 1024;

export function docEditPayloadFits(payload: DocEditPayload): boolean {
  return utf8Bytes(JSON.stringify(payload)) + DOC_EDIT_PAYLOAD_SLACK_BYTES <= DOC_EDIT_PAYLOAD_MAX_BYTES;
}

export type DocMarkdownEditOutcome =
  | { readonly ok: true; readonly markdown: string }
  | { readonly ok: false; readonly code: 'text_not_found' | 'ambiguous_match'; readonly editIndex: number }
  | { readonly ok: false; readonly code: 'too_big'; readonly editIndex?: number };

export function applySingleDocTextEdit(
  currentText: string,
  edit: { readonly oldText: string; readonly newText: string; readonly replaceAll: boolean },
): { readonly ok: true; readonly markdown: string } | { readonly ok: false; readonly code: 'text_not_found' | 'ambiguous_match' } {
  const first = currentText.indexOf(edit.oldText);
  if (first === -1) return { ok: false, code: 'text_not_found' };
  if (edit.replaceAll) {
    return { ok: true, markdown: currentText.split(edit.oldText).join(edit.newText) };
  }
  if (currentText.indexOf(edit.oldText, first + 1) !== -1) {
    return { ok: false, code: 'ambiguous_match' };
  }
  return { ok: true, markdown: currentText.slice(0, first) + edit.newText + currentText.slice(first + edit.oldText.length) };
}

export function applyDocMarkdownEdit(currentMd: string, payload: DocEditPayload): DocMarkdownEditOutcome {
  if (payload.mode === 'replace_doc') {
    if (utf8Bytes(payload.contentMd) > DOC_MAX_BYTES) return { ok: false, code: 'too_big' };
    return { ok: true, markdown: payload.contentMd };
  }
  let text = normalizeDocText(currentMd);
  for (const [index, edit] of payload.edits.entries()) {
    const step = applySingleDocTextEdit(text, edit);
    if (!step.ok) return { ok: false, code: step.code, editIndex: index };
    text = step.markdown;
    if (utf8Bytes(text) > DOC_MAX_BYTES) return { ok: false, code: 'too_big', editIndex: index };
  }
  return { ok: true, markdown: text };
}

export const EditDocResponse = AppendToDocResponse;
export type EditDocResponse = AppendToDocResponse;
