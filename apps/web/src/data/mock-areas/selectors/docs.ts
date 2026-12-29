import {
  excerptOf,
  countWords,
  type Actor,
  type ArchivedDocItem,
  type DocDetail,
  type DocEditor,
  type DocSummary,
  type HierarchyTarget,
  type PathSegment,
} from '@physalis/ui';

import type { AppState, DocRecord } from '../engine/types';
import { normalize } from '../../normalize-text';
import { actorOf, locationPath } from './base';
import { attachmentsOf } from './task-detail';

const SEED_DOC_REFS: Readonly<Record<string, string>> = {
  'doc-view': 'DOC-1',
  'doc-search': 'DOC-2',
  'doc-meeting': 'DOC-3',
  'doc-mcp': 'DOC-4',
  'doc-backup': 'DOC-5',
  'doc-ideas-integrations': 'DOC-6',
  'doc-renovation': 'DOC-7',
  'doc-crdt': 'DOC-8',
  'doc-raft': 'DOC-9',
  'doc-notes': 'DOC-10',
};

export function docRefOf(doc: Pick<DocRecord, 'id'>): string {
  if (/^DOC-\d+$/.test(doc.id)) return doc.id;
  const seeded = SEED_DOC_REFS[doc.id];
  if (seeded !== undefined) return seeded;
  const n = /-n(\d+)$/.exec(doc.id)?.[1];
  return n === undefined ? doc.id : `DOC-${String(100 + Number(n))}`;
}

export function docByIdOrRef(state: AppState, idOrRef: string): DocRecord | undefined {
  return state.docs.find((doc) => doc.id === idOrRef || docRefOf(doc) === idOrRef);
}

export function archivedDocItemsOf(state: AppState): ArchivedDocItem[] {
  return [...state.archivedDocs]
    .sort((a, b) => (a.archivedAt < b.archivedAt ? 1 : a.archivedAt > b.archivedAt ? -1 : 0))
    .map((entry) => ({
      id: entry.doc.id,
      title: entry.doc.title,
      location: locationSegments(state, entry.doc.location),
      archivedAt: entry.archivedAt,
      archivedBy: actorOf(state, entry.archivedBy),
    }));
}

export function archivedDocsMatching(items: ArchivedDocItem[], query: string): ArchivedDocItem[] {
  const terms = normalize(query).split(/\s+/).filter((term) => term !== '');
  return items.filter((item) => {
    const haystack = normalize(`${item.id} ${item.title}`);
    return terms.every((term) => haystack.includes(term));
  });
}

const AGENT_ON_DOCS: Actor = { id: 'a-claude', name: 'Claude Code', kind: 'agent' };

function editorsOf(state: AppState, doc: DocRecord): DocEditor[] {
  const editors = doc.editors.map((editor) => ({ actor: actorOf(state, editor.actorId), since: editor.since }));
  if (state.simulation.agentEditsDocs && !editors.some((editor) => editor.actor.kind === 'agent')) {
    const since = new Date(new Date(state.now).getTime() - 3 * 60_000).toISOString();
    return [...editors, { actor: AGENT_ON_DOCS, since }];
  }
  return editors;
}

export function docSummaryOf(state: AppState, doc: DocRecord): DocSummary {
  return {
    id: doc.id,
    title: doc.title,
    location: locationPath(state, doc.location),
    excerpt: excerptOf(doc.contentMd, 180),
    updatedAt: doc.updatedAt,
    updatedBy: actorOf(state, doc.updatedBy),
    editors: editorsOf(state, doc),
    source: doc.source,
    wordCount: countWords(doc.contentMd),
  };
}

export function docDetailOf(state: AppState, doc: DocRecord): DocDetail {
  return {
    ...docSummaryOf(state, doc),
    contentMd: doc.contentMd,
    createdBy: actorOf(state, doc.createdBy),
    createdAt: doc.createdAt,
    tags: doc.tagIds.flatMap((id) => state.tags.find((tag) => tag.id === id) ?? []),
    attachments: attachmentsOf(state, 'doc', doc.id),
  };
}

export function docsOfLocation(state: AppState, location: HierarchyTarget | null): DocSummary[] {
  return state.docs
    .filter((doc) => location === null || (doc.location.kind === location.kind && doc.location.id === location.id))
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
    .map((doc) => docSummaryOf(state, doc));
}

export function locationSegments(state: AppState, location: HierarchyTarget | null): PathSegment[] {
  return location === null ? [] : locationPath(state, location);
}
