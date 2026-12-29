import type { Actor, DocVersionCompareMode, DocVersionDetail, DocVersionEntry, DocVersionHunkView, DocVersionSource } from '@physalis/ui';

import { docVersionLabel } from '../../api/presenters/doc-versions';
import type { DocVersionRestoreOutcome } from '../../api/workflows/doc-versions';

export interface MockDocVersion {
  id: string;
  seq: number;
  source: DocVersionSource;
  authorIds: string[];
  createdAt: string;
  contentMd: string;
  restoredFrom: string | null;
  undoneSession?: string;
}

export function blocksOf(markdown: string): string[] {
  return markdown
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter((block) => block !== '');
}

export function passageBetween(before: readonly string[], after: readonly string[]): { start: number; before: string[]; after: string[] } | null {
  let head = 0;
  while (head < before.length && head < after.length && before[head] === after[head]) head += 1;
  let tail = 0;
  while (tail < before.length - head && tail < after.length - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail += 1;
  const removed = before.slice(head, before.length - tail);
  const added = after.slice(head, after.length - tail);
  return removed.length === 0 && added.length === 0 ? null : { start: head, before: removed, after: added };
}

function hunkOf(prefix: 'p' | 'c', passage: NonNullable<ReturnType<typeof passageBetween>>): DocVersionHunkView {
  const kind = passage.before.length === 0 ? 'added' : passage.after.length === 0 ? 'removed' : 'changed';
  return {
    id: `${prefix}:${String(passage.start)}`,
    kind,
    before: passage.before.map((markdown, index) => ({ id: `a${String(passage.start + index)}`, markdown })),
    after: passage.after.map((markdown, index) => ({ id: `b${String(passage.start + index)}`, markdown })),
  };
}

function changesOf(before: string, after: string) {
  const passage = passageBetween(blocksOf(before), blocksOf(after));
  if (passage === null) return { added: 0, removed: 0, changed: 0 };
  const changed = Math.min(passage.before.length, passage.after.length);
  return { added: passage.after.length - changed, removed: passage.before.length - changed, changed };
}

export function entriesOf(versions: readonly MockDocVersion[], actorOf: (id: string) => Actor): DocVersionEntry[] {
  const last = versions.at(-1);
  return versions
    .map((version, index): DocVersionEntry => {
      const authors = version.authorIds.map(actorOf);
      const previous = versions[index - 1];
      const origin =
        version.undoneSession !== undefined
          ? { kind: 'session' as const, sessionName: version.undoneSession }
          : version.restoredFrom === null
            ? { kind: 'none' as const }
            : { kind: 'restore' as const, createdAt: version.restoredFrom };
      return {
        id: version.id,
        seq: version.seq,
        source: version.source,
        label: docVersionLabel({ source: version.source, authors, origin }),
        authors,
        createdAt: version.createdAt,
        updatedAt: version.createdAt,
        changes: changesOf(previous?.contentMd ?? '', version.contentMd),
        current: version === last,
        conversationId: null,
      };
    })
    .reverse();
}

export function detailOf(versions: readonly MockDocVersion[], versionId: string, compare: DocVersionCompareMode, actorOf: (id: string) => Actor): DocVersionDetail | null {
  const index = versions.findIndex((version) => version.id === versionId);
  const version = versions[index];
  const entry = entriesOf(versions, actorOf).find((item) => item.id === versionId);
  if (version === undefined || entry === undefined) return null;
  const other = compare === 'previous' ? versions[index - 1] : versions.at(-1);
  const passage = compare === 'previous' ? passageBetween(blocksOf(other?.contentMd ?? ''), blocksOf(version.contentMd)) : passageBetween(blocksOf(version.contentMd), blocksOf(other?.contentMd ?? ''));
  return {
    version: entry,
    contentMd: version.contentMd,
    compare,
    comparedWith: other?.id ?? null,
    hunks: passage === null ? [] : [hunkOf(compare === 'previous' ? 'p' : 'c', passage)],
  };
}

export function restoreIn(
  versions: readonly MockDocVersion[],
  input: { versionId: string; baseVersionId: string; hunks?: string[] },
  author: { actorId: string; now: string },
): { outcome: DocVersionRestoreOutcome; versions: readonly MockDocVersion[]; contentMd: string | null } {
  const current = versions.at(-1);
  const version = versions.find((item) => item.id === input.versionId);
  if (current === undefined || version === undefined) return { outcome: { kind: 'refused', reason: 'doc_not_found' }, versions, contentMd: null };
  if (current.id !== input.baseVersionId) return { outcome: { kind: 'refused', reason: 'doc_changed' }, versions, contentMd: null };
  const passage = passageBetween(blocksOf(version.contentMd), blocksOf(current.contentMd));
  if (passage === null) return { outcome: { kind: 'unchanged' }, versions, contentMd: null };
  let contentMd = version.contentMd;
  if (input.hunks !== undefined) {
    if (!input.hunks.includes(`c:${String(passage.start)}`)) return { outcome: { kind: 'refused', reason: 'changed_after' }, versions, contentMd: null };
    const blocks = blocksOf(current.contentMd);
    blocks.splice(passage.start, passage.after.length, ...passage.before);
    contentMd = blocks.join('\n\n');
  }
  const created: MockDocVersion = {
    id: `v-${String(current.seq + 1)}`,
    seq: current.seq + 1,
    source: 'restore',
    authorIds: [author.actorId],
    createdAt: author.now,
    contentMd,
    restoredFrom: version.createdAt,
  };
  return { outcome: { kind: 'restored', versionId: created.id, previousVersionId: current.id }, versions: [...versions, created], contentMd };
}
