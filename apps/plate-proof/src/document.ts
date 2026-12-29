import { MarkdownPlugin } from '@platejs/markdown';
import { slateNodesToInsertDelta, yTextToSlateElement } from '@slate-yjs/core';
import { createSlateEditor, type TElement, type Value } from 'platejs';
import type { Descendant } from 'slate';
import * as Y from 'yjs';
import { assertRef, schemaPlugins, SHARED_TYPE } from './schema.ts';

export function appendValue(doc: Y.Doc, value: Value) {
  const content = doc.get(SHARED_TYPE, Y.XmlText);
  content.applyDelta([{ retain: content.length }, ...slateNodesToInsertDelta(value)]);
}

function readElement(node: Descendant): TElement {
  if (!('children' in node) || !('type' in node) || typeof node.type !== 'string') {
    throw new Error('Invalid Slate element in the Y.Doc.');
  }
  return {
    ...node,
    type: node.type,
    children: node.children.map((child) => 'text' in child ? { ...child } : readElement(child)),
  };
}

export function readValue(doc: Y.Doc): Value {
  return yTextToSlateElement(doc.get(SHARED_TYPE, Y.XmlText)).children.map(readElement);
}

const markdownPlugin = MarkdownPlugin.configure({
  options: {
    rules: {
      mention: {
        serialize(node: unknown) {
          if (!node || typeof node !== 'object' || !('value' in node)) {
            throw new Error('Mention without a ref.');
          }
          assertRef(node.value);
          return { type: 'text', value: node.value };
        },
      },
    },
  },
});

export function projectMarkdown(doc: Y.Doc): string {
  const editor = createSlateEditor({ plugins: [...schemaPlugins, markdownPlugin] });
  return editor.getApi(markdownPlugin).markdown.serialize({ value: readValue(doc) });
}
