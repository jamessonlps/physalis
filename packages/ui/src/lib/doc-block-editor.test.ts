import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  DOC_LIST_STYLES,
  DOC_NODE_ID_KEY,
  DOC_NODE_ID_OPTIONS,
  DOC_NODE_KEYS,
  DOC_SHARED_TYPE,
  docBlockIndicator,
  docMentionNode,
  docPeersInOrder,
  docPeersSentence,
  isDocMentionRef,
  safeDocLink,
  type DocBlockStatus,
  type DocPeer,
} from './doc-block-editor.ts';
import { formatTime } from './format.ts';

const schemaSource = readFileSync(new URL('../../../../apps/collab/src/schema.ts', import.meta.url), 'utf8');

function readObjectLiteral(name: string): Record<string, string | string[]> {
  const body = new RegExp(`export const ${name} = \\{([\\s\\S]*?)\\} as const;`).exec(schemaSource)?.[1];
  if (body === undefined) throw new Error(`${name} is not in apps/collab/src/schema.ts`);
  const result: Record<string, string | string[]> = {};
  for (const [, key = '', raw = ''] of body.matchAll(/(\w+):\s*(\[[^\]]*\]|'[^']*')/g)) {
    const values = [...raw.matchAll(/'([^']*)'/g)].map((match) => match[1] ?? '');
    result[key] = raw.startsWith('[') ? values : (values[0] ?? '');
  }
  return result;
}

