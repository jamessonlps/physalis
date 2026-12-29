import './zod-runtime.ts';
import { z } from 'zod';
import { Cursor } from './cursor.ts';
import { DocLocation } from './doc-location.ts';
import { StatusGroup } from './enums.ts';
import { DocId, DocRef, LinkId, ListId, StatusId, TaskId, TaskRef } from './ids.ts';
import { LINK_CANDIDATES_QUERY_MAX, LinkOtherKind } from './links.ts';

export const REFERENCE_ORIGINS = ['linked', 'mentions', 'mentioned_by'] as const;
export const ReferenceOrigin = z.enum(REFERENCE_ORIGINS);
export type ReferenceOrigin = z.infer<typeof ReferenceOrigin>;

export const REFERENCES_PAGE_DEFAULT = 50;
export const REFERENCES_PAGE_MAX = 100;
export const MENTION_CANDIDATES_PER_KIND_MAX = 20;

export const ReferencedTask = z.strictObject({
  kind: z.literal('task'),
  id: TaskId,
  ref: TaskRef,
  title: z.string(),
  listId: ListId,
  statusId: StatusId,
  statusGroup: StatusGroup,
});
export type ReferencedTask = z.infer<typeof ReferencedTask>;

export const ReferencedDoc = z.strictObject({ kind: z.literal('doc'), id: DocId, ref: DocRef, title: z.string(), location: DocLocation });
export type ReferencedDoc = z.infer<typeof ReferencedDoc>;

export const ReferencedItem = z.discriminatedUnion('kind', [ReferencedTask, ReferencedDoc]);
export type ReferencedItem = z.infer<typeof ReferencedItem>;

function inOriginOrder(origins: readonly ReferenceOrigin[]): boolean {
  let previous = -1;
  for (const origin of origins) {
    const position = REFERENCE_ORIGINS.indexOf(origin);
    if (position <= previous) return false;
    previous = position;
  }
  return true;
}

export const ItemReference = z.object({
  item: ReferencedItem,
  origins: z
    .array(ReferenceOrigin)
    .min(1)
    .refine(inOriginOrder, { message: 'origins must follow REFERENCE_ORIGINS, without repeats' })
    .describe('Why the other item is here, in the order linked, mentions, mentioned_by.'),
  linkId: LinkId.nullable().describe('The explicit link, or null when the reference is only a mention.'),
});
export type ItemReference = z.infer<typeof ItemReference>;

export const ItemReferencesInput = z.object({
  kind: LinkOtherKind.optional().describe('Only the other ends of this kind; both when absent.'),
  cursor: Cursor.optional().describe('The `nextCursor` of the previous page.'),
  limit: z.int().min(1).max(REFERENCES_PAGE_MAX).default(REFERENCES_PAGE_DEFAULT),
});
export type ItemReferencesInput = z.input<typeof ItemReferencesInput>;
export type ParsedItemReferencesInput = z.output<typeof ItemReferencesInput>;

export const ItemReferencesOutput = z.object({
  itemId: z.uuid(),
  items: z.array(ItemReference).max(REFERENCES_PAGE_MAX),
  total: z.int().min(0),
  nextCursor: z.string().nullable(),
});
export type ItemReferencesOutput = z.infer<typeof ItemReferencesOutput>;

export const MentionCandidatesInput = z.object({
  q: z.string().max(LINK_CANDIDATES_QUERY_MAX).optional().describe('A piece of the title, ignoring case and accents, or the exact ref.'),
  kinds: z.array(LinkOtherKind).min(1).max(10).default(['task', 'doc']).describe('The kinds to search; without a term, only docs come.'),
  limit: z.int().min(1).max(MENTION_CANDIDATES_PER_KIND_MAX).default(MENTION_CANDIDATES_PER_KIND_MAX),
});
export type MentionCandidatesInput = z.input<typeof MentionCandidatesInput>;
export type ParsedMentionCandidatesInput = z.output<typeof MentionCandidatesInput>;

export const MentionCandidatesOutput = z.object({ items: z.array(ReferencedItem).max(MENTION_CANDIDATES_PER_KIND_MAX * 2) });
export type MentionCandidatesOutput = z.infer<typeof MentionCandidatesOutput>;

export const CreateTaskDocLinkResponse = z.object({ id: LinkId, taskId: TaskId, doc: ReferencedDoc });
export type CreateTaskDocLinkResponse = z.infer<typeof CreateTaskDocLinkResponse>;
