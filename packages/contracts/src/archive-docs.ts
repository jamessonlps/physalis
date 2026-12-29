import './zod-runtime.ts';
import { z } from 'zod';
import { Cursor } from './cursor.ts';
import { DocLocation } from './doc-location.ts';
import { ActorId, DocId, DocRef } from './ids.ts';
import { DocSummary } from './docs.ts';
import { PAGE_LIMIT_DEFAULT, PAGE_LIMIT_MAX } from './reads.ts';
import { SEARCH_QUERY_MAX_LENGTH } from './search.ts';
import { IsoDateTime } from './tasks.ts';
import { TRASH_RETENTION_DAYS } from './trash.ts';

export const DOC_ARCHIVED_CODE = 'doc_archived';

export const ArchiveDocResponse = z.object({ id: DocId, ref: DocRef, revision: z.int().min(2), archivedAt: IsoDateTime });
export type ArchiveDocResponse = z.infer<typeof ArchiveDocResponse>;

export const RestoreDocResponse = z.object({ id: DocId, ref: DocRef, revision: z.int().min(2) });
export type RestoreDocResponse = z.infer<typeof RestoreDocResponse>;

export const ListArchivedDocsInput = z.object({
  q: z.string().trim().max(SEARCH_QUERY_MAX_LENGTH).optional(),
  cursor: Cursor.nullish(),
  limit: z.int().min(1).max(PAGE_LIMIT_MAX).default(PAGE_LIMIT_DEFAULT),
});
export type ListArchivedDocsInput = z.input<typeof ListArchivedDocsInput>;
export type ParsedListArchivedDocsInput = z.output<typeof ListArchivedDocsInput>;

export const ArchivedDoc = z.object({
  id: DocId,
  ref: DocRef,
  title: z.string(),
  location: DocLocation,
  archivedAt: IsoDateTime,
  archivedByActorId: ActorId,
});
export type ArchivedDoc = z.infer<typeof ArchivedDoc>;

export const ListArchivedDocsOutput = z.object({
  items: z.array(ArchivedDoc),
  nextCursor: z.string().nullable(),
  total: z.int().min(0),
});
export type ListArchivedDocsOutput = z.infer<typeof ListArchivedDocsOutput>;

export const DOC_LIST_STATES = ['active', 'archived', 'trash'] as const;
export const DocListState = z.enum(DOC_LIST_STATES);
export type DocListState = z.infer<typeof DocListState>;

export const DocInState = DocSummary.extend({
  archivedAt: IsoDateTime.nullable(),
  deletedAt: IsoDateTime.nullable(),
  daysLeft: z.int().min(0).max(TRASH_RETENTION_DAYS).nullable(),
});
export type DocInState = z.infer<typeof DocInState>;

export const ListDocsInStateOutput = z.object({
  items: z.array(DocInState),
  nextCursor: z.string().nullable(),
});
export type ListDocsInStateOutput = z.infer<typeof ListDocsInStateOutput>;

export const AgentDocLifecycleResponse = z.object({ id: DocId, ref: DocRef, revision: z.int().min(2), state: DocListState });
export type AgentDocLifecycleResponse = z.infer<typeof AgentDocLifecycleResponse>;
