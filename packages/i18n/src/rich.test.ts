import { describe, expect, test } from 'vitest';

import { parseRich } from './rich.ts';

const text = (value: string) => ({ kind: 'text', text: value });

describe('marks of a message', () => {
  test('pairs, nesting and marks with no content', () => {
    expect(parseRich('a <muted>b <strong>c</strong></muted> <ref/>.')).toEqual([
      text('a '),
      { kind: 'mark', name: 'muted', children: [text('b '), { kind: 'mark', name: 'strong', children: [text('c')] }] },
      text(' '),
      { kind: 'mark', name: 'ref', children: [] },
      text('.'),
    ]);
  });

  test('what is not a well-formed mark stays as text', () => {
    expect(parseRich('2 < 3 > 1')).toEqual([text('2 < 3 > 1')]);
    expect(parseRich('a </b> c')).toEqual([text('a </b> c')]);
    expect(parseRich('</b/> <a href="x">')).toEqual([text('</b/> <a href="x">')]);
    expect(parseRich('<a>x</b>')).toEqual([text('<a>x</b>')]);
    expect(parseRich('<a>1 <ref/> <b>2')).toEqual([text('<a>1 '), { kind: 'mark', name: 'ref', children: [] }, text(' <b>2')]);
    expect(parseRich('')).toEqual([]);
  });
});