function readNodeIdOptions(): Record<string, string | boolean> {
  const body = /export const NODE_ID_OPTIONS = \{([\s\S]*?)\} as const;/.exec(schemaSource)?.[1];
  if (body === undefined) throw new Error('NODE_ID_OPTIONS is not in apps/collab/src/schema.ts');
  const result: Record<string, string | boolean> = {};
  for (const [, key = '', raw = ''] of body.matchAll(/(\w+):\s*('[^']*'|true|false)/g)) result[key] = raw.startsWith("'") ? raw.slice(1, -1) : raw === 'true';
  return result;
}

const base: DocBlockStatus = { connection: 'connected', synced: true, saved: true, savedAt: null };

describe('block editor: contract', () => {
  it('[ui:editor-schema-keys] the interface keys are the same as the collab schema keys', () => {
    expect(DOC_NODE_KEYS).toEqual(readObjectLiteral('NODE_KEYS'));
    expect(DOC_LIST_STYLES).toEqual(readObjectLiteral('LIST_STYLES'));
    expect(/export const SHARED_TYPE = '([^']*)';/.exec(schemaSource)?.[1]).toBe(DOC_SHARED_TYPE);
  });

  it('[ui:editor-schema-keys] the schema reader sees each key (the comparison does not pass empty)', () => {
    expect(Object.keys(readObjectLiteral('NODE_KEYS'))).toHaveLength(Object.keys(DOC_NODE_KEYS).length);
    expect(readObjectLiteral('NODE_KEYS')['headings']).toHaveLength(6);
  });

  it('[ui:editor-block-ids] DOC_NODE_ID_KEY and the NodeIdPlugin configuration match the collab NODE_ID_OPTIONS', () => {
    expect(DOC_NODE_ID_KEY).toBe('id');
    expect(readNodeIdOptions()['idKey']).toBe(DOC_NODE_ID_KEY);
    expect(readNodeIdOptions()).toEqual(DOC_NODE_ID_OPTIONS);
    expect(Object.keys(readNodeIdOptions())).toHaveLength(4);
  });

  it('[ui:editor-indicator] the five states, with the exact label', () => {
    expect(docBlockIndicator({ ...base, connection: 'disconnected' })).toEqual({ kind: 'offline', label: 'Offline' });
    expect(docBlockIndicator({ ...base, connection: 'connecting', synced: false, saved: false })).toEqual({
      kind: 'connecting',
      label: 'Connecting…',
    });
    expect(docBlockIndicator({ ...base, synced: false, saved: false })).toEqual({ kind: 'syncing', label: 'Syncing…' });
    expect(docBlockIndicator({ ...base, saved: false })).toEqual({ kind: 'synced', label: 'Synced, saving…' });
    expect(docBlockIndicator(base)).toEqual({ kind: 'saved', label: 'Saved' });
  });

  it('[ui:editor-indicator] the "Saved at" brings the time of the save', () => {
    const savedAt = new Date(2026, 10, 17, 14, 32).toISOString();
    const indicator = docBlockIndicator({ ...base, savedAt });
    expect(indicator).toEqual({ kind: 'saved', label: `Saved at ${formatTime(savedAt)}` });
    expect(indicator.label).toBe('Saved at 2:32 PM');
  });

  it('[ui:editor-indicator] saved without synced never becomes saved, and no connection wins over everything', () => {
    expect(docBlockIndicator({ connection: 'connected', synced: false, saved: true, savedAt: null }).kind).toBe('syncing');
    expect(docBlockIndicator({ connection: 'connecting', synced: true, saved: true, savedAt: null }).kind).toBe('connecting');
    expect(docBlockIndicator({ connection: 'disconnected', synced: true, saved: true, savedAt: null }).kind).toBe('offline');
  });

  it('[ui:editor-mention-ref] accepts TASK-n and DOC-n and rejects the rest', () => {
    for (const ref of ['TASK-1', 'DOC-12', 'TASK-118']) expect(isDocMentionRef(ref)).toBe(true);
    for (const ref of ['TASK-0', 'TASK-01', 'task-1', 'DOC-', 'DOC', 'TASK-1 ', ' TASK-1', 'NOTE-3', 'TASK-1x', 'ver TASK-1', ''])
      expect(isDocMentionRef(ref)).toBe(false);
  });

  it('[ui:editor-mention-ref] docMentionNode returns the void node with value and an empty child', () => {
    expect(docMentionNode('DOC-3')).toEqual({ type: 'mention', value: 'DOC-3', children: [{ text: '' }] });
    expect(() => docMentionNode('TASK-0')).toThrow(RangeError);
    expect(() => docMentionNode('loose text')).toThrow(RangeError);
  });

  it('[ui:editor-safe-link] accepts http, https and mailto', () => {
    expect(safeDocLink('http://example.com')).toBe('http://example.com');
    expect(safeDocLink('https://example.com/a?b=1#c')).toBe('https://example.com/a?b=1#c');
    expect(safeDocLink('mailto:hi@example.com')).toBe('mailto:hi@example.com');
  });

  it('[ui:editor-safe-link] rejects unsafe, relative and empty protocols', () => {
    for (const url of [
      'javascript:alert(1)',
      'data:text/html,<b>oi</b>',
      'vbscript:msgbox(1)',
      'file:///etc/passwd',
      'ftp://example.com',
      '/docs/DOC-1',
      'example.com',
      '//example.com',
      '',
      '   ',
    ])
      expect(safeDocLink(url), url).toBeNull();
  });

  it('[ui:editor-safe-link] spaces and mixed case do not get around the policy', () => {
    expect(safeDocLink('  https://example.com  ')).toBe('https://example.com');
    expect(safeDocLink('HtTpS://Example.com')).toBe('HtTpS://Example.com');
    expect(safeDocLink('JaVaScRiPt:alert(1)')).toBeNull();
    expect(safeDocLink(' javascript:alert(1)')).toBeNull();
    expect(safeDocLink('java\nscript:alert(1)')).toBeNull();
  });
});

describe('docPeersSentence', () => {
  const ana: DocPeer = { id: 'u-ana', name: 'Ana', self: false };
  const bruno: DocPeer = { id: 'u-bruno', name: 'Bruno', self: false };
  const elisa: DocPeer = { id: 'u-elisa', name: 'élisa', self: false };
  const me: DocPeer = { id: 'u-eu', name: 'John', self: true };

  it('[ui:tab-presence] with nobody, nothing; with only one other tab of yours, "You have this doc open in another tab"', () => {
    expect(docPeersSentence([])).toBeNull();
    expect(docPeersSentence([me])).toBe('You have this doc open in another tab');
  });

  it('[ui:tab-presence] one person in the singular; several in alphabetical order, with "you in another tab" at the end and the verb in the plural', () => {
    expect(docPeersSentence([bruno])).toBe('Bruno is in this doc');
    expect(docPeersSentence([bruno, ana])).toBe('Ana and Bruno are in this doc');
    expect(docPeersSentence([me, elisa, bruno, ana])).toBe('Ana, Bruno, élisa, and you in another tab are in this doc');
    expect(docPeersSentence([me, ana])).toBe('Ana and you in another tab are in this doc');
    expect(docPeersSentence([elisa])).toBe('Élisa is in this doc');
  });

  it('[ui:tab-presence] the avatars follow the order of the phrase: the other people in alphabetical order and you at the end', () => {
    expect(docPeersInOrder([me, elisa, bruno, ana]).map((peer) => peer.id)).toEqual(['u-ana', 'u-bruno', 'u-elisa', 'u-eu']);
    expect(docPeersInOrder([])).toEqual([]);
  });
});
