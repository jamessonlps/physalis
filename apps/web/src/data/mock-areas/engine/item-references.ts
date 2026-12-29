import { LINK_TARGETS_MAX } from '@physalis/contracts';

export interface CitedTargets {
  refs: string[];
  wikilinks: string[];
}

const REF_BODY = '(?:TASK|DOC)-[1-9][0-9]*';
const REF_EXACT = new RegExp(`^${REF_BODY}$`);
const REF_IN_TEXT = new RegExp(`(?<![\\p{L}\\p{N}_])${REF_BODY}(?![\\p{L}\\p{N}_])`, 'gu');
const WIKILINK = /\[\[[^[\]\n]+\]\]/g;
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;
const INLINE_CODE = /(?<!`)(`+)(?!`)(?:(?!\n[ \t]*\n)[\s\S])*?(?<!`)\1(?!`)/g;

function blank(text: string): string {
  return text.replace(/[^\n]/g, ' ');
}

function blankFencedBlocks(markdown: string): string {
  const kept: string[] = [];
  let fence: { char: string; size: number } | null = null;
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

function withoutAliasAndSection(inner: string): string {
  return inner.replace(/[|#][\s\S]*$/, '');
}

export function wikilinkKey(inner: string): string {
  return withoutAliasAndSection(inner).normalize('NFC').trim().toLowerCase();
}

export function citedTargets(markdown: string): CitedTargets {
  const text = blankFencedBlocks(markdown).replace(INLINE_CODE, (match) => blank(match));
  const found: { at: number; kind: 'ref' | 'wikilink'; value: string }[] = [];
  for (const match of text.matchAll(WIKILINK)) {
    const inner = match[0].slice(2, -2);
    const target = withoutAliasAndSection(inner).trim();
    if (REF_EXACT.test(target)) found.push({ at: match.index, kind: 'ref', value: target });
    else {
      const key = wikilinkKey(inner);
      if (key !== '') found.push({ at: match.index, kind: 'wikilink', value: key });
    }
  }
  const outside = text.replace(WIKILINK, (match) => blank(match));
  for (const match of outside.matchAll(REF_IN_TEXT)) found.push({ at: match.index, kind: 'ref', value: match[0] });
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
