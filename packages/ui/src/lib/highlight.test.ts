import { describe, expect, it } from 'vitest';

import { highlightCode, isHighlightable } from './highlight.ts';

describe('syntax highlighting', () => {
  it('recognizes languages and aliases', () => {
    expect(isHighlightable('ts')).toBe(true);
    expect(isHighlightable('sql')).toBe(true);
    expect(isHighlightable('cobol')).toBe(false);
    expect(isHighlightable(null)).toBe(false);
  });

  it('separates keyword, text, number and comment', () => {
    const tokens = highlightCode('const total = 42; // sum', 'ts');
    expect(tokens).not.toBeNull();
    expect(tokens?.map((token) => token.text).join('')).toBe('const total = 42; // sum');
    expect(tokens?.find((token) => token.text === 'const')?.kind).toBe('keyword');
    expect(tokens?.find((token) => token.text === '42')?.kind).toBe('number');
    expect(tokens?.find((token) => token.kind === 'comment')?.text).toBe('// sum');
  });

  it('colors the strings of JSON and SQL', () => {
    expect(highlightCode('{"a": "b"}', 'json')?.some((token) => token.kind === 'string')).toBe(true);
    expect(highlightCode("SELECT 'x' FROM t", 'sql')?.some((token) => token.kind === 'keyword')).toBe(true);
  });

  it('returns null for an unknown language', () => {
    expect(highlightCode('abc', 'cobol')).toBeNull();
    expect(highlightCode('abc', null)).toBeNull();
  });
});
