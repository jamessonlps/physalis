import { indentList, outdentList, toggleList } from '@platejs/list';
import { unwrapLink } from '@platejs/link';
import { deleteColumn, deleteRow, insertTable, insertTableColumn, insertTableRow } from '@platejs/table';
import { toggleCodeBlock, unwrapCodeBlock } from '@platejs/code-block';
import type { Descendant } from 'platejs';
import type { PlateEditor } from 'platejs/react';

import { DOC_LIST_STYLES, DOC_NODE_KEYS, docMentionNode, safeDocLink } from '#lib/doc-block-editor';

import type { BlockMenuTriggerFacts, DocBlockAction, DocBlockKind } from './catalog';

export type { DocBlockKind };
export type DocMark = 'bold' | 'italic' | 'underline' | 'strikethrough' | 'code';

const LIST_PROPS = ['listStyleType', 'listStart', 'checked', 'indent'];

const LIST_KIND: Partial<Record<DocBlockKind, string>> = {
  ul: DOC_LIST_STYLES.bulleted,
  ol: DOC_LIST_STYLES.numbered,
  todo: DOC_LIST_STYLES.todo,
};

function inType(editor: PlateEditor, type: string): boolean {
  return editor.api.some({ match: { type } });
}

function leaveContainers(editor: PlateEditor): void {
  if (inType(editor, DOC_NODE_KEYS.codeBlock)) unwrapCodeBlock(editor);
  if (inType(editor, DOC_NODE_KEYS.blockquote)) editor.tf.unwrapNodes({ match: { type: DOC_NODE_KEYS.blockquote }, split: true });
}

function clearList(editor: PlateEditor): void {
  editor.tf.unsetNodes(LIST_PROPS);
}

export function activeBlockKind(editor: PlateEditor): DocBlockKind {
  if (inType(editor, DOC_NODE_KEYS.table)) return 'table';
  if (inType(editor, DOC_NODE_KEYS.codeBlock)) return 'code';
  if (inType(editor, DOC_NODE_KEYS.blockquote)) return 'quote';
  const block = editor.api.block();
  const node = block?.[0];
  if (node) {
    const style: unknown = node['listStyleType'];
    if (style === DOC_LIST_STYLES.todo) return 'todo';
    if (style === DOC_LIST_STYLES.numbered) return 'ol';
    if (style === DOC_LIST_STYLES.bulleted) return 'ul';
    if (node.type === 'h1' || node.type === 'h2' || node.type === 'h3') return node.type;
  }
  return 'paragraph';
}

export function setBlockKind(editor: PlateEditor, kind: DocBlockKind): void {
  if (!editor.selection) return;
  editor.tf.withoutNormalizing(() => {
    const listStyle = LIST_KIND[kind];
    if (listStyle !== undefined) {
      leaveContainers(editor);
      editor.tf.setNodes({ type: DOC_NODE_KEYS.paragraph });
      toggleList(editor, { listStyleType: listStyle });
      return;
    }
    if (kind === 'quote') {
      if (inType(editor, DOC_NODE_KEYS.blockquote)) {
        editor.tf.unwrapNodes({ match: { type: DOC_NODE_KEYS.blockquote }, split: true });
        return;
      }
      leaveContainers(editor);
      clearList(editor);
      editor.tf.setNodes({ type: DOC_NODE_KEYS.paragraph });
      editor.tf.wrapNodes({ type: DOC_NODE_KEYS.blockquote, children: [] });
      return;
    }
    if (kind === 'code') {
      if (!inType(editor, DOC_NODE_KEYS.codeBlock)) {
        leaveContainers(editor);
        clearList(editor);
      }
      toggleCodeBlock(editor);
      return;
    }
    if (kind === 'table') {
      if (inType(editor, DOC_NODE_KEYS.table)) return;
      leaveContainers(editor);
      insertTable(editor, { rowCount: 3, colCount: 3, header: true }, { select: true });
      return;
    }
    leaveContainers(editor);
    clearList(editor);
    editor.tf.setNodes({ type: kind === 'h1' || kind === 'h2' || kind === 'h3' ? kind : DOC_NODE_KEYS.paragraph });
  });
}

export function inList(editor: PlateEditor): boolean {
  const node = editor.api.block()?.[0];
  return node !== undefined && typeof node['listStyleType'] === 'string';
}

export function indentBlock(editor: PlateEditor): boolean {
  if (!inList(editor)) return false;
  const style: unknown = editor.api.block()?.[0]['listStyleType'];
  indentList(editor, { listStyleType: typeof style === 'string' ? style : DOC_LIST_STYLES.bulleted });
  return true;
}

export function outdentBlock(editor: PlateEditor): boolean {
  if (!inList(editor)) return false;
  outdentList(editor);
  return true;
}

