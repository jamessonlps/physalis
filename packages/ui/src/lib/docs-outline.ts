import type { DocSummary, FolderNode, HighlightedPart, ListNode, PathSegment, SpaceNode } from './domain.ts';

export const DOCS_PER_GROUP = 5;

const PASSAGE_LEAD = 48;

export interface DocGroup {
  key: string;
  id: string;
  name: string;
  kind: PathSegment['kind'];
  docs: DocSummary[];
  groups: DocGroup[];
  total: number;
}

type DocsByPlace = ReadonlyMap<string, DocSummary[]>;

function placeKey({ kind, id }: Pick<PathSegment, 'kind' | 'id'>): string {
  return `${kind}:${id}`;
}

function groupOf(kind: PathSegment['kind'], { id, name }: { id: string; name: string }, groups: DocGroup[], byPlace: DocsByPlace): DocGroup {
  const key = placeKey({ kind, id });
  const docs = byPlace.get(key) ?? [];
  return { key, id, name, kind, docs, groups, total: groups.reduce((sum, group) => sum + group.total, docs.length) };
}

function childGroups(folders: readonly FolderNode[], lists: readonly ListNode[], byPlace: DocsByPlace): DocGroup[] {
  return [
    ...folders.map((folder) => groupOf('folder', folder, childGroups(folder.folders ?? [], folder.lists, byPlace), byPlace)),
    ...lists.map((list) => groupOf('list', list, [], byPlace)),
  ];
}

export function groupDocs(spaces: readonly SpaceNode[], docs: readonly DocSummary[]): DocGroup[] {
  const byPlace = new Map<string, DocSummary[]>();
  for (const doc of [...docs].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))) {
    const place = doc.location.at(-1);
    if (place === undefined) continue;
    const key = placeKey(place);
    byPlace.set(key, [...(byPlace.get(key) ?? []), doc]);
  }
  return spaces.map((space) => groupOf('space', space, childGroups(space.folders, space.lists, byPlace), byPlace));
}

export function withoutEmptyGroups(groups: readonly DocGroup[]): DocGroup[] {
  return groups.filter((group) => group.total > 0).map((group) => ({ ...group, groups: withoutEmptyGroups(group.groups) }));
}

export function isGroupOpen({ key, kind }: Pick<DocGroup, 'key' | 'kind'>, searching: boolean, toggled: ReadonlySet<string>): boolean {
  const startsOpen = searching || kind === 'space';
  return startsOpen !== toggled.has(key);
}

export function folderGroupKeys(groups: readonly DocGroup[]): string[] {
  return groups.flatMap((group) => [...(group.kind === 'space' ? [] : [group.key]), ...folderGroupKeys(group.groups)]);
}

export function withFoldersOpen(groups: readonly DocGroup[], searching: boolean): ReadonlySet<string> {
  return new Set(searching ? [] : folderGroupKeys(groups));
}

export function withFoldersCollapsed(groups: readonly DocGroup[], searching: boolean, toggled: ReadonlySet<string>): ReadonlySet<string> {
  const spaces = groups.map(({ key }) => key).filter((key) => toggled.has(key));
  return new Set([...spaces, ...(searching ? folderGroupKeys(groups) : [])]);
}

export function foldersWithoutDocs(groups: readonly DocGroup[], above: readonly string[] = []): { id: string; path: string[] }[] {
  return groups.flatMap((group) => {
    if (group.kind !== 'folder') return [];
    const path = [...above, group.name];
    return group.total === 0 ? [{ id: group.id, path }] : foldersWithoutDocs(group.groups, path);
  });
}

export function docsWithin(group: DocGroup): DocSummary[] {
  return [...group.docs, ...group.groups.flatMap(docsWithin)];
}

export function latestDoc(docs: readonly DocSummary[]): DocSummary | null {
  return docs.reduce<DocSummary | null>(
    (latest, doc) => (latest === null || Date.parse(doc.updatedAt) > Date.parse(latest.updatedAt) ? doc : latest),
    null,
  );
}

export function hiddenDocCount(count: number): number {
  return count > DOCS_PER_GROUP + 1 ? count - DOCS_PER_GROUP : 0;
}

function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
}

function matchedRanges(text: string, query: string): [start: number, end: number][] {
  const terms = fold(query).split(/\s+/).filter((term) => term !== '');
  const characters = Array.from(text);
  const offsets: number[] = [];
  let folded = '';
  let offset = 0;
  for (const character of characters) {
    const plain = fold(character);
    offsets.push(...Array.from({ length: plain.length }, () => offset));
    folded += plain;
    offset += character.length;
  }
  const ranges = terms.flatMap((term) => {
    const found: [number, number][] = [];
    for (let at = folded.indexOf(term); at !== -1; at = folded.indexOf(term, at + term.length)) {
      found.push([offsets[at] ?? 0, offsets[at + term.length] ?? text.length]);
    }
    return found;
  });
  const merged: [number, number][] = [];
  for (const [start, end] of ranges.sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else if (end > start) merged.push([start, end]);
  }
  return merged;
}

export function highlightMatches(text: string, query: string): HighlightedPart[] {
  const parts: HighlightedPart[] = [];
  let from = 0;
  for (const [start, end] of matchedRanges(text, query)) {
    if (start > from) parts.push({ text: text.slice(from, start), match: false });
    parts.push({ text: text.slice(start, end), match: true });
    from = end;
  }
  if (from < text.length) parts.push({ text: text.slice(from), match: false });
  return parts;
}

export function matchedPassage(excerpt: string, query: string): HighlightedPart[] | null {
  const first = matchedRanges(excerpt, query)[0];
  if (first === undefined) return null;
  const [start] = first;
  if (start <= PASSAGE_LEAD) return highlightMatches(excerpt, query);
  const space = excerpt.indexOf(' ', start - PASSAGE_LEAD - 1);
  return highlightMatches(`…${excerpt.slice(space === -1 || space > start ? start : space + 1)}`, query);
}
