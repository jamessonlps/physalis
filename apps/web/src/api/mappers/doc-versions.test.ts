import type { DocVersionListItem } from '@physalis/contracts';
import { DocVersionListItem as ItemSchema } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';

import { toDocVersionDetail, toDocVersionEntries, toDocVersionEntry } from './doc-versions';

const SELF = '019a0000-0000-7000-8000-000000009104';
const OTHER = '019a0000-0000-7000-8000-000000009105';
const SESSION = '019a0000-0000-7000-8000-000000009106';
const CONVERSATION = '019a0000-0000-7000-8000-000000009107';
const RESTORED = '019a0000-0000-7000-8000-000000009108';

function item(seq: number, patch: Record<string, unknown>): DocVersionListItem {
  return ItemSchema.parse({
    id: `019a0000-0000-7000-8000-00000000920${String(seq)}`,
    seq,
    via: 'editor',
    authors: [{ id: SELF, name: 'John', kind: 'user' }],
    createdAt: '2026-11-30T10:00:00.000Z',
    updatedAt: '2026-11-30T10:05:00.000Z',
    summary: { added: 1, removed: 2, changed: 3 },
    origin: { kind: 'none' },
    current: false,
    ...patch,
  });
}

describe('[web-api:doc-versions-client] the contract of the history to the model of the screens', () => {
  it('[web-api:doc-versions-client] each origin gives its phrase; the reader is "You"; only the Brain carries the conversation', () => {
    const entries = toDocVersionEntries(
      [
        {
          items: [
            item(5, { via: 'brain', authors: [{ id: OTHER, name: 'Brain', kind: 'agent' }], origin: { kind: 'brain', conversationId: CONVERSATION, messageId: null }, current: true }),
            item(4, { via: 'restore', origin: { kind: 'restore', versionId: RESTORED, seq: 1, createdAt: '2026-11-29T13:00:00.000Z' } }),
            item(3, { via: 'mcp', authors: [{ id: OTHER, name: 'Codex', kind: 'agent' }], origin: { kind: 'session', sessionId: SESSION, sessionName: 'Notes' } }),
          ],
          nextCursor: 'x',
          current: null,
        },
        { items: [item(1, { via: 'baseline' })], nextCursor: null, current: null },
      ],
      SELF,
    );
    expect(entries.map((entry) => [entry.seq, entry.source, entry.label, entry.current, entry.conversationId])).toEqual([
      [5, 'brain', 'Brain', true, CONVERSATION],
      [4, 'restore', 'Restored the version from Nov 29, 2026 at 10:00 AM', false, null],
      [3, 'mcp', 'Agent Codex via MCP · connection Notes', false, null],
      [1, 'baseline', 'First saved version', false, null],
    ]);
    expect(toDocVersionEntry(item(2, {}), SELF)).toMatchObject({ label: 'You', changes: { added: 1, removed: 2, changed: 3 }, authors: [{ id: SELF, isCurrentUser: true }] });
    expect(toDocVersionEntry(item(2, {}), null).label).toBe('John');
  });

  it('[web-api:doc-versions-client] a version read keeps its text, its comparison and its passages', () => {
    const detail = toDocVersionDetail(
      {
        version: item(2, {}),
        contentMd: 'A.\n',
        blocks: [{ id: 'b1', markdown: 'A.' }],
        compare: 'previous',
        comparedWith: null,
        hunks: [{ id: 'p:0123456789abcdef', kind: 'added', before: [], after: [{ id: 'b1', markdown: 'A.' }] }],
      },
      SELF,
    );
    expect(detail).toMatchObject({ contentMd: 'A.\n', compare: 'previous', comparedWith: null, hunks: [{ id: 'p:0123456789abcdef', kind: 'added', after: [{ markdown: 'A.' }] }] });
  });
});
