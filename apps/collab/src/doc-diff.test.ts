import { DOC_MAX_BYTES } from '@physalis/contracts';
import type { Value } from 'platejs';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { blockIdProblems } from './block-ids.ts';
import { editBlocks, markdownAfterReplace, replaceValue, resolveDocEditMarkdown, restoreMentions } from './doc-diff.ts';
import { appendValue, InvalidContentError, projectDocument, readValue } from './projections.ts';

describe('[collab:doc-diff] resolveDocEditMarkdown and editBlocks', () => {
  it('[collab:doc-diff] resolves targeted edits with canonical Plate fallback and handles full replacement or invalid/too_big errors', () => {
    const liveMd = '* First item with _emphasis_\n* Second item\n';
    expect(
      resolveDocEditMarkdown(liveMd, {
        mode: 'replace_text',
        edits: [{ oldText: '* Second item', newText: '* Second item edited', replaceAll: false }],
      }),
    ).toEqual({ ok: true, markdown: '* First item with _emphasis_\n* Second item edited\n' });

    expect(
      resolveDocEditMarkdown(liveMd, {
        mode: 'replace_text',
        edits: [{ oldText: '- First item with *emphasis*', newText: '- First item corrected', replaceAll: false }],
      }),
    ).toEqual({ ok: true, markdown: '- First item corrected\n* Second item\n' });

    expect(
      resolveDocEditMarkdown(liveMd, {
        mode: 'replace_text',
        edits: [{ oldText: '[def]: https://example.com', newText: 'x', replaceAll: false }],
      }),
    ).toEqual({ ok: false, code: 'text_not_found', editIndex: 0 });
    expect(
      resolveDocEditMarkdown(liveMd, {
        mode: 'replace_text',
        edits: [{ oldText: 'absent', newText: 'x', replaceAll: false }],
      }),
    ).toEqual({ ok: false, code: 'text_not_found', editIndex: 0 });
    expect(
      resolveDocEditMarkdown('one and one', {
        mode: 'replace_text',
        edits: [{ oldText: 'one', newText: 'two', replaceAll: false }],
      }),
    ).toEqual({ ok: false, code: 'ambiguous_match', editIndex: 0 });
    expect(
      resolveDocEditMarkdown(`y${'x'.repeat(DOC_MAX_BYTES - 2)}`, {
        mode: 'replace_text',
        edits: [{ oldText: 'y', newText: 'abcd', replaceAll: false }],
      }),
    ).toEqual({ ok: false, code: 'too_big', editIndex: 0 });

    expect(resolveDocEditMarkdown(liveMd, { mode: 'replace_doc', contentMd: '# Clean' })).toEqual({ ok: true, markdown: '# Clean' });
    expect(resolveDocEditMarkdown(liveMd, { mode: 'replace_doc', contentMd: 'a'.repeat(DOC_MAX_BYTES + 1) })).toEqual({ ok: false, code: 'too_big' });

    expect(editBlocks('')).toEqual([]);
    expect(editBlocks('   \n ')).toEqual([]);
    expect(editBlocks('# Ok').length).toBe(1);
    expect(() => editBlocks('[ref]: https://example.test')).toThrow(InvalidContentError);
  });

  it('[collab:doc-diff] replaceValue performs minimal block diff preserving untouched block IDs, @mention nodes, LCS middle hunks, and clearing', () => {
    const doc = new Y.Doc();
    const initial: Value = [
      { type: 'h1', id: 'sec1-h', children: [{ text: 'Section 1' }] },
      { type: 'p', id: 'sec1-old', children: [{ text: 'Old sentence in section 1.' }] },
      { type: 'p', id: 'sec1-del', children: [{ text: 'Passage to remove.' }] },
      { type: 'h1', id: 'sec2-h', children: [{ text: 'Section 2' }] },
      { type: 'p', id: 'sec2-mention', children: [{ text: 'See ' }, { type: 'mention', value: 'TASK-12', children: [{ text: '' }] }, { text: ' here.' }] },
    ];
    appendValue(doc, initial);

    const nextValue = editBlocks('# Section 1\n\nNew sentence in section 1.\n\n# Section 2\n\nSee TASK-12 here.');
    replaceValue(doc, nextValue);

    const after = readValue(doc);
    expect(blockIdProblems(after)).toEqual([]);
    expect(after[0]?.['id']).toBe('sec1-h');
    expect(after[1]?.['id']).not.toBe('sec1-old');
    expect(after[2]?.['id']).toBe('sec2-h');
    expect(after[3]?.['id']).toBe('sec2-mention');
    expect(JSON.stringify(after[3])).toContain('"type":"mention"');
    expect(projectDocument(doc).markdown).toBe('# Section 1\n\nNew sentence in section 1.\n\n# Section 2\n\nSee TASK-12 here.\n');

    const idsBeforeNoop = after.map((b) => b['id']);
    replaceValue(doc, readValue(doc));
    expect(readValue(doc).map((b) => b['id'])).toEqual(idsBeforeNoop);

    const middleEdited = editBlocks('# Section 1\n\nNew sentence in section 1.\n\nInserted block.\n\n# Section 2\n\nParagraph extra.\n\nSee TASK-12 here.');
    replaceValue(doc, middleEdited);
    const twoAnchors = editBlocks('# Section 1\n\nChanged before.\n\nInserted block.\n\n# Section 2\n\nChanged after.\n\nSee TASK-12 here.');
    replaceValue(doc, twoAnchors);
    const afterMiddle = readValue(doc);
    expect(afterMiddle.find((b) => b['id'] === 'sec2-h')).toBeDefined();
    expect(afterMiddle.find((b) => b['id'] === 'sec2-mention')).toBeDefined();
    expect(blockIdProblems(afterMiddle)).toEqual([]);

    expect(markdownAfterReplace(doc, [])).toBe('');
    expect(readValue(doc).length).toBeGreaterThan(0);

    replaceValue(doc, []);
    expect(readValue(doc)).toEqual([]);
    expect(projectDocument(doc).markdown).toBe('');
  });

  it('[collab:doc-diff] falls back to single hunk replacement when middle slice exceeds LCS cell limit', () => {
    const doc = new Y.Doc();
    const oldLines = Array.from({ length: 505 }, (_, i) => `Old line ${String(i)}`).join('\n\n');
    const newLines = Array.from({ length: 505 }, (_, i) => `New line ${String(i)}`).join('\n\n');
    appendValue(doc, editBlocks(oldLines));
    replaceValue(doc, editBlocks(newLines));
    const result = readValue(doc);
    expect(result).toHaveLength(505);
    expect(blockIdProblems(result)).toEqual([]);
  }, 30_000);
});

