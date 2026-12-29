import type { Descendant, TElement } from 'platejs';
import { describe, expect, it } from 'vitest';

import {
  activeBlockKind,
  addTableColumn,
  addTableRow,
  indentBlock,
  inLink,
  insertDivider,
  insertDocMention,
  outdentBlock,
  removeDocLink,
  removeTableColumn,
  removeTableRow,
  setBlockKind,
  setDocLink,
  toggleDocMark,
  hasDocMark,
  type DocBlockKind,
} from './commands.ts';
import { createDocBlockEditor, seedDocYDoc, type DocBlockEditorInstance } from './editor.ts';

function editorWith(nodes: Descendant[], path: number[] = [0, 0], offset = 2): DocBlockEditorInstance {
  const editor = createDocBlockEditor({ ydoc: seedDocYDoc(nodes) });
  editor.tf.select({ path, offset });
  return editor;
}

function paragraphEditor(): DocBlockEditorInstance {
  return editorWith([{ type: 'p', children: [{ text: 'text' }] }]);
}

function first(editor: DocBlockEditorInstance): TElement {
  const node = editor.children[0];
  if (!node || 'text' in node) throw new Error('the editor has no block');
  return node;
}

function shape(node: Descendant): unknown {
  if ('text' in node) return node.text;
  const copy: Record<string, unknown> = { ...node, children: node.children.map(shape) };
  delete copy['id'];
  return copy;
}

