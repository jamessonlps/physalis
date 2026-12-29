import { describe, expect, it } from 'vitest';
import {
  parseSnippet,
  SNIPPET_ELLIPSIS,
  SNIPPET_ESCAPE_CHARS,
  SNIPPET_ESCAPED_CHARS,
  SNIPPET_MARKER_CHARS,
  SNIPPET_MAX_WORDS,
  SNIPPET_MIN_WORDS,
  SNIPPET_START,
  SNIPPET_STOP,
  SNIPPET_STRIPPED_CHARS,
  SNIPPET_TAIL_CHARS,
  SNIPPET_TAIL_PATTERN,
  SnippetFormatError,
  snippetHeadlineOptions,
  stripMarkdown,
  type RawSnippet,
} from './search-snippet.ts';

const S = SNIPPET_START;
const E = SNIPPET_STOP;

function raw(headline: string, extra: Partial<Omit<RawSnippet, 'headline'>> = {}): RawSnippet {
  return { headline, tail: '', cutStart: false, cutEnd: false, ...extra };
}

function failureOf(headline: string): unknown {
  try {
    parseSnippet(raw(headline));
  } catch (error) {
    return error;
  }
  throw new Error('should refuse');
}

describe('[core:search-excerpt] snippet parser', () => {
  it('[core:search-excerpt] builds the parts: what is between the delimiters is match, the rest is not', () => {
    expect(parseSnippet(raw(`Review a ${S}ACTION${E} from launch`))).toEqual([
      { text: 'Review a ', match: false },
      { text: 'ACTION', match: true },
      { text: ' from launch', match: false },
    ]);
  });

  it('[core:search-excerpt] a mark at the edge of the snippet and several occurrences, with no empty parts', () => {
    expect(parseSnippet(raw(`${S}café${E} with milk and ${S}café${E}`))).toEqual([
      { text: 'café', match: true },
      { text: ' with milk and ', match: false },
      { text: 'café', match: true },
    ]);
  });

  it('[core:search-excerpt] merges neighboring parts of the same kind', () => {
    expect(parseSnippet(raw(`one ${S}two${E}${S}three${E} four`))).toEqual([
      { text: 'one ', match: false },
      { text: 'twothree', match: true },
      { text: ' four', match: false },
    ]);
  });

  it('[core:search-excerpt] a snippet with no mark (ts_headline returned the start of the text) and empty text become null', () => {
    expect(parseSnippet(raw('Only the start of the description, without the term'))).toBeNull();
    expect(parseSnippet(raw(''))).toBeNull();
    expect(parseSnippet(raw(SNIPPET_MARKER_CHARS))).toBeNull();
  });

  it('[core:search-excerpt] ellipses at the cut edges, attached to the neighboring text and without creating marked parts', () => {
    expect(parseSnippet(raw(`middle ${S}term${E} middle`, { cutStart: true, cutEnd: true }))).toEqual([
      { text: `${SNIPPET_ELLIPSIS}middle `, match: false },
      { text: 'term', match: true },
      { text: ` middle${SNIPPET_ELLIPSIS}`, match: false },
    ]);
    expect(parseSnippet(raw(`${S}term${E}`, { cutStart: true, cutEnd: true }))).toEqual([
      { text: SNIPPET_ELLIPSIS, match: false },
      { text: 'term', match: true },
      { text: SNIPPET_ELLIPSIS, match: false },
    ]);
    expect(parseSnippet(raw(`a ${S}term${E}`, { cutEnd: true }))).toEqual([
      { text: 'a ', match: false },
      { text: 'term', match: true },
      { text: SNIPPET_ELLIPSIS, match: false },
    ]);
  });

  it('[core:search-excerpt] with no match there are no ellipses: it stays null even with a cut at the edges', () => {
    expect(parseSnippet(raw('start without term', { cutStart: true, cutEnd: true }))).toBeNull();
  });

  it('[core:search-excerpt] refuses malformed output: nested delimiter, unclosed, or closed without opening', () => {
    expect(failureOf(`a ${S}b ${S}c${E}${E}`)).toBeInstanceOf(SnippetFormatError);
    expect(failureOf(`a ${S}b without close`)).toBeInstanceOf(SnippetFormatError);
    expect(failureOf(`a ${E}b${S}`)).toBeInstanceOf(SnippetFormatError);
    expect(failureOf(E)).toBeInstanceOf(SnippetFormatError);
  });

  it('[core:search-excerpt] the refusal does not carry the snippet text', () => {
    const error = failureOf(`secret ${S}b ${S}c`);

    expect(error).toBeInstanceOf(Error);
    expect(error instanceof Error ? error.message : '').toBe('malformed search snippet');
    expect(JSON.stringify(error)).not.toContain('secret');
  });

  it('[core:search-excerpt] user text that looks like a marker does not become a match', () => {
    const lookalikes = ['<b>term</b>', '<mark>term</mark>', '**term**', '__term__', '[[term]]', '[term]', '"term"', '&lt;b&gt;', '\\u0001term\\u0002', 'U+0001termU+0002'];

    for (const text of lookalikes) expect(parseSnippet(raw(`before ${text} after`))).toBeNull();
    expect(parseSnippet(raw(`before <b>${S}term${E}</b> **after**`))).toEqual([
      { text: 'before ', match: false },
      { text: 'term', match: true },
      { text: ' after', match: false },
    ]);
  });

  it('[core:search-excerpt] the delimiters and the escape characters are distinct control characters that the description loses', () => {
    expect(SNIPPET_MARKER_CHARS).toBe(`${S}${E}`);
    expect(SNIPPET_STRIPPED_CHARS).toBe(SNIPPET_MARKER_CHARS + SNIPPET_ESCAPE_CHARS);
    expect(SNIPPET_STRIPPED_CHARS).toBe('\u0001\u0002\u0003\u0004');
    expect(SNIPPET_ESCAPED_CHARS).toBe('<&');
    expect(SNIPPET_ESCAPE_CHARS).toHaveLength(SNIPPET_ESCAPED_CHARS.length);
  });

  it('[core:search-excerpt] the ts_headline options limit the size and fix the delimiters', () => {
    expect(SNIPPET_MIN_WORDS).toBeLessThan(SNIPPET_MAX_WORDS);
    expect(snippetHeadlineOptions()).toBe(
      `StartSel="${S}", StopSel="${E}", MaxWords=${String(SNIPPET_MAX_WORDS)}, MinWords=${String(SNIPPET_MIN_WORDS)}, ShortWord=0, MaxFragments=1`,
    );
  });
});

