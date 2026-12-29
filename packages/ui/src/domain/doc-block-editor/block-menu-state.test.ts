import type { Descendant } from 'platejs';
import { describe, expect, it } from 'vitest';

import { settlePicker, type PickerState } from './block-menu-state.ts';
import { DOC_BLOCK_CATALOG, type DocBlockEntry } from './catalog.ts';
import { createDocBlockEditor, seedDocYDoc, type DocBlockEditorInstance } from './editor.ts';

const ANCHOR = { x: 10, y: 20 };
const FROM_KEY: PickerState = { kind: 'blocks', anchor: ANCHOR, fromKey: true };
const FROM_BUTTON: PickerState = { kind: 'blocks', anchor: ANCHOR, fromKey: false };

function entry(id: string): DocBlockEntry {
  const found = DOC_BLOCK_CATALOG.find((item) => item.id === id);
  if (!found) throw new Error(`without the entry ${id}`);
  return found;
}

function twoParagraphs(): DocBlockEditorInstance {
  const nodes: Descendant[] = [
    { type: 'p', children: [{ text: 'first' }] },
    { type: 'p', children: [{ text: 'second' }] },
  ];
  return createDocBlockEditor({ ydoc: seedDocYDoc(nodes) });
}

describe('block editor: choice and return from the menu', () => {
  it('[ui:blocks-choice-and-return] the choice applies the action to the block of the saved selection, not to the block of the current selection', () => {
    const editor = twoParagraphs();
    const stored = { anchor: { path: [1, 0], offset: 3 }, focus: { path: [1, 0], offset: 3 } };
    editor.tf.select({ path: [0, 0], offset: 0 });
    expect(settlePicker(editor, FROM_KEY, { type: 'block', entry: entry('h2') }, stored)).toBeNull();
    expect(editor.children[0]).toMatchObject({ type: 'p', children: [{ text: 'first' }] });
    expect(editor.children[1]).toMatchObject({ type: 'h2', children: [{ text: 'second' }] });
    expect(JSON.stringify(editor.children)).not.toContain('/');
  });

  it('[ui:blocks-choice-and-return] choosing the divider acts on the saved block and leaves the cursor after the hr', () => {
    const editor = twoParagraphs();
    const stored = { anchor: { path: [0, 0], offset: 8 }, focus: { path: [0, 0], offset: 8 } };
    settlePicker(editor, FROM_KEY, { type: 'block', entry: entry('divider') }, stored);
    expect(editor.children.map((node) => ('text' in node ? '' : node.type))).toEqual(['p', 'hr', 'p', 'p']);
    expect(editor.selection?.anchor).toEqual({ path: [2, 0], offset: 0 });
  });

  it('[ui:blocks-choice-and-return] closing without choosing returns "/" plus the search at the saved position', () => {
    const editor = twoParagraphs();
    const stored = { anchor: { path: [1, 0], offset: 3 }, focus: { path: [1, 0], offset: 3 } };
    editor.tf.select({ path: [0, 0], offset: 0 });
    expect(settlePicker(editor, FROM_KEY, { type: 'cancel', typed: 'xyz ' }, stored)).toBeNull();
    expect(editor.children[0]).toMatchObject({ children: [{ text: 'first' }] });
    expect(editor.children[1]).toMatchObject({ children: [{ text: 'sec/xyz ond' }] });
    expect(editor.selection?.anchor).toEqual({ path: [1, 0], offset: 3 + '/xyz '.length });

    const plain = twoParagraphs();
    settlePicker(plain, FROM_KEY, { type: 'cancel', typed: '' }, { anchor: { path: [0, 0], offset: 8 }, focus: { path: [0, 0], offset: 8 } });
    expect(plain.children[0]).toMatchObject({ children: [{ text: 'first/' }] });
  });

  it('[ui:blocks-choice-and-return] the "Insert block" button does not return the "/" when closing', () => {
    const editor = twoParagraphs();
    const stored = { anchor: { path: [0, 0], offset: 8 }, focus: { path: [0, 0], offset: 8 } };
    settlePicker(editor, FROM_BUTTON, { type: 'cancel', typed: 'lis' }, stored);
    expect(editor.children[0]).toMatchObject({ children: [{ text: 'first' }] });
    expect(JSON.stringify(editor.children)).not.toContain('/');
  });

  it('[ui:blocks-choice-and-return] "Mention" does not return the "/" and asks for the mention picker at the same point', () => {
    const editor = twoParagraphs();
    const stored = { anchor: { path: [1, 0], offset: 7 }, focus: { path: [1, 0], offset: 7 } };
    const before = JSON.stringify(editor.children);
    expect(settlePicker(editor, FROM_KEY, { type: 'block', entry: entry('mention') }, stored)).toBe('mention');
    expect(JSON.stringify(editor.children)).toBe(before);
  });

  it('[ui:blocks-choice-and-return] the chosen mention goes into the saved selection; cancelling the mention picker returns only the "@" of the key', () => {
    const mention: PickerState = { kind: 'mention', anchor: ANCHOR, fromKey: false };
    const editor = twoParagraphs();
    const stored = { anchor: { path: [1, 0], offset: 7 }, focus: { path: [1, 0], offset: 7 } };
    expect(settlePicker(editor, mention, { type: 'mention', ref: 'TASK-12' }, stored)).toBeNull();
    expect(JSON.stringify(editor.children[1])).toContain('{"type":"mention","value":"TASK-12","children":[{"text":""}]}');
    expect(editor.children[0]).toMatchObject({ children: [{ text: 'first' }] });

    const viaButton = twoParagraphs();
    settlePicker(viaButton, mention, { type: 'cancel', typed: '' }, stored);
    expect(JSON.stringify(viaButton.children)).not.toContain('@');
    const viaKey = twoParagraphs();
    settlePicker(viaKey, { ...mention, fromKey: true }, { type: 'cancel', typed: '' }, stored);
    expect(viaKey.children[1]).toMatchObject({ children: [{ text: 'second@' }] });
  });

  it('[ui:blocks-choice-and-return] without a saved selection, the choice does nothing to the text', () => {
    const editor = twoParagraphs();
    const before = JSON.stringify(editor.children);
    settlePicker(editor, FROM_KEY, { type: 'block', entry: entry('h1') }, null);
    expect(JSON.stringify(editor.children)).toBe(before);
  });
});
