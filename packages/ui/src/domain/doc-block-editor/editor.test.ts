import { slateNodesToInsertDelta, YjsEditor, yTextToSlateElement } from '@slate-yjs/core';
import type { Descendant } from 'platejs';
import { describe, expect, it } from 'vitest';
import { applyUpdate, Doc, encodeStateAsUpdate, XmlText } from 'yjs';

import { DOC_LIST_STYLES, DOC_NODE_ID_KEY, DOC_NODE_KEYS, DOC_SHARED_TYPE } from '../../lib/doc-block-editor.ts';
import { activeBlockKind, setBlockKind, setDocLink, insertDocMention, toggleDocMark, type DocBlockKind } from './commands.ts';
import { connectDocBlockEditor, createDocBlockEditor, disconnectDocBlockEditor, seedDocYDoc, type DocBlockEditorInstance } from './editor.ts';

const SCHEMA_TYPES: ReadonlySet<string> = new Set(Object.values(DOC_NODE_KEYS).flat());
const SCHEMA_NODE_PROPS: ReadonlySet<string> = new Set([
  'type',
  'children',
  'indent',
  'listStyleType',
  'listStart',
  'checked',
  'lang',
  'url',
  'value',
  'listRestart',
  'listRestartPolite',
]);
const INLINE_TYPES: ReadonlySet<string> = new Set([DOC_NODE_KEYS.link, DOC_NODE_KEYS.mention]);
const SCHEMA_MARKS: ReadonlySet<string> = new Set(['bold', 'italic', 'underline', 'strikethrough', 'code']);
const LIST_STYLES: ReadonlySet<string> = new Set(Object.values(DOC_LIST_STYLES));

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function outsideSchema(nodes: readonly unknown[]): string[] {
  const problems: string[] = [];
  for (const node of nodes) {
    if (!isRecord(node)) {
      problems.push('node that is not an object');
      continue;
    }
    if ('text' in node) {
      for (const key of Object.keys(node)) if (key !== 'text' && !SCHEMA_MARKS.has(key)) problems.push(`mark ${key}`);
      continue;
    }
    const type = node['type'];
    if (typeof type !== 'string' || !SCHEMA_TYPES.has(type)) problems.push(`type ${String(type)}`);
    for (const key of Object.keys(node)) {
      if (key === DOC_NODE_ID_KEY && !INLINE_TYPES.has(String(type)) && typeof node[key] === 'string' && node[key] !== '') continue;
      if (!SCHEMA_NODE_PROPS.has(key)) problems.push(`property ${key} in ${String(type)}`);
    }
    const style = node['listStyleType'];
    if (style !== undefined && (typeof style !== 'string' || !LIST_STYLES.has(style))) problems.push(`list ${JSON.stringify(style)}`);
    const children = node['children'];
    problems.push(...(Array.isArray(children) ? outsideSchema(children) : ['node without children']));
  }
  return problems;
}

function editorWithText(text = 'text'): DocBlockEditorInstance {
  const editor = createDocBlockEditor({ ydoc: seedDocYDoc([{ type: 'p', children: [{ text }] }]) });
  editor.tf.select({ path: [0, 0], offset: Math.floor(text.length / 2) });
  return editor;
}

const t = (text: string, marks: Record<string, true> = {}): Descendant => ({ text, ...marks });