describe('[core:excerpt-no-markdown] Markdown cleanup in the snippet', () => {
  it('[core:excerpt-no-markdown] titles, quotes and list markers come out, and the hashtag and the line\'s text stay', () => {
    expect(stripMarkdown('# Plan\ntext')).toBe('Plan\ntext');
    expect(stripMarkdown('### Plan ###')).toBe('Plan');
    expect(stripMarkdown('#hashtag and C# continue')).toBe('#hashtag and C# continue');
    expect(stripMarkdown('> quote\n> > nested')).toBe('quote\nnested');
    expect(stripMarkdown('- a\n* b\n+ c\n1. d\n2) e\n  - f')).toBe('a\nb\nc\nd\ne\nf');
    expect(stripMarkdown('- [ ] pending\n- [x] done\n- [X] another')).toBe('pending\ndone\nanother');
  });

  it('[core:excerpt-no-markdown] code fences and horizontal rules disappear entirely, and the code inside stays', () => {
    expect(stripMarkdown('before\n```ts\nconst a = 1;\n```\nafter')).toBe('before\nconst a = 1;\nafter');
    expect(stripMarkdown('before\n~~~\ncode\n~~~\nafter')).toBe('before\ncode\nafter');
    expect(stripMarkdown('above\n---\n* * *\n___\nbelow')).toBe('above\nbelow');
  });

  it('[core:excerpt-no-markdown] emphasis, inline code and strikethrough keep only the text, including nested ones', () => {
    expect(stripMarkdown('**bold** and *italic* and __strong__ and _soft_ and ~~struck~~ and `code`')).toBe('bold and italic and strong and soft and struck and code');
    expect(stripMarkdown('***everything together*** and **bold with *italic* inside**')).toBe('everything together and bold with italic inside');
    expect(stripMarkdown('**café** of the budget, façade and naïveté')).toBe('café of the budget, façade and naïveté');
  });

  it('[core:excerpt-no-markdown] links, images and references become their text, without the address', () => {
    expect(stripMarkdown('see [the plan](https://example.com/a_b?x=1) and ![diagram](img.png) and [guide][1]')).toBe('see the plan and diagram and guide');
    expect(stripMarkdown('[empty]() and ![](x.png)')).toBe('empty and');
  });

  it('[core:excerpt-no-markdown] what looks like Markdown but is not stays: snake_case, asterisk counts, addresses and unpaired text', () => {
    expect(stripMarkdown('use snake_case_here and 2 * 3 * 4')).toBe('use snake_case_here and 2 * 3 * 4');
    expect(stripMarkdown('https://example.com/a_b_c and file_final_v2.txt')).toBe('https://example.com/a_b_c and file_final_v2.txt');
    expect(stripMarkdown('a * loose and a _ loose in the middle')).toBe('a * loose and a _ loose in the middle');
    expect(stripMarkdown('Line 1\n\n  Line 3 with\ttab')).toBe('Line 1\n\n  Line 3 with\ttab');
  });

  it('[core:excerpt-no-markdown] emphasis left unpaired by the snippet cut comes out: loose pairs anywhere, and * _ backticks only at the edges', () => {
    expect(stripMarkdown('end** of the text and more~~')).toBe('end of the text and more');
    expect(stripMarkdown('_start of the passage and end of the passage_.')).toBe('start of the passage and end of the passage.');
    expect(stripMarkdown('*script* end*')).toBe('script end');
    expect(stripMarkdown('text`')).toBe('text');
  });

  it('[core:excerpt-no-markdown] the marked term is not lost: the Markdown around it comes out and the match stays, with accent and uppercase', () => {
    expect(parseSnippet(raw(`**the ${S}Script${E} of ${S}CAFÉ${E}** final`))).toEqual([
      { text: 'the ', match: false },
      { text: 'Script', match: true },
      { text: ' of ', match: false },
      { text: 'CAFÉ', match: true },
      { text: ' final', match: false },
    ]);
    expect(parseSnippet(raw(`## **${S}Plan${E}** of [${S}résumé${E}](http://x)`))).toEqual([
      { text: 'Plan', match: true },
      { text: ' of ', match: false },
      { text: 'résumé', match: true },
    ]);
    expect(parseSnippet(raw(`- [ ] review the ${S}contract${E}\n- [x] send`))).toEqual([
      { text: 'review the ', match: false },
      { text: 'contract', match: true },
      { text: '\nsend', match: false },
    ]);
  });

  it('[core:excerpt-no-markdown] a term only inside the link address disappears with the address: no match, the snippet is null', () => {
    expect(parseSnippet(raw(`see [here](http://x/${S}term${E})`))).toBeNull();
  });

  it('[core:excerpt-no-markdown] the final punctuation the original text has right after the snippet stays, before the ellipsis', () => {
    expect(parseSnippet(raw(`a ${S}term${E}`, { tail: '.' }))).toEqual([
      { text: 'a ', match: false },
      { text: 'term', match: true },
      { text: '.', match: false },
    ]);
    expect(parseSnippet(raw(`a ${S}term${E}`, { tail: '?!', cutEnd: true }))).toEqual([
      { text: 'a ', match: false },
      { text: 'term', match: true },
      { text: `?!${SNIPPET_ELLIPSIS}`, match: false },
    ]);
    expect(parseSnippet(raw(`(a ${S}term${E}`, { tail: '),' }))).toEqual([
      { text: '(a ', match: false },
      { text: 'term', match: true },
      { text: '),', match: false },
    ]);
  });

  it('[core:excerpt-no-markdown] emphasis that closes right after the term comes out together with the opening, and the punctuation after it stays', () => {
    expect(parseSnippet(raw(`**the ${S}term${E}`, { tail: '**.' }))).toEqual([
      { text: 'the ', match: false },
      { text: 'term', match: true },
      { text: '.', match: false },
    ]);
    expect(parseSnippet(raw(`${S}term${E}`, { tail: '_.' }))).toEqual([
      { text: 'term', match: true },
      { text: '.', match: false },
    ]);
  });

  it('[core:excerpt-no-markdown] punctuation ending in an ellipsis does not get another one, and without a cut there is no ellipsis', () => {
    expect(parseSnippet(raw(`a ${S}term${E}`, { tail: '…', cutEnd: true }))).toEqual([
      { text: 'a ', match: false },
      { text: 'term', match: true },
      { text: '…', match: false },
    ]);
    expect(parseSnippet(raw(`a ${S}term${E}`, { tail: '.', cutStart: true }))).toEqual([
      { text: `${SNIPPET_ELLIPSIS}a `, match: false },
      { text: 'term', match: true },
      { text: '.', match: false },
    ]);
  });

  it('[core:excerpt-no-markdown] what SQL takes for the tail is only punctuation, closing marks and emphasis stuck to the snippet', () => {
    expect(SNIPPET_TAIL_CHARS).toBe('.,;:!?…)"\'”’»*_~`');
    expect(SNIPPET_TAIL_PATTERN).toBe(`^[]${SNIPPET_TAIL_CHARS}]+`);
    const tail = new RegExp(`^[\\]${SNIPPET_TAIL_CHARS}]+`);
    expect(tail.exec('.) and more')?.[0]).toBe('.)');
    expect(tail.exec('] end')?.[0]).toBe(']');
    expect(tail.exec(' space before.')).toBeNull();
    expect(tail.exec('word')).toBeNull();
  });

  it('[core:excerpt-no-markdown] malformed output stays refused after the cleanup', () => {
    expect(failureOf(`**a ${S}b ${S}c${E}${E}**`)).toBeInstanceOf(SnippetFormatError);
  });
});