describe('block editor: commands', () => {
  it('[ui:editor-cut-blocks] paragraph and headings become the schema type and leave the list', () => {
    const editor = paragraphEditor();
    setBlockKind(editor, 'ul');
    for (const kind of ['h1', 'h2', 'h3'] as const) {
      setBlockKind(editor, kind);
      expect(shape(first(editor))).toEqual({ type: kind, children: ['text'] });
      expect(activeBlockKind(editor)).toBe(kind);
    }
    setBlockKind(editor, 'paragraph');
    expect(shape(first(editor))).toEqual({ type: 'p', children: ['text'] });
  });

  it('[ui:editor-cut-blocks] bulleted, numbered and task lists carry listStyleType and indent on the block itself', () => {
    const cases: [DocBlockKind, Record<string, unknown>][] = [
      ['ul', { listStyleType: 'disc', indent: 1 }],
      ['ol', { listStyleType: 'decimal', indent: 1 }],
      ['todo', { listStyleType: 'todo', indent: 1, checked: false }],
    ];
    for (const [kind, props] of cases) {
      const editor = paragraphEditor();
      setBlockKind(editor, kind);
      expect(shape(first(editor)), kind).toEqual({ type: 'p', children: ['text'], ...props });
      expect(activeBlockKind(editor)).toBe(kind);
      setBlockKind(editor, kind);
      expect(shape(first(editor)), kind).toEqual({ type: 'p', children: ['text'] });
    }
  });

  it('[ui:editor-cut-blocks] a heading becomes a list item, like a paragraph', () => {
    const editor = editorWith([{ type: 'h2', children: [{ text: 'text' }] }]);
    setBlockKind(editor, 'ul');
    expect(shape(first(editor))).toEqual({ type: 'p', children: ['text'], listStyleType: 'disc', indent: 1 });
  });

  it('[ui:editor-cut-blocks] indent and outdent only change a list item', () => {
    const plain = paragraphEditor();
    expect(indentBlock(plain)).toBe(false);
    expect(outdentBlock(plain)).toBe(false);
    expect(shape(first(plain))).toEqual({ type: 'p', children: ['text'] });

    const editor = paragraphEditor();
    setBlockKind(editor, 'ul');
    expect(indentBlock(editor)).toBe(true);
    expect(first(editor)).toMatchObject({ listStyleType: 'disc', indent: 2 });
    expect(outdentBlock(editor)).toBe(true);
    expect(first(editor)).toMatchObject({ listStyleType: 'disc', indent: 1 });
    expect(outdentBlock(editor)).toBe(true);
    expect(shape(first(editor))).toEqual({ type: 'p', children: ['text'] });
  });

  it('[ui:editor-cut-blocks] the task list keeps checked on the block', () => {
    const editor = paragraphEditor();
    setBlockKind(editor, 'todo');
    editor.tf.setNodes({ checked: true }, { at: [0] });
    expect(first(editor)).toMatchObject({ listStyleType: 'todo', checked: true });
  });

  it('[ui:editor-cut-blocks] quote wraps paragraphs, and repeating it undoes it', () => {
    const editor = paragraphEditor();
    setBlockKind(editor, 'quote');
    expect(shape(first(editor))).toEqual({ type: 'blockquote', children: [{ type: 'p', children: ['text'] }] });
    expect(activeBlockKind(editor)).toBe('quote');
    setBlockKind(editor, 'quote');
    expect(shape(first(editor))).toEqual({ type: 'p', children: ['text'] });
  });

  it('[ui:editor-cut-blocks] code is a code_block with one code_line per line', () => {
    const editor = editorWith([
      { type: 'p', children: [{ text: 'line 1' }] },
      { type: 'p', children: [{ text: 'line 2' }] },
    ]);
    editor.tf.select({ anchor: { path: [0, 0], offset: 0 }, focus: { path: [1, 0], offset: 3 } });
    setBlockKind(editor, 'code');
    expect(shape(first(editor))).toEqual({
      type: 'code_block',
      children: [
        { type: 'code_line', children: ['line 1'] },
        { type: 'code_line', children: ['line 2'] },
      ],
    });
    expect(activeBlockKind(editor)).toBe('code');
    setBlockKind(editor, 'code');
    expect(editor.children.map((node) => ('text' in node ? '' : node.type))).toEqual(['p', 'p', 'p']);
  });

  it('[ui:editor-cut-blocks] a list item becomes code without taking the list along', () => {
    const editor = paragraphEditor();
    setBlockKind(editor, 'ul');
    setBlockKind(editor, 'code');
    expect(shape(first(editor))).toEqual({ type: 'code_block', children: [{ type: 'code_line', children: ['text'] }] });
  });

  it('[ui:editor-cut-blocks] a 3x3 table has the first row of th, the others of td, and each cell one paragraph', () => {
    const editor = paragraphEditor();
    setBlockKind(editor, 'table');
    const table = editor.children.find((node) => !('text' in node) && node.type === 'table');
    if (!table || 'text' in table) throw new Error('without table');
    expect(table.children.map((row) => ('text' in row ? '' : row.children.map((cell) => ('text' in cell ? '' : cell.type))))).toEqual([
      ['th', 'th', 'th'],
      ['td', 'td', 'td'],
      ['td', 'td', 'td'],
    ]);
    expect(JSON.stringify(table)).not.toContain('colSizes');
    expect(shape(table.children[1] ?? { text: '' })).toEqual({
      type: 'tr',
      children: [0, 1, 2].map(() => ({ type: 'td', children: [{ type: 'p', children: [''] }] })),
    });
    expect(activeBlockKind(editor)).toBe('table');
  });

  it('[ui:editor-cut-blocks] adding and removing rows and columns only apply with the cursor in the table', () => {
    const editor = paragraphEditor();
    addTableRow(editor);
    addTableColumn(editor);
    expect(editor.children).toHaveLength(1);

    setBlockKind(editor, 'table');
    const dims = () => {
      const table = editor.children.find((node) => !('text' in node) && node.type === 'table');
      if (!table || 'text' in table) throw new Error('without table');
      const row = table.children[0];
      return [table.children.length, row && !('text' in row) ? row.children.length : 0];
    };
    expect(dims()).toEqual([3, 3]);
    addTableRow(editor);
    expect(dims()).toEqual([4, 3]);
    addTableColumn(editor);
    expect(dims()).toEqual([4, 4]);
    removeTableRow(editor);
    expect(dims()).toEqual([3, 4]);
    removeTableColumn(editor);
    expect(dims()).toEqual([3, 3]);
  });

  it('[ui:editor-cut-blocks] the link only carries type and url, and is only valid for http, https and mailto', () => {
    const editor = paragraphEditor();
    editor.tf.select({ anchor: { path: [0, 0], offset: 0 }, focus: { path: [0, 0], offset: 3 } });
    expect(setDocLink(editor, 'javascript:alert(1)')).toBe(false);
    expect(setDocLink(editor, 'example.com')).toBe(false);
    expect(shape(first(editor))).toEqual({ type: 'p', children: ['text'] });

    expect(setDocLink(editor, ' https://example.com ')).toBe(true);
    expect(JSON.stringify(shape(first(editor)))).toBe(
      JSON.stringify({ type: 'p', children: ['', { type: 'a', url: 'https://example.com', children: ['tex'] }, 't'] }),
    );
    expect(inLink(editor)).toBe(true);

    editor.tf.select({ path: [0, 1, 0], offset: 1 });
    expect(setDocLink(editor, 'mailto:hi@example.com')).toBe(true);
    expect(JSON.stringify(first(editor))).toContain('"url":"mailto:hi@example.com"');
    removeDocLink(editor);
    expect(JSON.stringify(first(editor))).not.toContain('"type":"a"');
  });

  it('[ui:editor-cut-blocks] without a selection, the link goes in as the address itself', () => {
    const editor = paragraphEditor();
    expect(setDocLink(editor, 'https://example.com')).toBe(true);
    expect(JSON.stringify(first(editor))).toContain('"url":"https://example.com","children":[{"text":"https://example.com"}]');
  });

  it('[ui:editor-cut-blocks] the mention goes in as a void node with the ref and leaves a space to keep writing', () => {
    const editor = paragraphEditor();
    insertDocMention(editor, 'DOC-3');
    expect(JSON.stringify(first(editor))).toContain('{"type":"mention","value":"DOC-3","children":[{"text":""}]}');
    expect(() => {
      insertDocMention(editor, 'TASK-0');
    }).toThrow(RangeError);
    expect(JSON.stringify(first(editor))).not.toContain('TASK-0');
  });

  it('[ui:editor-cut-blocks] the marks turn on and off on the selection', () => {
    const editor = paragraphEditor();
    editor.tf.select({ anchor: { path: [0, 0], offset: 0 }, focus: { path: [0, 0], offset: 5 } });
    for (const mark of ['bold', 'italic', 'underline', 'strikethrough', 'code'] as const) {
      toggleDocMark(editor, mark);
      expect(hasDocMark(editor, mark), mark).toBe(true);
    }
    expect(shape(first(editor))).toEqual({ type: 'p', children: ['text'] });
    expect(first(editor).children[0]).toEqual({ text: 'text', bold: true, italic: true, underline: true, strikethrough: true, code: true });
    toggleDocMark(editor, 'bold');
    expect(hasDocMark(editor, 'bold')).toBe(false);
  });

  it('[ui:editor-cut-blocks] the table does not go inside a cell', () => {
    const editor = paragraphEditor();
    setBlockKind(editor, 'table');
    const before = JSON.stringify(editor.children);
    setBlockKind(editor, 'table');
    expect(JSON.stringify(editor.children)).toBe(before);
  });
});