const emptyDocBlocks: Descendant[] = [{ type: 'p', children: [t('')] }];
const sampleDocBlocks: Descendant[] = [
  { type: 'h1', children: [t('Title')] },
  {
    type: 'p',
    children: [
      t('See '),
      { type: 'mention', value: 'TASK-118', children: [t('')] },
      t(' and '),
      { type: 'mention', value: 'DOC-3', children: [t('')] },
      t(', o '),
      { type: 'a', url: 'https://example.com', children: [t('link')] },
      t(' in '),
      t('bold', { bold: true }),
      t(', '),
      t('italic', { italic: true }),
      t(' and '),
      t('code', { code: true }),
      t('.'),
    ],
  },
  { type: 'p', indent: 1, listStyleType: 'disc', children: [t('Item')] },
  { type: 'p', indent: 2, listStyleType: 'disc', children: [t('Subitem')] },
  { type: 'p', indent: 1, listStyleType: 'decimal', children: [t('First')] },
  { type: 'p', indent: 1, listStyleType: 'decimal', listStart: 2, children: [t('Second')] },
  { type: 'p', indent: 1, listStyleType: 'todo', checked: true, children: [t('Done')] },
  { type: 'p', indent: 1, listStyleType: 'todo', checked: false, listStart: 2, children: [t('To do')] },
  { type: 'blockquote', children: [{ type: 'p', children: [t('Quote')] }] },
  {
    type: 'code_block',
    lang: 'ts',
    children: [
      { type: 'code_line', children: [t('const a = 1;')] },
      { type: 'code_line', children: [t('const b = 2;')] },
    ],
  },
  {
    type: 'table',
    children: [
      { type: 'tr', children: [{ type: 'th', children: [{ type: 'p', children: [t('A')] }] }, { type: 'th', children: [{ type: 'p', children: [t('B')] }] }] },
      { type: 'tr', children: [{ type: 'td', children: [{ type: 'p', children: [t('1')] }] }, { type: 'td', children: [{ type: 'p', children: [t('2')] }] }] },
    ],
  },
  { type: 'p', children: [t('End')] },
];

const KINDS: readonly DocBlockKind[] = ['paragraph', 'h1', 'h2', 'h3', 'ul', 'ol', 'todo', 'quote', 'code', 'table'];

function link(first: Doc, second: Doc): void {
  first.on('update', (update: Uint8Array, origin: unknown) => {
    if (origin !== 'par') applyUpdate(second, update, 'par');
  });
  second.on('update', (update: Uint8Array, origin: unknown) => {
    if (origin !== 'par') applyUpdate(first, update, 'par');
  });
}

describe('block editor: schema', () => {
  it('[ui:editor-schema-keys] each block of the cut, created by the editor, only uses schema keys', () => {
    for (const kind of KINDS) {
      const editor = editorWithText();
      setBlockKind(editor, kind);
      expect(outsideSchema(editor.children), kind).toEqual([]);
    }
    const editor = editorWithText('a link');
    editor.tf.select({ anchor: { path: [0, 0], offset: 0 }, focus: { path: [0, 0], offset: 2 } });
    expect(setDocLink(editor, 'https://example.com')).toBe(true);
    toggleDocMark(editor, 'bold');
    insertDocMention(editor, 'TASK-12');
    expect(outsideSchema(editor.children)).toEqual([]);
    expect(JSON.stringify(editor.children)).toContain('"type":"mention"');
    expect(JSON.stringify(editor.children)).toContain('"type":"a"');
  });

  it('[ui:editor-schema-keys] what the editor writes to the Y.Doc also only uses schema keys', () => {
    const ydoc = seedDocYDoc(emptyDocBlocks);
    const editor = createDocBlockEditor({ ydoc });
    editor.tf.select({ path: [0, 0], offset: 0 });
    setBlockKind(editor, 'table');
    setBlockKind(editor, 'code');
    YjsEditor.flushLocalChanges(editor);
    const inDoc = yTextToSlateElement(ydoc.get(DOC_SHARED_TYPE, XmlText)).children;
    const types = [...JSON.stringify(inDoc).matchAll(/"type":"([^"]*)"/g)].map((match) => match[1] ?? '');
    expect(types).toEqual(expect.arrayContaining(['table', 'tr', 'th', 'td', 'code_block', 'code_line']));
    expect(outsideSchema(inDoc)).toEqual([]);
  });

  it('[ui:editor-schema-keys] the Markdown shortcuts also only create schema nodes', () => {
    const cases: [string, string, Record<string, unknown>][] = [
      ['# ', 'h1', {}],
      ['## ', 'h2', {}],
      ['### ', 'h3', {}],
      ['- ', 'p', { listStyleType: 'disc', indent: 1 }],
      ['* ', 'p', { listStyleType: 'disc', indent: 1 }],
      ['1. ', 'p', { listStyleType: 'decimal', indent: 1 }],
      ['[] ', 'p', { listStyleType: 'todo', checked: false, indent: 1 }],
      ['[x] ', 'p', { listStyleType: 'todo', checked: true, indent: 1 }],
      ['> ', 'blockquote', {}],
      ['```', 'code_block', {}],
    ];
    for (const [typed, type, props] of cases) {
      const editor = createDocBlockEditor({ ydoc: seedDocYDoc(emptyDocBlocks) });
      editor.tf.select({ path: [0, 0], offset: 0 });
      for (const char of typed) editor.tf.insertText(char);
      const block = editor.children[0];
      expect(block && !('text' in block) ? block.type : null, typed).toBe(type);
      expect(block, typed).toMatchObject(props);
      expect(outsideSchema(editor.children), typed).toEqual([]);
    }
  });

  it('[ui:editor-schema-keys] the "@" inserted as text (the cancelled mention picker returns it) stays text, with no node outside the schema', () => {
    for (const [text, offset, expected] of [
      ['', 0, '@'],
      ['oi ', 3, 'oi @'],
      ['email', 5, 'email@'],
    ] as const) {
      const editor = createDocBlockEditor({ ydoc: seedDocYDoc([{ type: 'p', children: [{ text }] }]) });
      editor.tf.select({ path: [0, 0], offset });
      editor.tf.insertText('@');
      expect(editor.children, text).toEqual([{ type: 'p', children: [{ text: expected }] }]);
      expect(editor.api.string([]), text).toBe(expected);
      expect(outsideSchema(editor.children), text).toEqual([]);
    }
  });

  it('[ui:editor-schema-keys] the example doc of the tests only uses the schema', () => {
    expect(outsideSchema(sampleDocBlocks)).toEqual([]);
  });
});

