import { slateNodesToInsertDelta } from '@slate-yjs/core';
import type { Descendant, Value } from 'platejs';
import * as Y from 'yjs';
import { SHARED_TYPE } from '../src/schema.ts';

const t = (text: string, marks: Record<string, true> = {}): Descendant => ({ text, ...marks });
const p = (...children: Descendant[]): Descendant => ({ type: 'p', children });

export const V1_BLOCKS: Value = [
  { type: 'h1', children: [t('Title')] },
  { type: 'h2', children: [t('Section')] },
  { type: 'h3', children: [t('Subsection')] },
  {
    type: 'p',
    children: [
      t('See the '),
      { type: 'a', url: 'https://example.test', children: [t('link')] },
      t(' and a '),
      { type: 'mention', value: 'TASK-12', children: [t('')] },
      t(', with '),
      t('bold', { bold: true }),
      t('.'),
    ],
  },
  { type: 'p', indent: 1, listStyleType: 'disc', children: [t('bullet')] },
  { type: 'p', indent: 1, listStyleType: 'decimal', listStart: 1, children: [t('numbered')] },
  { type: 'p', indent: 1, listStyleType: 'todo', checked: false, children: [t('task')] },
  { type: 'blockquote', children: [p(t('quote one')), p(t('quote two'))] },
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
      {
        type: 'tr',
        children: [
          { type: 'th', children: [p(t('A'))] },
          { type: 'th', children: [p(t('B'))] },
        ],
      },
      {
        type: 'tr',
        children: [
          { type: 'td', children: [p(t('1'))] },
          { type: 'td', children: [p(t('2'))] },
        ],
      },
    ],
  },
];

export function rawDoc(value: Value = V1_BLOCKS): Y.Doc {
  const doc = new Y.Doc();
  doc.get(SHARED_TYPE, Y.XmlText).applyDelta(slateNodesToInsertDelta(value));
  return doc;
}

export function rawState(value: Value = V1_BLOCKS): Uint8Array {
  const doc = rawDoc(value);
  try {
    return Y.encodeStateAsUpdate(doc);
  } finally {
    doc.destroy();
  }
}
