import { LINK_TARGETS_MAX } from '@physalis/contracts';
import { createHash } from 'node:crypto';

export const LINK_GENERATION = 1;
export const LINK_TRANSFORM_VERSION = 'link-v1';

export interface ExtractedReferences {
  readonly refs: readonly string[];
  readonly wikilinks: readonly string[];
}

const REF_BODY = '(?:TASK|DOC)-[1-9][0-9]*';
const REF_EXACT = new RegExp(`^${REF_BODY}$`);
const REF_IN_TEXT = new RegExp(`(?<![\\p{L}\\p{N}_])${REF_BODY}(?![\\p{L}\\p{N}_])`, 'gu');
const WIKILINK = /\[\[[^[\]\n]+\]\]/g;
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;
const INLINE_CODE = /(?<!`)(`+)(?!`)(?:(?!\n[ \t]*\n)[\s\S])*?(?<!`)\1(?!`)/g;

function blankFencedBlocks(markdown: string): string {
  const kept: string[] = [];
  let fence: { readonly char: string; readonly size: number } | null = null;
  for (const line of markdown.split('\n')) {
    if (fence === null) {
      const marker = FENCE_OPEN.exec(line)?.[1];
      if (marker === undefined) {
        kept.push(line);
        continue;
      }
      fence = { char: marker.charAt(0), size: marker.length };
    } else if (new RegExp(`^ {0,3}${fence.char}{${String(fence.size)},}[ \\t]*$`).test(line)) {
      fence = null;
    }
    kept.push(' '.repeat(line.length));
  }
  return kept.join('\n');
}

function blank(text: string): string {
  return text.replace(/[^\n]/g, ' ');
}

function withoutCode(markdown: string): string {
  return blankFencedBlocks(markdown).replace(INLINE_CODE, (match) => blank(match));
}

function withoutAliasAndSection(inner: string): string {
  return inner.replace(/[|#][\s\S]*$/, '');
}

export function wikilinkKey(inner: string): string {
  return withoutAliasAndSection(inner).normalize('NFC').trim().toLowerCase();
}

function wikilinkRef(inner: string): string | null {
  const target = withoutAliasAndSection(inner).trim();
  return REF_EXACT.test(target) ? target : null;
}

interface Found {
  readonly at: number;
  readonly kind: 'ref' | 'wikilink';
  readonly value: string;
}

export function extractReferences(markdown: string): ExtractedReferences {
  const text = withoutCode(markdown);
  const found: Found[] = [];
  for (const match of text.matchAll(WIKILINK)) {
    const inner = match[0].slice(2, -2);
    const ref = wikilinkRef(inner);
    if (ref !== null) found.push({ at: match.index, kind: 'ref', value: ref });
    else {
      const key = wikilinkKey(inner);
      if (key !== '') found.push({ at: match.index, kind: 'wikilink', value: key });
    }
  }
  const outsideWikilinks = text.replace(WIKILINK, (match) => blank(match));
  for (const match of outsideWikilinks.matchAll(REF_IN_TEXT)) found.push({ at: match.index, kind: 'ref', value: match[0] });
  found.sort((a, b) => a.at - b.at);

  const refs = new Set<string>();
  const wikilinks = new Set<string>();
  let count = 0;
  for (const item of found) {
    const seen = item.kind === 'ref' ? refs : wikilinks;
    if (seen.has(item.value)) continue;
    if (count >= LINK_TARGETS_MAX) break;
    seen.add(item.value);
    count += 1;
  }
  return { refs: [...refs], wikilinks: [...wikilinks] };
}

export interface LinkChanges {
  readonly insert: readonly string[];
  readonly remove: readonly string[];
}

export function planLinkChanges(current: readonly string[], desired: readonly string[]): LinkChanges {
  const now = new Set(current);
  const wanted = new Set(desired);
  return { insert: [...wanted].filter((id) => !now.has(id)), remove: [...now].filter((id) => !wanted.has(id)) };
}

export interface LinkSource {
  readonly kind: 'task' | 'doc';
  readonly bodyMd: string;
  readonly comments: readonly { readonly id: string; readonly bodyMd: string }[];
}

export function linkSourceTexts(source: LinkSource): string[] {
  return [source.bodyMd, ...(source.kind === 'task' ? source.comments.map((comment) => comment.bodyMd) : [])];
}

export function extractSourceReferences(source: LinkSource): ExtractedReferences {
  const refs = new Set<string>();
  const wikilinks = new Set<string>();
  for (const text of linkSourceTexts(source)) {
    const found = extractReferences(text);
    for (const ref of found.refs) if (refs.size + wikilinks.size < LINK_TARGETS_MAX) refs.add(ref);
    for (const key of found.wikilinks) if (refs.size + wikilinks.size < LINK_TARGETS_MAX) wikilinks.add(key);
  }
  return { refs: [...refs], wikilinks: [...wikilinks] };
}

export function linkInputsHash(source: LinkSource): string {
  const canonical = JSON.stringify({
    version: LINK_TRANSFORM_VERSION,
    kind: source.kind,
    body: source.bodyMd.normalize('NFC'),
    comments: source.kind === 'task' ? source.comments.map((comment) => [comment.id, comment.bodyMd.normalize('NFC')]) : [],
  });
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}