function mention(ref: string) {
  return { type: 'mention', value: ref, children: [{ text: '' }] };
}

function textOf(block: Value[number] | undefined): string {
  if (block === undefined) return '';
  return block.children.map((child) => ('text' in child ? String(child.text) : `@${String(child['value'])}`)).join('');
}

describe('[collab:doc-diff] lists as the browser stores them and mentions in changed blocks', () => {
  it('[collab:doc-diff] an edit elsewhere keeps ordered and task list items the browser normalized, with their id and mentions', () => {
    const doc = new Y.Doc();
    appendValue(doc, [
      { type: 'p', id: 'ol-1', indent: 1, listStyleType: 'decimal', children: [{ text: 'Ver ' }, mention('TASK-7'), { text: '' }] },
      { type: 'p', id: 'ol-2', indent: 1, listStyleType: 'decimal', listStart: 2, children: [{ text: 'Another' }] },
      { type: 'p', id: 'todo-1', indent: 1, listStyleType: 'todo', checked: false, children: [{ text: 'To do' }] },
      { type: 'p', id: 'todo-2', indent: 1, listStyleType: 'todo', checked: true, listStart: 2, children: [{ text: 'Done' }] },
      { type: 'p', id: 'target', children: [{ text: 'The old sentence.' }] },
    ]);
    const live = projectDocument(doc).markdown;
    const resolved = resolveDocEditMarkdown(live, { mode: 'replace_text', edits: [{ oldText: 'The old sentence.', newText: 'The new sentence.', replaceAll: false }] });
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    replaceValue(doc, editBlocks(resolved.markdown));

    const after = readValue(doc);
    expect(after.map((block) => block['id'])).toEqual(['ol-1', 'ol-2', 'todo-1', 'todo-2', expect.any(String)]);
    expect(after[4]?.['id']).not.toBe('target');
    expect(textOf(after[0])).toBe('Ver @TASK-7');
    expect(textOf(after[4])).toBe('The new sentence.');
  });

  it('[collab:doc-diff] a changed block gets back the mentions whose refs it still has, and loses the ones the edit took out', () => {
    const doc = new Y.Doc();
    appendValue(doc, [
      { type: 'p', id: 'm', children: [{ text: 'See ' }, mention('TASK-12'), { text: ' and ' }, mention('DOC-3'), { text: ' now.' }] },
      { type: 'p', id: 'n', children: [mention('TASK-9'), { text: ' at the end.' }] },
    ]);
    const live = projectDocument(doc).markdown;
    expect(live).toBe('See TASK-12 and DOC-3 now.\n\nTASK-9 at the end.\n');
    const resolved = resolveDocEditMarkdown(live, {
      mode: 'replace_text',
      edits: [
        { oldText: 'and DOC-3 now', newText: 'after', replaceAll: false },
        { oldText: 'at the end.', newText: 'closes TASK-9', replaceAll: false },
      ],
    });
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    replaceValue(doc, editBlocks(resolved.markdown));

    const after = readValue(doc);
    expect(textOf(after[0])).toBe('See @TASK-12 after.');
    expect(textOf(after[1])).toBe('@TASK-9 closes TASK-9');
    expect(blockIdProblems(after)).toEqual([]);
    expect(projectDocument(doc).markdown).toBe('See TASK-12 after.\n\nTASK-9 closes TASK-9\n');
  });

  it('[collab:doc-diff] restoreMentions only matches whole refs in plain text, keeps marks, and skips code, links and mention-less blocks', () => {
    const removed: Value = [
      { type: 'p', children: [mention('TASK-1'), mention(''), { text: 'x' }, mention('TASK-1'), mention('DOC-2')] },
    ];
    const inserted: Value = [
      { type: 'p', children: [{ text: 'XTASK-1 TASK-12 ' }, { text: 'TASK-1', bold: true }] },
      { type: 'p', children: [{ text: 'in ' }, { text: 'TASK-1', code: true }, { text: ' DOC-2 and TASK-1' }] },
      { type: 'code_block', children: [{ type: 'code_line', children: [{ text: 'TASK-1' }] }] },
      { type: 'p', children: [{ type: 'a', url: 'https://example.test', children: [{ text: 'DOC-2' }] }, { text: ' end' }] },
    ];
    const restored = restoreMentions(removed, inserted);

    expect(restored[0]?.children).toEqual([{ text: 'XTASK-1 TASK-12 ' }, { text: '', bold: true }, mention('TASK-1'), { text: '', bold: true }]);
    expect(restored[1]?.children).toEqual([{ text: 'in ' }, { text: 'TASK-1', code: true }, { text: ' ' }, mention('DOC-2'), { text: ' and ' }, mention('TASK-1'), { text: '' }]);
    expect(restored[2]).toEqual(inserted[2]);
    expect(restored[3]).toEqual(inserted[3]);
    expect(restoreMentions([{ type: 'p', children: [{ text: 'TASK-1' }] }], inserted)).toBe(inserted);
  });
});
