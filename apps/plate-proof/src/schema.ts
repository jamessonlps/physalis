import { BaseHeadingPlugin } from '@platejs/basic-nodes';
import { BaseListPlugin } from '@platejs/list-classic';
import { BaseMentionPlugin } from '@platejs/mention';
import type { Value } from 'platejs';

export const DOCUMENT_NAME = 'plate-proof';
export const SHARED_TYPE = 'content';
export const schemaPlugins = [BaseHeadingPlugin, BaseListPlugin, BaseMentionPlugin];

export function assertRef(ref: unknown): asserts ref is string {
  if (typeof ref !== 'string' || !/^TASK-\d+$/.test(ref)) {
    throw new Error('The ref must have the format TASK-<number>.');
  }
}

export function agentParagraph(text: string, ref: string): Value {
  assertRef(ref);
  if (!text.trim()) throw new Error('The agent text is empty.');
  return [{
    type: 'p',
    children: [
      { text: `${text} ` },
      { type: 'mention', value: ref, children: [{ text: '' }] },
      { text: '' },
    ],
  }];
}

export function initialValue(): Value {
  return [
    { type: 'h1', children: [{ text: 'Plate proof' }] },
    { type: 'p', children: [{ text: 'Collaborative document in memory.' }] },
    { type: 'ul', children: [
      { type: 'li', children: [{ type: 'lic', children: [{ text: 'Proof item' }] }] },
    ] },
    { type: 'p', children: [{ text: 'Edit here.' }] },
  ];
}
