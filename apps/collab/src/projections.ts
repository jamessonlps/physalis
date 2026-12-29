import { MarkdownPlugin } from '@platejs/markdown';
import { slateNodesToInsertDelta, yTextToSlateElement } from '@slate-yjs/core';
import { createSlateEditor, ElementApi, normalizeNodeIdWithEditor, type Value } from 'platejs';
import remarkGfm from 'remark-gfm';
import * as Y from 'yjs';
import { blockIdsOf, withUniqueBlockIds } from './block-ids.ts';
import { NODE_ID_OPTIONS, SCHEMA_PLUGINS, SHARED_TYPE } from './schema.ts';

export const SERIALIZER_VERSION = 2;

export class InvalidContentError extends Error {
  override readonly name = 'InvalidContentError';

  constructor() {
    super('the Markdown has no block');
  }
}

export function mentionRef(node: unknown): string {
  return typeof node === 'object' && node !== null && 'value' in node && typeof node.value === 'string' ? node.value : '';
}

const markdownPlugin = MarkdownPlugin.configure({
  options: {
    remarkPlugins: [remarkGfm],
    rules: {
      mention: { serialize: (node: unknown) => ({ type: 'text', value: mentionRef(node) }) },
    },
  },
});

const editor = createSlateEditor({ plugins: [...SCHEMA_PLUGINS, markdownPlugin], nodeId: NODE_ID_OPTIONS });

export function markdownToValue(markdown: string): Value {
  return normalizeNodeIdWithEditor(editor, editor.getApi(markdownPlugin).markdown.deserialize(markdown), NODE_ID_OPTIONS);
}

export function valueToMarkdown(value: Value): string {
  return editor.getApi(markdownPlugin).markdown.serialize({ value });
}

export function appendBlocks(markdown: string): Value {
  const value = markdownToValue(markdown);
  if (value.length === 0) throw new InvalidContentError();
  return value;
}

export function readValue(doc: Y.Doc): Value {
  return yTextToSlateElement(doc.get(SHARED_TYPE, Y.XmlText)).children.filter((node: unknown) => ElementApi.isElement(node));
}

export function appendValue(doc: Y.Doc, value: Value): void {
  const content = doc.get(SHARED_TYPE, Y.XmlText);
  const blocks = withUniqueBlockIds(value, blockIdsOf(readValue(doc)));
  content.applyDelta([{ retain: content.length }, ...slateNodesToInsertDelta(blocks)]);
}

export interface DocProjection {
  readonly markdown: string;
  readonly blocks: Value;
}

export function projectDocument(doc: Y.Doc): DocProjection {
  const blocks = readValue(doc);
  return { markdown: valueToMarkdown(blocks), blocks };
}

export function stateFromMarkdown(markdown: string): Uint8Array {
  const doc = new Y.Doc();
  try {
    appendValue(doc, markdownToValue(markdown));
    return Y.encodeStateAsUpdate(doc);
  } finally {
    doc.destroy();
  }
}

export function markdownAfterAppend(doc: Y.Doc, value: Value): string {
  const copy = new Y.Doc();
  try {
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
    appendValue(copy, value);
    return valueToMarkdown(readValue(copy));
  } finally {
    copy.destroy();
  }
}
