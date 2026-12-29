import type { SnippetPart } from '@physalis/contracts';

export const SNIPPET_START = '\u0001';
export const SNIPPET_STOP = '\u0002';
export const SNIPPET_MARKER_CHARS = SNIPPET_START + SNIPPET_STOP;
export const SNIPPET_MARKED_PATTERN = `^.*${SNIPPET_START}.*$`;

export const SNIPPET_ESCAPED_CHARS = '<&';
export const SNIPPET_ESCAPE_CHARS = '\u0003\u0004';
export const SNIPPET_STRIPPED_CHARS = SNIPPET_MARKER_CHARS + SNIPPET_ESCAPE_CHARS;

export const SNIPPET_MAX_WORDS = 30;
export const SNIPPET_MIN_WORDS = 15;

export const SNIPPET_ELLIPSIS = '…';

export function snippetHeadlineOptions(): string {
  return [
    `StartSel="${SNIPPET_START}"`,
    `StopSel="${SNIPPET_STOP}"`,
    `MaxWords=${String(SNIPPET_MAX_WORDS)}`,
    `MinWords=${String(SNIPPET_MIN_WORDS)}`,
    'ShortWord=0',
    'MaxFragments=1',
  ].join(', ');
}

export interface RawSnippet {
  readonly headline: string;
  readonly tail: string;
  readonly cutStart: boolean;
  readonly cutEnd: boolean;
}

export class SnippetFormatError extends Error {
  constructor() {
    super('malformed search snippet');
    this.name = 'SnippetFormatError';
  }
}

export const SNIPPET_TAIL_CHARS = '.,;:!?…)"\'”’»*_~`';

export const SNIPPET_TAIL_PATTERN = `^[]${SNIPPET_TAIL_CHARS}]+`;

const NOT_WORD = String.raw`(?<![\p{L}\p{N}_])`;
const NOT_WORD_AFTER = String.raw`(?![\p{L}\p{N}_])`;

const HTML_TAG_NAMES =
  'a|b|blockquote|br|code|del|details|div|em|h[1-6]|hr|i|img|kbd|li|mark|ol|p|pre|s|small|span|strong|sub|summary|sup|table|tbody|td|th|thead|tr|u|ul';

const HTML_TAG_OPEN = String.raw`(?:<\/|(?<![\p{L}\p{N}])<)(?:${HTML_TAG_NAMES})(?![\p{L}\p{N}])`;

const HTML_TAG = new RegExp(`${HTML_TAG_OPEN}[^<>\\n]*>`, 'giu');

const HTML_TAG_CUT = new RegExp(`${HTML_TAG_OPEN}[^<>\\n]*$`, 'iu');

const HTML_COMMENT = /<!--[\s\S]*?(?:-->|$)/gu;

const TABLE_SEPARATOR = /^[\s|:-]*-[\s|:-]*$/u;

function isTableLine(line: string): boolean {
  return /^\s*\|/u.test(line) || (line.match(/\|/gu)?.length ?? 0) >= 2;
}

function stripLine(line: string): string | null {
  if (/^\s*(```|~~~)/u.test(line)) return null;
  if (/^\s*([-*_])(\s*\1){2,}\s*$/u.test(line)) return null;
  if (isTableLine(line)) {
    if (TABLE_SEPARATOR.test(line)) return null;
    return line.replace(/\|/gu, ' ').replace(/ {2,}/gu, ' ').trim();
  }
  return line
    .replace(/^\s*(>\s?)+/u, '')
    .replace(/^\s{0,3}#{1,6}\s+/u, '')
    .replace(/\s+#+\s*$/u, '')
    .replace(/^\s*([-*+]|\d{1,9}[.)])\s+/u, '')
    .replace(/^\[[ xX]\]\s+/u, '')
    .replace(/^(?:\t| {4})[ \t]*/u, '');
}

export function stripMarkdown(text: string): string {
  const lines = text
    .replace(HTML_COMMENT, '')
    .replace(HTML_TAG, '')
    .replace(HTML_TAG_CUT, '')
    .split('\n')
    .map(stripLine)
    .filter((line): line is string => line !== null);
  return lines
    .join('\n')
    .replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/gu, '$1')
    .replace(/\[([^\]\n]+)\]\[[^\]\n]*\]/gu, '$1')
    .replace(/!?\[([^\]\n]*)\]\([^)\n]*$/u, '$1')
    .replace(/\]\([^)\n]*(?:\)|$)/gu, '')
    .replace(/!?\[(?![^\n]*\])/gu, '')
    .replace(/`([^`\n]+)`/gu, '$1')
    .replace(/\*\*(?=\S)([^\n]+?)(?<=\S)\*\*/gu, '$1')
    .replace(new RegExp(`${NOT_WORD}__(?=\\S)([^\\n]+?)(?<=\\S)__${NOT_WORD_AFTER}`, 'gu'), '$1')
    .replace(/~~(?=\S)([^\n]+?)(?<=\S)~~/gu, '$1')
    .replace(/\*(?=[^\s*])([^\n*]+?)(?<=[^\s*])\*/gu, '$1')
    .replace(new RegExp(`${NOT_WORD}_(?=[^\\s_])([^\\n_]+?)(?<=[^\\s_])_${NOT_WORD_AFTER}`, 'gu'), '$1')
    .replace(/\*\*|~~|`/gu, '')
    .replace(/^[*_]+/u, '')
    .replace(/[*_]+(?=[.,;:!?…)"'”’»]*$)/u, '')
    .trim();
}

function push(parts: SnippetPart[], text: string, match: boolean): void {
  if (text === '') return;
  const last = parts.at(-1);
  if (last !== undefined && last.match === match) parts[parts.length - 1] = { text: last.text + text, match };
  else parts.push({ text, match });
}

export function parseSnippet(raw: RawSnippet): SnippetPart[] | null {
  const parts: SnippetPart[] = [];
  let inside = false;
  let text = '';
  for (const char of stripMarkdown(raw.headline + raw.tail)) {
    if (char === SNIPPET_START) {
      if (inside) throw new SnippetFormatError();
      push(parts, text, false);
      text = '';
      inside = true;
    } else if (char === SNIPPET_STOP) {
      if (!inside) throw new SnippetFormatError();
      push(parts, text, true);
      text = '';
      inside = false;
    } else {
      text += char;
    }
  }
  if (inside) throw new SnippetFormatError();
  push(parts, text, false);
  if (!parts.some((part) => part.match)) return null;
  const withEdges: SnippetPart[] = [];
  if (raw.cutStart) push(withEdges, SNIPPET_ELLIPSIS, false);
  for (const part of parts) push(withEdges, part.text, part.match);
  if (raw.cutEnd && !text.endsWith(SNIPPET_ELLIPSIS)) push(withEdges, SNIPPET_ELLIPSIS, false);
  return withEdges;
}