export function toggleDocMark(editor: PlateEditor, mark: DocMark): void {
  editor.tf.toggleMark(mark);
}

export function hasDocMark(editor: PlateEditor, mark: DocMark): boolean {
  return editor.api.hasMark(mark);
}

export function setDocLink(editor: PlateEditor, url: string): boolean {
  const safe = safeDocLink(url);
  if (safe === null || !editor.selection) return false;
  editor.tf.withoutNormalizing(() => {
    if (inLink(editor)) {
      editor.tf.setNodes({ url: safe }, { match: { type: DOC_NODE_KEYS.link } });
    } else if (editor.api.isCollapsed()) {
      editor.tf.insertNodes({ type: DOC_NODE_KEYS.link, url: safe, children: [{ text: safe }] }, { select: true });
    } else {
      editor.tf.wrapNodes({ type: DOC_NODE_KEYS.link, url: safe, children: [] }, { split: true });
    }
  });
  return true;
}

export function removeDocLink(editor: PlateEditor): void {
  unwrapLink(editor);
}

export function inLink(editor: PlateEditor): boolean {
  return inType(editor, DOC_NODE_KEYS.link);
}

export function insertDocMention(editor: PlateEditor, ref: string): void {
  const node = docMentionNode(ref);
  editor.tf.insertNodes(node, { select: true });
  editor.tf.insertText(' ');
}

export function inTable(editor: PlateEditor): boolean {
  return inType(editor, DOC_NODE_KEYS.table);
}

export function addTableRow(editor: PlateEditor): void {
  if (inTable(editor)) insertTableRow(editor);
}

export function addTableColumn(editor: PlateEditor): void {
  if (inTable(editor)) insertTableColumn(editor);
}

export function removeTableRow(editor: PlateEditor): void {
  if (inTable(editor)) deleteRow(editor);
}

export function removeTableColumn(editor: PlateEditor): void {
  if (inTable(editor)) deleteColumn(editor);
}

export function currentLinkUrl(editor: PlateEditor): string {
  const url: unknown = editor.api.above({ match: { type: DOC_NODE_KEYS.link } })?.[0]['url'];
  return typeof url === 'string' ? url : '';
}

function isEmptyPlainParagraph(node: Descendant | undefined): boolean {
  if (!node || 'text' in node || node.type !== DOC_NODE_KEYS.paragraph) return false;
  if (typeof node['listStyleType'] === 'string') return false;
  return node.children.every((child) => 'text' in child && child.text === '');
}

export function insertDivider(editor: PlateEditor): void {
  const selection = editor.selection;
  if (!selection) return;
  const index = selection.anchor.path[0];
  if (index === undefined) return;
  const current = editor.children[index];
  const replaces = isEmptyPlainParagraph(current);
  editor.tf.withoutNormalizing(() => {
    const hrIndex = replaces ? index : index + 1;
    editor.tf.insertNodes({ type: DOC_NODE_KEYS.horizontalRule, children: [{ text: '' }] }, { at: [hrIndex], select: false });
    if (replaces) editor.tf.removeNodes({ at: [hrIndex + 1] });
    if (!isEmptyPlainParagraph(editor.children[hrIndex + 1])) {
      editor.tf.insertNodes({ type: DOC_NODE_KEYS.paragraph, children: [{ text: '' }] }, { at: [hrIndex + 1], select: false });
    }
    editor.tf.select(editor.api.start([hrIndex + 1]) ?? { path: [hrIndex + 1, 0], offset: 0 });
  });
}

export function executeBlockAction(editor: PlateEditor, action: DocBlockAction, onMention: () => void): void {
  switch (action.kind) {
    case 'block':
      setBlockKind(editor, action.block);
      return;
    case 'divider':
      insertDivider(editor);
      return;
    case 'mention':
      onMention();
      return;
    default:
      return action satisfies never;
  }
}

function charBeforeCursor(editor: PlateEditor): string {
  const point = editor.selection?.anchor;
  const block = editor.api.block();
  if (!point || !block) return '';
  const before = editor.api.string({ anchor: editor.api.start(block[1]) ?? point, focus: point });
  if (before !== '') return before.slice(-1);
  return editor.api.isStart(point, block[1]) ? '' : '\uFFFC';
}

export function blockMenuFacts(
  editor: PlateEditor,
  key: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean },
): BlockMenuTriggerFacts {
  const collapsed = editor.selection !== null && editor.api.isCollapsed();
  return {
    key: key.key,
    ctrlKey: key.ctrlKey,
    metaKey: key.metaKey,
    altKey: key.altKey,
    collapsed,
    inCode: collapsed && (activeBlockKind(editor) === 'code' || hasDocMark(editor, 'code')),
    charBefore: collapsed ? charBeforeCursor(editor) : '',
  };
}
