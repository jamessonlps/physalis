import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { withoutBlockIds } from '../test-kit/blocks.ts';
import { blockIdProblems } from './block-ids.ts';
import {
  appendBlocks,
  appendValue,
  InvalidContentError,
  markdownAfterAppend,
  markdownToValue,
  mentionRef,
  projectDocument,
  readValue,
  SERIALIZER_VERSION,
  stateFromMarkdown,
  valueToMarkdown,
} from './projections.ts';
import { LIST_STYLES, NODE_KEYS, SCHEMA_PLUGINS, SHARED_TYPE } from './schema.ts';

const FULL = `# Title

## Section

Paragraph with **bold**, _italic_, \`code\` and [a link](https://example.test), about TASK-12 and DOC-3.

* one
* two
  * nested

1. first
2. second

* [ ] to do
* [x] done

> quote

\`\`\`ts
const a = 1;
\`\`\`

| A | B |
| - | - |
| 1 | 2 |
`;

function docOf(markdown: string): Y.Doc {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, stateFromMarkdown(markdown));
  return doc;
}

describe('[collab:projections] Markdown and blocks JSON projections', () => {
  it('[collab:projections] each node of the editor cut becomes the schema block and comes back to the same Markdown', () => {
    const value = markdownToValue(FULL);
    const types = value.map((block) => [block.type, block['listStyleType'] ?? null]);
    expect(types).toEqual([
      ['h1', null],
      ['h2', null],
      ['p', null],
      ['p', 'disc'],
      ['p', 'disc'],
      ['p', 'disc'],
      ['p', 'decimal'],
      ['p', 'decimal'],
      ['p', 'todo'],
      ['p', 'todo'],
      ['blockquote', null],
      ['code_block', null],
      ['table', null],
    ]);
    expect(value[5]).toMatchObject({ indent: 2 });
    expect(value[8]).toMatchObject({ checked: false });
    expect(value[9]).toMatchObject({ checked: true });
    expect(value[2]?.children).toContainEqual({ type: NODE_KEYS.link, url: 'https://example.test', children: [{ text: 'a link' }] });
    expect(value[2]?.children).toContainEqual({ text: 'bold', bold: true });
    expect(value[11]).toMatchObject({ type: NODE_KEYS.codeBlock, lang: 'ts', children: [{ type: NODE_KEYS.codeLine, children: [{ text: 'const a = 1;' }] }] });
    expect(JSON.stringify(value[12])).toContain('"type":"th"');
    expect(valueToMarkdown(value)).toBe(FULL);
    expect(valueToMarkdown(markdownToValue(valueToMarkdown(value)))).toBe(FULL);
    expect(LIST_STYLES).toEqual({ bulleted: 'disc', numbered: 'decimal', todo: 'todo' });
    expect(SCHEMA_PLUGINS).toHaveLength(7);
    expect(SERIALIZER_VERSION).toBe(2);
  });

  it('[collab:projections] the ref in the incoming Markdown stays text; a mention made in the editor comes out as the ref in plain text', () => {
    const value = markdownToValue('See TASK-12 and DOC-3.');
    expect(withoutBlockIds(value)).toEqual([{ type: 'p', children: [{ text: 'See TASK-12 and DOC-3.' }] }]);
    expect(typeof value[0]?.['id']).toBe('string');
    const withMention = [
      { type: NODE_KEYS.paragraph, children: [{ text: 'Ver ' }, { type: NODE_KEYS.mention, value: 'TASK-12', children: [{ text: '' }] }, { text: '' }] },
    ];
    expect(valueToMarkdown(withMention)).toBe('Ver TASK-12\n');
    expect(mentionRef({ value: 'DOC-3' })).toBe('DOC-3');
    expect(mentionRef({ value: 3 })).toBe('');
    expect(mentionRef({})).toBe('');
    expect(mentionRef(null)).toBe('');
    expect(mentionRef('TASK-1')).toBe('');
  });

  it('[collab:projections] the binary keeps the blocks in the content shared type, and both projections come out of it', () => {
    const doc = docOf(FULL);
    try {
      expect(doc.share.has(SHARED_TYPE)).toBe(true);
      const projection = projectDocument(doc);
      expect(projection.markdown).toBe(FULL);
      expect(withoutBlockIds(projection.blocks)).toEqual(withoutBlockIds(markdownToValue(FULL)));
      expect(blockIdProblems(projection.blocks)).toEqual([]);
      expect(readValue(doc)).toEqual(projection.blocks);
    } finally {
      doc.destroy();
    }
  });

  it('[collab:projections] materializing the projection gives a binary that reopens with the same text; empty Markdown gives an empty doc', () => {
    const reopened = new Y.Doc();
    const empty = docOf('');
    try {
      Y.applyUpdate(reopened, stateFromMarkdown('# Notes\n\nText of TASK-7.'));
      expect(projectDocument(reopened).markdown).toBe('# Notes\n\nText of TASK-7.\n');
      expect(projectDocument(empty)).toEqual({ markdown: '', blocks: [] });
    } finally {
      reopened.destroy();
      empty.destroy();
    }
  });

  it('[collab:projections] appending puts the blocks at the end; the size preview does not change the doc; Markdown without a block is refused', () => {
    const doc = docOf('First.');
    try {
      const blocks = appendBlocks('Second.');
      expect(markdownAfterAppend(doc, blocks)).toBe('First.\n\nSecond.\n');
      expect(projectDocument(doc).markdown).toBe('First.\n');
      appendValue(doc, blocks);
      expect(projectDocument(doc).markdown).toBe('First.\n\nSecond.\n');
      expect(() => appendBlocks('[ref]: https://example.test')).toThrow(InvalidContentError);
      expect(() => appendBlocks('\n\n')).toThrow('the Markdown has no block');
    } finally {
      doc.destroy();
    }
  });
});