describe('block editor: Y.Doc', () => {
  it('[ui:editor-converge] the seeded Y.Doc comes back equal through the editor', () => {
    const editor = createDocBlockEditor({ ydoc: seedDocYDoc(sampleDocBlocks) });
    expect(editor.children).toEqual(sampleDocBlocks);
    expect(editor.children.some((node) => node.type === 'mention' || JSON.stringify(node).includes('"type":"mention"'))).toBe(true);
  });

  it('[ui:editor-converge] two editors over two linked Y.Docs converge after edits on both sides', () => {
    const first = seedDocYDoc([{ type: 'p', children: [{ text: 'base' }] }]);
    const second = new Doc();
    applyUpdate(second, encodeStateAsUpdate(first));
    link(first, second);
    const a = createDocBlockEditor({ ydoc: first });
    const b = createDocBlockEditor({ ydoc: second });
    expect(b.children).toEqual(a.children);

    a.tf.select({ path: [0, 0], offset: 4 });
    a.tf.insertText(' from tab A');
    b.tf.insertNodes({ type: 'h2', children: [{ text: 'from tab B' }] }, { at: [1] });
    YjsEditor.flushLocalChanges(a);
    YjsEditor.flushLocalChanges(b);

    expect(b.children).toEqual(a.children);
    expect(JSON.stringify(a.children)).toContain('base from tab A');
    expect(JSON.stringify(a.children)).toContain('from tab B');
    expect(a.children.some((node) => node.type === 'h2')).toBe(true);
  });

  it('[ui:editor-converge] what arrives in the Y.Doc from outside (an agent, the server) appears in the open editor', () => {
    const ydoc = seedDocYDoc([{ type: 'p', children: [{ text: 'before' }] }]);
    const editor = createDocBlockEditor({ ydoc });
    const agent = new Doc();
    applyUpdate(agent, encodeStateAsUpdate(ydoc));
    const content = agent.get(DOC_SHARED_TYPE, XmlText);
    const written: Descendant = { type: 'p', children: [{ text: 'from the agent' }] };
    content.applyDelta([{ retain: content.length }, ...slateNodesToInsertDelta([written])]);
    applyUpdate(ydoc, encodeStateAsUpdate(agent));
    expect(JSON.stringify(editor.children)).toContain('from the agent');
  });

  it('[ui:editor-converge] disconnected, what is written does not reach the Y.Doc; on reconnecting, the Y.Doc starts sending again', () => {
    const ydoc = seedDocYDoc([{ type: 'p', children: [{ text: 'fixed' }] }]);
    const editor = createDocBlockEditor({ ydoc });
    disconnectDocBlockEditor(editor);
    editor.tf.select({ path: [0, 0], offset: 4 });
    editor.tf.insertText(' loose');
    YjsEditor.flushLocalChanges(editor);
    expect(JSON.stringify(ydoc.get(DOC_SHARED_TYPE, XmlText).toDelta())).not.toContain('loose');
    connectDocBlockEditor(editor);
    expect(JSON.stringify(editor.children)).not.toContain('loose');
    expect(JSON.stringify(editor.children)).toContain('fixed');
  });

  it('[ui:editor-converge] a doc with no block at all gets a paragraph to receive the cursor', () => {
    const ydoc = new Doc();
    const editor = createDocBlockEditor({ ydoc });
    expect(editor.children).toMatchObject([{ type: 'p', children: [{ text: '' }] }]);
    expect(blockIds(editor.children)).toHaveLength(1);
    expect(blockIds(editor.children)).not.toContain(null);
    YjsEditor.flushLocalChanges(editor);
    expect(yTextToSlateElement(ydoc.get(DOC_SHARED_TYPE, XmlText)).children).toEqual(editor.children);
    expect(activeBlockKind(editor)).toBe('paragraph');
  });
});

