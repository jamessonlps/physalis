import { yTextToSlateElement } from '@slate-yjs/core';
import type { Descendant } from 'platejs';
import { describe, expect, it } from 'vitest';
import { applyUpdate, Doc, encodeStateAsUpdate, XmlText } from 'yjs';

import { DOC_SHARED_TYPE } from '../../lib/doc-block-editor.ts';
import { createDocBlockEditor, seedDocYDoc, type DocBlockEditorInstance } from './editor.ts';

const t = (text: string): Descendant => ({ text });
const p = (text: string): Descendant => ({ type: 'p', children: [t(text)] });
const cell = (type: 'th' | 'td', text: string): Descendant => ({ type, children: [p(text)] });

const DOC: Descendant[] = [
  p('First paragraph with a passage to delete in the middle.'),
  p('Second block, where the selection starts.'),
  { type: 'p', indent: 1, listStyleType: 'disc', children: [t('List item in the middle of the selection')] },
  p('Fourth block, where the selection ends.'),
  p('Fifth, which will be merged with the previous one.'),
  {
    type: 'table',
    children: [
      { type: 'tr', children: [cell('th', 'A'), cell('th', 'B')] },
      { type: 'tr', children: [cell('td', 'line 1'), cell('td', 'x')] },
      { type: 'tr', children: [cell('td', 'line 2'), cell('td', 'y')] },
    ],
  },
  p('Last paragraph, with a passage to cut.'),
];

function valueOf(ydoc: Doc): unknown[] {
  return yTextToSlateElement(ydoc.get(DOC_SHARED_TYPE, XmlText)).children;
}

function shown(editor: DocBlockEditorInstance): unknown[] {
  return editor.children;
}

function link(first: Doc, second: Doc): void {
  first.on('update', (update: Uint8Array, origin: unknown) => {
    if (origin !== 'par') applyUpdate(second, update, 'par');
  });
  second.on('update', (update: Uint8Array, origin: unknown) => {
    if (origin !== 'par') applyUpdate(first, update, 'par');
  });
}

function blockText(editor: DocBlockEditorInstance, index: number): string {
  const node = editor.children[index];
  if (node === undefined) throw new Error(`there is no block ${String(index)}`);
  return editor.api.string([index]);
}

function blockWith(editor: DocBlockEditorInstance, part: string): number {
  const index = editor.children.findIndex((_node, at) => editor.api.string([at]).includes(part));
  if (index < 0) throw new Error(`no block has "${part}"`);
  return index;
}

function pointBefore(editor: DocBlockEditorInstance, part: string) {
  const index = blockWith(editor, part);
  return { path: [index, 0], offset: blockText(editor, index).indexOf(part) };
}

async function afterChange(): Promise<void> {
  for (let index = 0; index < 3; index += 1) await Promise.resolve();
}

function setup() {
  const ydoc = seedDocYDoc(DOC);
  const peerDoc = new Doc();
  applyUpdate(peerDoc, encodeStateAsUpdate(ydoc));
  link(ydoc, peerDoc);
  const editor = createDocBlockEditor({ ydoc });
  const peer = createDocBlockEditor({ ydoc: peerDoc });
  return { ydoc, peerDoc, editor, peer };
}

async function expectInSync({ ydoc, peerDoc, editor, peer }: ReturnType<typeof setup>, step: string): Promise<void> {
  await afterChange();
  expect(valueOf(ydoc), `Y.Doc after: ${step}`).toEqual(shown(editor));
  expect(valueOf(peerDoc), `Y.Doc of the other tab after: ${step}`).toEqual(shown(editor));
  expect(shown(peer), `editor of the other tab after: ${step}`).toEqual(shown(editor));
}

const allText = (editor: DocBlockEditorInstance) => editor.api.string([]);

describe('[ui:editor-deletion-reaches-ydoc] deleting in the editor reaches the Y.Doc, with the NodeIdPlugin enabled as in production', () => {
  it('[ui:editor-deletion-reaches-ydoc] the NodeIdPlugin is enabled (the block created by the editor gets an id) and the block reaches the Y.Doc', async () => {
    const { ydoc, editor } = setup();
    editor.tf.insertNodes(p('New'), { at: [editor.children.length] });
    await afterChange();

    const created = editor.children.at(-1);
    expect(created?.type).toBe('p');
    expect(typeof created?.['id']).toBe('string');
    expect(valueOf(ydoc).at(-1)).toEqual(created);
  });

  it('[ui:editor-deletion-reaches-ydoc] deleting a stretch, a selection across three blocks with a list, a Backspace that merges, a table row, cutting, undo and redo: the Y.Doc stays equal to the editor', async () => {
    const tabs = setup();
    const { editor } = tabs;
    await expectInSync(tabs, 'open');

    const start = pointBefore(editor, 'a passage to delete');
    editor.tf.select({ anchor: start, focus: { ...start, offset: start.offset + 'a passage to delete '.length } });
    editor.tf.deleteFragment();
    expect(allText(editor)).not.toContain('a passage to delete');
    await expectInSync(tabs, 'delete a passage in a paragraph');

    const from = pointBefore(editor, 'where the selection starts');
    const to = pointBefore(editor, 'where the selection ends');
    editor.tf.select({ anchor: from, focus: to });
    editor.tf.deleteFragment();
    expect(allText(editor)).not.toContain('List item');
    expect(allText(editor)).toContain('Second block, where the selection ends.');
    await expectInSync(tabs, 'delete a selection that crosses three blocks');

    const merged = blockWith(editor, 'Fifth');
    const blocksBefore = editor.children.length;
    editor.tf.select({ path: [merged, 0], offset: 0 });
    editor.tf.deleteBackward('character');
    expect(editor.children).toHaveLength(blocksBefore - 1);
    expect(allText(editor)).toContain('ends.Fifth');
    await expectInSync(tabs, 'Backspace at the start of a block');

    const table = editor.children.findIndex((node) => node.type === 'table');
    editor.tf.select({ path: [table, 1, 0, 0, 0], offset: 0 });
    editor.tf.remove.tableRow();
    expect(allText(editor)).not.toContain('line 1');
    expect(allText(editor)).toContain('line 2');
    await expectInSync(tabs, 'delete a table row');

    const cut = pointBefore(editor, 'with a passage to cut');
    editor.tf.select({ anchor: cut, focus: { ...cut, offset: cut.offset + 'with a passage to cut'.length } });
    expect(JSON.stringify(editor.api.fragment())).toContain('with a passage to cut');
    editor.tf.deleteFragment();
    expect(allText(editor)).not.toContain('to cut');
    await expectInSync(tabs, 'cut');

    const afterEdits = shown(editor);
    editor.undo();
    expect(shown(editor)).not.toEqual(afterEdits);
    await expectInSync(tabs, 'undo');
    editor.redo();
    expect(shown(editor)).toEqual(afterEdits);
    await expectInSync(tabs, 'redo');
  });

  it('[ui:editor-deletion-reaches-ydoc] a deletion made in the other tab also reaches this editor and its Y.Doc', async () => {
    const tabs = setup();
    const { peer, editor } = tabs;
    const start = pointBefore(peer, 'a passage to delete');
    peer.tf.select({ anchor: start, focus: { ...start, offset: start.offset + 'a passage to delete '.length } });
    peer.tf.deleteFragment();

    await expectInSync(tabs, 'delete in the other tab');
    expect(allText(editor)).not.toContain('a passage to delete');
  });
});
