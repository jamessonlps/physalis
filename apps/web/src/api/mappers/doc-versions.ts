import type { DocVersionListItem, DocVersionOutput, ListDocVersionsOutput } from '@physalis/contracts';
import type { DocVersionDetail, DocVersionEntry } from '@physalis/ui';

import { docVersionLabel, type DocVersionOriginInput } from '../presenters/doc-versions';
import { toActor } from './actors';

function originInput(item: DocVersionListItem): DocVersionOriginInput {
  switch (item.origin.kind) {
    case 'session':
      return { kind: 'session', sessionName: item.origin.sessionName };
    case 'restore':
      return { kind: 'restore', createdAt: item.origin.createdAt };
    case 'brain':
      return { kind: 'brain' };
    case 'none':
      return { kind: 'none' };
  }
}

export function toDocVersionEntry(item: DocVersionListItem, selfActorId: string | null): DocVersionEntry {
  const authors = item.authors.map((author) => toActor(author, selfActorId));
  return {
    id: item.id,
    seq: item.seq,
    source: item.via,
    label: docVersionLabel({ source: item.via, authors, origin: originInput(item) }),
    authors,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    changes: { added: item.summary.added, removed: item.summary.removed, changed: item.summary.changed },
    current: item.current,
    conversationId: item.origin.kind === 'brain' ? item.origin.conversationId : null,
  };
}

export function toDocVersionEntries(pages: readonly ListDocVersionsOutput[], selfActorId: string | null): DocVersionEntry[] {
  return pages.flatMap((page) => page.items.map((item) => toDocVersionEntry(item, selfActorId)));
}

export function toDocVersionDetail(output: DocVersionOutput, selfActorId: string | null): DocVersionDetail {
  return {
    version: toDocVersionEntry(output.version, selfActorId),
    contentMd: output.contentMd,
    compare: output.compare,
    comparedWith: output.comparedWith,
    hunks: output.hunks.map((hunk) => ({ id: hunk.id, kind: hunk.kind, before: hunk.before, after: hunk.after })),
  };
}
