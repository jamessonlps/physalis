import { DocVersionListItem } from '@physalis/contracts';
import type { Actor } from '@physalis/ui';
import { describe, expect, it } from 'vitest';

import { toDocVersionEntry } from '../mappers/doc-versions';
import { DOC_VERSION_UNDONE, docVersionLabel } from './doc-versions';

const you: Actor = { id: 'a1', name: 'John', kind: 'human', isCurrentUser: true };
const SELF = '00000000-0000-4000-8000-000000000101';

const item = (origin: unknown) =>
  DocVersionListItem.parse({
    id: '00000000-0000-4000-8000-000000000801',
    seq: 4,
    via: 'undo',
    authors: [{ id: SELF, name: 'John', kind: 'user' }],
    createdAt: '2026-11-30T12:00:00.000Z',
    updatedAt: '2026-11-30T12:00:00.000Z',
    summary: { added: 0, removed: 1, changed: 0 },
    origin,
    current: true,
  });

describe('[web-api:version-undo-label] the version of a session undo', () => {
  it('[web-api:version-undo-label] with the session it undid: "Undid the work period of <name>"', () => {
    expect(docVersionLabel({ source: 'undo', authors: [you], origin: { kind: 'session', sessionName: 'Obsidian import' } })).toBe('Undid the work period of Obsidian import');
  });

  it('[web-api:version-undo-label] without the session: "Undone"', () => {
    expect(docVersionLabel({ source: 'undo', authors: [you], origin: { kind: 'none' } })).toBe(DOC_VERSION_UNDONE);
    expect(DOC_VERSION_UNDONE).toBe('Undone');
  });

  it('[web-api:version-undo-label] the API version with the origin of the session goes to the list with the phrase', () => {
    const entry = toDocVersionEntry(item({ kind: 'session', sessionId: '00000000-0000-4000-8000-000000000301', sessionName: 'Review' }), SELF);
    expect(entry).toMatchObject({ source: 'undo', label: 'Undid the work period of Review', current: true, conversationId: null });
    expect(toDocVersionEntry(item({ kind: 'none' }), SELF).label).toBe('Undone');
  });
});