function blockIds(nodes: readonly unknown[]): (string | null)[] {
  const ids: (string | null)[] = [];
  for (const node of nodes) {
    if (!isRecord(node) || 'text' in node) continue;
    const id = node[DOC_NODE_ID_KEY];
    if (INLINE_TYPES.has(String(node['type']))) expect(node, 'inline with no id').not.toHaveProperty(DOC_NODE_ID_KEY);
    else ids.push(typeof id === 'string' && id !== '' ? id : null);
    const children = node['children'];
    if (Array.isArray(children)) ids.push(...blockIds(children));
  }
  return ids;
}

function inYDoc(editor: DocBlockEditorInstance, ydoc: Doc): unknown[] {
  YjsEditor.flushLocalChanges(editor);
  return yTextToSlateElement(ydoc.get(DOC_SHARED_TYPE, XmlText)).children;
}

describe('block editor: block id (schema 2)', () => {
  it('[ui:editor-block-ids] Enter creates a block with a new id, the same in the editor and in the Y.Doc', () => {
    const ydoc = seedDocYDoc([{ type: 'p', id: 'first', children: [{ text: 'text' }] }]);
    const editor = createDocBlockEditor({ ydoc });
    editor.tf.select({ path: [0, 0], offset: 5 });
    editor.tf.insertBreak();
    editor.tf.insertText('new');

    const ids = blockIds(editor.children);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe('first');
    expect(ids[1]).not.toBeNull();
    expect(ids[1]).not.toBe('first');
    expect(inYDoc(editor, ydoc)).toEqual(editor.children);
  });

  it('[ui:editor-block-ids] setBlockKind keeps the id of the block', () => {
    for (const kind of ['h1', 'h2', 'ul', 'ol', 'todo', 'paragraph'] as const) {
      const ydoc = seedDocYDoc([{ type: 'p', id: 'stays', children: [{ text: 'text' }] }]);
      const editor = createDocBlockEditor({ ydoc });
      editor.tf.select({ path: [0, 0], offset: 2 });
      setBlockKind(editor, kind);
      expect(editor.children[0], kind).toMatchObject({ id: 'stays' });
      expect(inYDoc(editor, ydoc), kind).toEqual(editor.children);
    }
  });

  it('[ui:editor-block-ids] the inserted table and code have an id on the table, the rows, the cells, the paragraphs and the code lines', () => {
    const ydoc = seedDocYDoc([{ type: 'p', id: 'base', children: [{ text: '' }] }]);
    const editor = createDocBlockEditor({ ydoc });
    editor.tf.select({ path: [0, 0], offset: 0 });
    setBlockKind(editor, 'table');
    const table = editor.children.find((node) => node.type === 'table');
    if (table === undefined) throw new Error('without table');
    const ids = blockIds([table]);
    expect(ids).toHaveLength(22);
    expect(ids).not.toContain(null);
    expect(new Set(ids).size).toBe(ids.length);
    expect(inYDoc(editor, ydoc)).toEqual(editor.children);

    const code = createDocBlockEditor({ ydoc: seedDocYDoc([{ type: 'p', id: 'p1', children: [{ text: 'a' }] }]) });
    code.tf.select({ path: [0, 0], offset: 1 });
    setBlockKind(code, 'code');
    expect(blockIds(code.children)).not.toContain(null);
  });

  it('[ui:editor-block-ids] pasting a block with an id that already exists gives it a new id; an id the doc does not have stays', () => {
    const ydoc = seedDocYDoc([
      { type: 'p', id: 'one', children: [{ text: 'first' }] },
      { type: 'p', id: 'two', children: [{ text: 'second' }] },
    ]);
    const editor = createDocBlockEditor({ ydoc });
    editor.tf.insertNodes(
      [
        { type: 'p', id: 'one', children: [{ text: 'pasted with repeated id' }] },
        { type: 'p', id: 'free', children: [{ text: 'pasted with free id' }] },
      ],
      { at: [2] },
    );
    editor.tf.select({ path: [1, 0], offset: 7 });
    editor.tf.insertFragment([
      { type: 'h2', id: 'two', children: [{ text: 'fragment' }] },
      { type: 'blockquote', id: 'two', children: [{ type: 'p', id: 'one', children: [{ text: 'pasted quote' }] }] },
    ]);

    const ids = blockIds(editor.children);
    expect(ids).not.toContain(null);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.slice(0, 2)).toEqual(['one', 'two']);
    expect(ids).toContain('free');
    expect(JSON.stringify(editor.children)).not.toContain('"_id"');
    expect(inYDoc(editor, ydoc)).toEqual(editor.children);
  });

  it('[ui:editor-block-ids] two editors over two linked Y.Docs converge without a repeated id', () => {
    const first = seedDocYDoc([{ type: 'p', id: 'base', children: [{ text: 'base' }] }]);
    const second = new Doc();
    applyUpdate(second, encodeStateAsUpdate(first));
    link(first, second);
    const a = createDocBlockEditor({ ydoc: first });
    const b = createDocBlockEditor({ ydoc: second });

    a.tf.select({ path: [0, 0], offset: 4 });
    a.tf.insertBreak();
    a.tf.insertText('from tab A');
    YjsEditor.flushLocalChanges(a);
    b.tf.insertNodes({ type: 'h2', children: [{ text: 'from tab B' }] }, { at: [1] });
    b.tf.select({ path: [0, 0], offset: 2 });
    b.tf.insertBreak();
    YjsEditor.flushLocalChanges(b);

    expect(b.children).toEqual(a.children);
    expect(inYDoc(a, first)).toEqual(a.children);
    expect(inYDoc(b, second)).toEqual(b.children);
    const ids = blockIds(a.children);
    expect(ids).not.toContain(null);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBeGreaterThanOrEqual(4);
  });

  it('[ui:editor-block-ids] the inserted mention and link carry no id, neither in the editor nor in the Y.Doc', () => {
    const ydoc = seedDocYDoc([{ type: 'p', id: 'p', children: [{ text: 'a link' }] }]);
    const editor = createDocBlockEditor({ ydoc });
    editor.tf.select({ anchor: { path: [0, 0], offset: 0 }, focus: { path: [0, 0], offset: 2 } });
    expect(setDocLink(editor, 'https://example.com')).toBe(true);
    editor.tf.select(editor.api.end([]));
    insertDocMention(editor, 'TASK-12');
    expect(blockIds(editor.children)).toEqual(['p']);
    expect(blockIds(inYDoc(editor, ydoc))).toEqual(['p']);
  });
});
