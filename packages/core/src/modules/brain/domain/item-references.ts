import {
  DocId,
  ItemReferencesInput,
  LINK_OTHER_KINDS,
  MentionCandidatesInput,
  REFERENCE_ORIGINS,
  TaskId,
  validation,
  type ItemReference,
  type ItemReferencesOutput,
  type LinkOtherKind,
  type ReferencedItem,
  type ReferenceOrigin,
} from '@physalis/contracts';
import { z } from 'zod';
import { decodeCursor, DomainFailure, encodeCursor, escapeLike, hasNul, parseOrFail, requestHash, taskRefFrom } from '../../../shared/domain/index.ts';
import { docRefFrom } from './search-fusion.ts';

export const LIST_ITEM_REFERENCES_OPERATION = 'list_item_references';

export type ReferenceCenterKind = 'any' | LinkOtherKind;

export interface ReferenceCenter {
  readonly by: 'id' | 'ref';
  readonly value: string;
  readonly kinds: readonly LinkOtherKind[];
  readonly resource: LinkOtherKind;
}

export function parseReferenceCenter(value: string, accepts: ReferenceCenterKind): ReferenceCenter {
  const kinds: readonly LinkOtherKind[] = accepts === 'any' ? LINK_OTHER_KINDS : [accepts];
  const path = accepts === 'any' ? 'ref' : accepts;
  const id = (accepts === 'doc' ? DocId : TaskId).safeParse(value);
  if (id.success) return { by: 'id', value: id.data.toLowerCase(), kinds, resource: accepts === 'doc' ? 'doc' : 'task' };
  const taskRef = accepts === 'doc' ? null : taskRefFrom(value);
  if (taskRef !== null) return { by: 'ref', value: taskRef, kinds: ['task'], resource: 'task' };
  const docRef = accepts === 'task' ? null : docRefFrom(value);
  if (docRef !== null) return { by: 'ref', value: docRef, kinds: ['doc'], resource: 'doc' };
  throw new DomainFailure(validation([{ path: [path], code: 'invalid_locator' }]));
}

export const ReferencesCursorKey = z.strictObject({
  l: z.boolean(),
  u: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/),
  id: z.uuid(),
});
export type ReferencesCursorKey = z.infer<typeof ReferencesCursorKey>;

export interface NormalizedItemReferences {
  readonly kind: LinkOtherKind | null;
  readonly cursor: string | null;
  readonly limit: number;
}

export function normalizeItemReferencesInput(value: unknown): NormalizedItemReferences {
  const parsed = parseOrFail(ItemReferencesInput, value);
  return { kind: parsed.kind ?? null, cursor: parsed.cursor ?? null, limit: parsed.limit };
}

export function referencesQueryHash(centerId: string, kind: LinkOtherKind | null): string {
  return requestHash(LIST_ITEM_REFERENCES_OPERATION, { center: centerId.toLowerCase(), kind });
}

export function referencesAfter(request: NormalizedItemReferences, centerId: string): ReferencesCursorKey | null {
  return request.cursor === null ? null : decodeCursor(request.cursor, referencesQueryHash(centerId, request.kind), ReferencesCursorKey);
}

export interface ReferenceFlags {
  readonly linked: boolean;
  readonly mentions: boolean;
  readonly mentionedBy: boolean;
}

export function originsOf(flags: ReferenceFlags): ReferenceOrigin[] {
  const present: Record<ReferenceOrigin, boolean> = { linked: flags.linked, mentions: flags.mentions, mentioned_by: flags.mentionedBy };
  return REFERENCE_ORIGINS.filter((origin) => present[origin]);
}

export interface SortableReference {
  readonly reference: ItemReference;
  readonly updatedAt: string;
}

export function compareReferences(a: SortableReference, b: SortableReference): number {
  const linked = Number(b.reference.linkId !== null) - Number(a.reference.linkId !== null);
  if (linked !== 0) return linked;
  if (a.updatedAt !== b.updatedAt) return a.updatedAt < b.updatedAt ? 1 : -1;
  if (a.reference.item.id === b.reference.item.id) return 0;
  return a.reference.item.id < b.reference.item.id ? -1 : 1;
}

export function referenceKey(row: SortableReference): ReferencesCursorKey {
  return { l: row.reference.linkId !== null, u: row.updatedAt, id: row.reference.item.id.toLowerCase() };
}

export function referencesPage(rows: readonly SortableReference[], request: NormalizedItemReferences, centerId: string, total: number): ItemReferencesOutput {
  const sorted = [...rows].sort(compareReferences);
  const page = sorted.slice(0, request.limit);
  const last = page.at(-1);
  const nextCursor = sorted.length > request.limit && last !== undefined ? encodeCursor(referencesQueryHash(centerId, request.kind), referenceKey(last)) : null;
  return { itemId: centerId.toLowerCase(), items: page.map((row) => row.reference), total, nextCursor };
}

export interface MentionSearch {
  readonly exactRef: string | null;
  readonly likeText: string;
}

export interface NormalizedMentionCandidates {
  readonly search: MentionSearch | null;
  readonly kinds: readonly LinkOtherKind[];
  readonly limit: number;
}

export function normalizeMentionCandidatesInput(value: unknown): NormalizedMentionCandidates {
  const parsed = parseOrFail(MentionCandidatesInput, value);
  const q = (parsed.q ?? '').normalize('NFC').trim();
  if (hasNul(q)) throw new DomainFailure(validation([{ path: ['q'], code: 'invalid_character' }]));
  const asked = new Set(parsed.kinds);
  const kinds = LINK_OTHER_KINDS.filter((kind) => asked.has(kind));
  if (q === '') return { search: null, kinds: kinds.filter((kind) => kind === 'doc'), limit: parsed.limit };
  return { search: { exactRef: taskRefFrom(q) ?? docRefFrom(q), likeText: escapeLike(q) }, kinds, limit: parsed.limit };
}

export interface SortableCandidate {
  readonly item: ReferencedItem;
  readonly updatedAt: string;
}

export function mergeCandidates(rows: readonly SortableCandidate[]): ReferencedItem[] {
  return [...rows].sort(compareCandidates).map((row) => row.item);
}

export function compareCandidates(a: SortableCandidate, b: SortableCandidate): number {
  if (a.updatedAt !== b.updatedAt) return a.updatedAt < b.updatedAt ? 1 : -1;
  if (a.item.id === b.item.id) return 0;
  return a.item.id < b.item.id ? -1 : 1;
}