function topTypes(editor: DocBlockEditorInstance): string[] {
  return editor.children.map((node) => ('text' in node ? '' : node.type));
}

describe('block editor: divider', () => {
  it('[ui:blocks-divider] the hr goes after the block the cursor is in, and the cursor moves to the paragraph that comes after it', () => {
    const editor = editorWith(
      [
        { type: 'p', children: [{ text: 'first' }] },
        { type: 'p', children: [{ text: 'second' }] },
        { type: 'p', children: [{ text: '' }] },
      ],
      [0, 0],
      3,
    );
    insertDivider(editor);
    expect(topTypes(editor)).toEqual(['p', 'hr', 'p', 'p', 'p']);
    expect(editor.children[0]).toMatchObject({ type: 'p', children: [{ text: 'first' }] });
    expect(editor.children[1]).toMatchObject({ type: 'hr', children: [{ text: '' }] });
    expect(editor.children[2]).toMatchObject({ type: 'p', children: [{ text: '' }] });
    expect(editor.children[3]).toMatchObject({ children: [{ text: 'second' }] });
    expect(editor.selection?.anchor).toEqual({ path: [2, 0], offset: 0 });
    expect(editor.api.isCollapsed()).toBe(true);
    editor.tf.insertText('after');
    expect(editor.children[2]).toMatchObject({ type: 'p', children: [{ text: 'after' }] });
  });

  it('[ui:blocks-divider] at the end of the doc it creates an empty paragraph after the hr', () => {
    const editor = editorWith([{ type: 'p', children: [{ text: 'text' }] }], [0, 0], 5);
    insertDivider(editor);
    expect(topTypes(editor)).toEqual(['p', 'hr', 'p']);
    expect(editor.children[2]).toMatchObject({ type: 'p', children: [{ text: '' }] });
    expect(editor.selection?.anchor).toEqual({ path: [2, 0], offset: 0 });
  });

  it('[ui:blocks-divider] reuses the empty paragraph that already comes after, without creating another', () => {
    const editor = editorWith(
      [
        { type: 'p', children: [{ text: 'text' }] },
        { type: 'p', children: [{ text: '' }] },
      ],
      [0, 0],
      1,
    );
    insertDivider(editor);
    expect(topTypes(editor)).toEqual(['p', 'hr', 'p']);
    expect(editor.selection?.anchor).toEqual({ path: [2, 0], offset: 0 });
  });

  it('[ui:blocks-divider] the empty block is replaced by the hr', () => {
    const editor = editorWith(
      [
        { type: 'p', children: [{ text: 'before' }] },
        { type: 'p', children: [{ text: '' }] },
        { type: 'p', children: [{ text: 'after' }] },
      ],
      [1, 0],
      0,
    );
    insertDivider(editor);
    expect(topTypes(editor)).toEqual(['p', 'hr', 'p', 'p']);
    expect(editor.children[0]).toMatchObject({ children: [{ text: 'before' }] });
    expect(editor.children[2]).toMatchObject({ children: [{ text: '' }] });
    expect(editor.children[3]).toMatchObject({ children: [{ text: 'after' }] });
    expect(editor.selection?.anchor).toEqual({ path: [2, 0], offset: 0 });

    const empty = editorWith([{ type: 'p', children: [{ text: '' }] }], [0, 0], 0);
    insertDivider(empty);
    expect(topTypes(empty)).toEqual(['hr', 'p']);
    expect(empty.selection?.anchor).toEqual({ path: [1, 0], offset: 0 });
  });

  it('[ui:blocks-divider] an empty list item and an empty heading are not replaced: the hr comes after', () => {
    const list = editorWith([{ type: 'p', listStyleType: 'disc', indent: 1, children: [{ text: '' }] }], [0, 0], 0);
    insertDivider(list);
    expect(topTypes(list)).toEqual(['p', 'hr', 'p']);
    expect(list.children[0]).toMatchObject({ listStyleType: 'disc' });

    const heading = editorWith([{ type: 'h2', children: [{ text: '' }] }], [0, 0], 0);
    insertDivider(heading);
    expect(topTypes(heading)).toEqual(['h2', 'hr', 'p']);
  });

  it('[ui:blocks-divider] with the cursor in a table or a quote, the hr comes after the whole block', () => {
    const table = paragraphEditor();
    setBlockKind(table, 'table');
    insertDivider(table);
    expect(topTypes(table)).toEqual(['p', 'table', 'hr', 'p']);

    const quote = paragraphEditor();
    setBlockKind(quote, 'quote');
    insertDivider(quote);
    expect(topTypes(quote)).toEqual(['blockquote', 'hr', 'p']);
  });

  it('[ui:blocks-divider] without a selection, does nothing', () => {
    const editor = createDocBlockEditor({ ydoc: seedDocYDoc([{ type: 'p', children: [{ text: 'text' }] }]) });
    insertDivider(editor);
    expect(topTypes(editor)).toEqual(['p']);
  });
});