describe('[core:excerpt-markdown-truncated] Markdown and HTML that the snippet cut splits in half', () => {
  function cleaned(text: string, extra: Partial<Omit<RawSnippet, 'headline'>> = {}): { text: string; matches: string[] } | null {
    const parts = parseSnippet(raw(text, extra));
    if (parts === null) return null;
    return { text: parts.map((part) => part.text).join(''), matches: parts.filter((part) => part.match).map((part) => part.text) };
  }

  it('[core:excerpt-markdown-truncated] a link or image cut at the start of the snippet loses the end of its address and keeps the text', () => {
    expect(stripMarkdown('text](https://x.com) rest')).toBe('text rest');
    expect(stripMarkdown('alt](img.png) and more')).toBe('alt and more');
    expect(stripMarkdown('text](https://x.co')).toBe('text');
    expect(cleaned(`o ${S}Term${E}](https://x.com/a_b) rest`)).toEqual({ text: 'o Term rest', matches: ['Term'] });
  });

  it('[core:excerpt-markdown-truncated] a link or image cut at the end of the snippet loses the start of its address and keeps the text', () => {
    expect(stripMarkdown('see [text](https://exa')).toBe('see text');
    expect(stripMarkdown('see [text](')).toBe('see text');
    expect(stripMarkdown('see [text')).toBe('see text');
    expect(stripMarkdown('![alt](https://x')).toBe('alt');
    expect(stripMarkdown('see ![alt')).toBe('see alt');
    expect(cleaned(`see [${S}Café${E}](https://exa`)).toEqual({ text: 'see Café', matches: ['Café'] });
  });

  it('[core:excerpt-markdown-truncated] a loose bracket only comes out when there is no closing one after it on the line: "[[term]]", [1] and "[term]" stay', () => {
    expect(stripMarkdown('see [[term]] and [1] and [term] here')).toBe('see [[term]] and [1] and [term] here');
    expect(stripMarkdown('line [without closing\nanother [with closing]')).toBe('line without closing\nanother [with closing]');
    expect(cleaned(`before [[${S}term${E}]] after`)).toEqual({ text: 'before [[term]] after', matches: ['term'] });
  });

  it('[core:excerpt-markdown-truncated] every leftover backtick after the pairs comes out, not only the ones at the edges', () => {
    expect(stripMarkdown('use `a` and `b` and c` in the middle')).toBe('use a and b and c in the middle');
    expect(stripMarkdown('start`middle` and `end')).toBe('startmiddle and end');
    expect(cleaned(`a \`${S}term${E}\` and other \`cut`)).toEqual({ text: 'a term and other cut', matches: ['term'] });
  });

  it('[core:excerpt-markdown-truncated] table: the separator line disappears and in the others the bars become spaces, with the spaces compacted', () => {
    expect(stripMarkdown('| Name | Value |\n|---|:--:|\n| a | 10 |')).toBe('Name Value\na 10');
    expect(stripMarkdown('| :-- | --: |\n text after')).toBe('text after');
    expect(stripMarkdown('b | c | d\nend')).toBe('b c d\nend');
    expect(stripMarkdown('one | only bar stays')).toBe('one | only bar stays');
    expect(cleaned(`| Item | ${S}Term${E} |\n|---|---|`)).toEqual({ text: 'Item Term', matches: ['Term'] });
  });

  it('[core:excerpt-markdown-truncated] a complete known HTML tag is removed and the text stays', () => {
    expect(stripMarkdown('<p>one <strong>two</strong><br/> three <a href="https://x.com/a?b=1&c=2">link</a></p>')).toBe('one two three link');
    expect(stripMarkdown('<H1>x</H1> <img src="a.png" alt="photo"> <details><summary>s</summary></details>')).toBe('x  s');
    expect(cleaned(`before <b>${S}term${E}</b> after`)).toEqual({ text: 'before term after', matches: ['term'] });
  });

  it('[core:excerpt-markdown-truncated] an open tag at the end of the snippet and an HTML comment (complete or without an end) come out', () => {
    expect(stripMarkdown('end of the passage <span clas')).toBe('end of the passage');
    expect(stripMarkdown('end of the passage <a href="https://x')).toBe('end of the passage');
    expect(stripMarkdown('end <br')).toBe('end');
    expect(stripMarkdown('a <!-- note\nlong --> b')).toBe('a  b');
    expect(stripMarkdown('a <!-- without end')).toBe('a');
    expect(cleaned(`one ${S}term${E} <span clas`)).toEqual({ text: 'one term', matches: ['term'] });
  });

  it('[core:excerpt-markdown-truncated] what looks like a tag but is not stays intact: "a<b then", 2 < 3 and 5 > 4, x <y and i<n', () => {
    for (const text of ['a<b then', '2 < 3 and 5 > 4', 'x <y', 'i<n']) expect(stripMarkdown(text)).toBe(text);
    expect(cleaned(`if a<b then ${S}term${E}`)).toEqual({ text: 'if a<b then term', matches: ['term'] });
  });

  it('[core:excerpt-markdown-truncated] an indent of 4 spaces or a tab at the start of the line comes out; 2 spaces and a tab in the middle stay', () => {
    expect(stripMarkdown('    indented code\n\ttab indented\n  two spaces\nwith\ttab in the middle')).toBe('indented code\ntab indented\n  two spaces\nwith\ttab in the middle');
    expect(cleaned(`    ${S}term${E} in the indent`)).toEqual({ text: 'term in the indent', matches: ['term'] });
  });

  it('[core:excerpt-markdown-truncated] a term only inside the link or tag address disappears with them: the snippet is null, with no error', () => {
    expect(cleaned(`see [here](http://x/${S}term${E}) end`)).toBeNull();
    expect(cleaned(`here](http://x/${S}term${E}) end`)).toBeNull();
    expect(cleaned(`a <a href="http://x/${S}term${E}">link</a> two`)).toBeNull();
    expect(cleaned(`a <span class="${S}term${E}`)).toBeNull();
    expect(cleaned(`a <!-- ${S}term${E} --> two`)).toBeNull();
    expect(cleaned(`a <!-- ${S}term${E}`)).toBeNull();
  });
});
