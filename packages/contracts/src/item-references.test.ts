import { describe, expect, it } from 'vitest';
import {
  CREATE_TASK_DOC_LINK_OPERATION,
  CreateTaskDocLinkInput,
  CreateTaskDocLinkResponse,
  DELETE_TASK_DOC_LINK_OPERATION,
  DOC_TASK_LINKS_MAX,
  ItemReference,
  ItemReferencesInput,
  ItemReferencesOutput,
  LINK_OTHER_KINDS,
  MENTION_CANDIDATES_PER_KIND_MAX,
  MentionCandidatesInput,
  MentionCandidatesOutput,
  REFERENCE_ORIGINS,
  REFERENCES_PAGE_DEFAULT,
  REFERENCES_PAGE_MAX,
  ReferencedItem,
  TASK_DOC_LINKS_MAX,
} from './index.ts';

const ID = '019a0000-0000-7000-8000-000000003001';
const OTHER = '019a0000-0000-7000-8000-000000003002';
const LINK = '019a0000-0000-7000-8000-000000003003';
const PLACE = '019a0000-0000-7000-8000-000000003004';

const TASK = { kind: 'task', id: OTHER, ref: 'TASK-2', title: 'Review it', listId: PLACE, statusId: PLACE, statusGroup: 'active' };
const DOC = { kind: 'doc', id: OTHER, ref: 'DOC-3', title: 'Plan', location: { kind: 'space', id: PLACE } };

describe('[contracts:item-references] references of an item and the task-doc link', () => {
  it('[contracts:item-references] the constants of the link and of the read', () => {
    expect([TASK_DOC_LINKS_MAX, DOC_TASK_LINKS_MAX]).toEqual([100, 1000]);
    expect(LINK_OTHER_KINDS).toEqual(['task', 'doc']);
    expect([CREATE_TASK_DOC_LINK_OPERATION, DELETE_TASK_DOC_LINK_OPERATION]).toEqual(['create_task_doc_link', 'delete_task_doc_link']);
    expect([REFERENCES_PAGE_DEFAULT, REFERENCES_PAGE_MAX, MENTION_CANDIDATES_PER_KIND_MAX]).toEqual([50, 100, 20]);
  });

  it('[contracts:item-references] the origins come in the order linked, mentions, mentioned_by, never empty nor repeated', () => {
    expect(REFERENCE_ORIGINS).toEqual(['linked', 'mentions', 'mentioned_by']);
    expect(ItemReference.parse({ item: DOC, origins: ['linked', 'mentioned_by'], linkId: LINK })).toEqual({ item: DOC, origins: ['linked', 'mentioned_by'], linkId: LINK });
    expect(ItemReference.safeParse({ item: DOC, origins: [], linkId: null }).success).toBe(false);
    expect(ItemReference.safeParse({ item: DOC, origins: ['mentions', 'linked'], linkId: LINK }).success).toBe(false);
    expect(ItemReference.safeParse({ item: DOC, origins: ['mentions', 'mentions'], linkId: null }).success).toBe(false);
    expect(ItemReference.safeParse({ item: DOC, origins: ['cited'], linkId: null }).success).toBe(false);
  });

  it('[contracts:item-references] the page input accepts 1 to 100 (default 50) and refuses 0 and 101', () => {
    expect(ItemReferencesInput.parse({})).toEqual({ limit: 50 });
    expect(ItemReferencesInput.parse({ limit: 1, kind: 'doc', cursor: 'abc' })).toEqual({ limit: 1, kind: 'doc', cursor: 'abc' });
    expect(ItemReferencesInput.parse({ limit: 100 }).limit).toBe(100);
    expect(ItemReferencesInput.safeParse({ limit: 0 }).success).toBe(false);
    expect(ItemReferencesInput.safeParse({ limit: 101 }).success).toBe(false);
    expect(ItemReferencesInput.safeParse({ kind: 'file' }).success).toBe(false);
  });

  it('[contracts:item-references] the union by kind refuses a task with a location and a doc with a status', () => {
    expect(ReferencedItem.parse(TASK)).toEqual(TASK);
    expect(ReferencedItem.parse(DOC)).toEqual(DOC);
    expect(ReferencedItem.safeParse({ ...TASK, location: { kind: 'space', id: PLACE } }).success).toBe(false);
    expect(ReferencedItem.safeParse({ ...DOC, statusGroup: 'active' }).success).toBe(false);
    expect(ReferencedItem.safeParse({ ...DOC, ref: 'TASK-3' }).success).toBe(false);
    expect(ReferencedItem.safeParse({ ...TASK, ref: 'DOC-2' }).success).toBe(false);
  });

  it('[contracts:item-references] the output carries the center, the page, the total and the cursor', () => {
    const page = { itemId: ID, items: [{ item: TASK, origins: ['mentions'], linkId: null }], total: 1, nextCursor: null };
    expect(ItemReferencesOutput.parse(page)).toEqual(page);
    expect(ItemReferencesOutput.safeParse({ ...page, total: -1 }).success).toBe(false);
  });

  it('[contracts:item-references] the link body accepts only the UUID of the doc, never the ref', () => {
    expect(CreateTaskDocLinkInput.parse({ docId: OTHER })).toEqual({ docId: OTHER });
    expect(CreateTaskDocLinkInput.safeParse({ docId: 'DOC-3' }).success).toBe(false);
    expect(CreateTaskDocLinkInput.safeParse({}).success).toBe(false);
    expect(CreateTaskDocLinkResponse.parse({ id: LINK, taskId: ID, doc: DOC })).toEqual({ id: LINK, taskId: ID, doc: DOC });
    expect(CreateTaskDocLinkResponse.safeParse({ id: LINK, taskId: ID, doc: TASK }).success).toBe(false);
  });

  it('[contracts:item-references] the mention candidates: the kinds (both by default), up to 20 per kind', () => {
    expect(MentionCandidatesInput.parse({})).toEqual({ kinds: ['task', 'doc'], limit: 20 });
    expect(MentionCandidatesInput.parse({ q: 'plan', kinds: ['doc'], limit: 5 })).toEqual({ q: 'plan', kinds: ['doc'], limit: 5 });
    expect(MentionCandidatesInput.safeParse({ limit: 21 }).success).toBe(false);
    expect(MentionCandidatesInput.safeParse({ kinds: [] }).success).toBe(false);
    expect(MentionCandidatesInput.safeParse({ kinds: ['file'] }).success).toBe(false);
    expect(MentionCandidatesOutput.parse({ items: [TASK, DOC] })).toEqual({ items: [TASK, DOC] });
  });
});
