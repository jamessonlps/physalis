import type { Actor } from '@physalis/ui';
import { describe, expect, it } from 'vitest';

import { activityPhrases, docLifecycleAction, RESTORED_DOC_VERSION_ACTION } from './activity';
import { DOC_VERSION_STILL_RESTORING, docVersionLabel, docVersionRefusalOf } from './doc-versions';

const you: Actor = { id: 'a1', name: 'John', kind: 'human', isCurrentUser: true };
const ana: Actor = { id: 'a2', name: 'Ana Ribeiro', kind: 'human' };
const agent: Actor = { id: 'a3', name: 'Claude Code', kind: 'agent' };

describe('[web-api:doc-versions-client] the phrases of the version history', () => {
  it('[web-api:doc-versions-client] the phrase of each version by where it came from', () => {
    const none = { kind: 'none' } as const;
    expect(docVersionLabel({ source: 'baseline', authors: [you], origin: none })).toBe('First saved version');
    expect(docVersionLabel({ source: 'editor', authors: [you], origin: none })).toBe('You');
    expect(docVersionLabel({ source: 'editor', authors: [ana], origin: none })).toBe('Ana Ribeiro');
    expect(docVersionLabel({ source: 'editor', authors: [you, ana], origin: none })).toBe('You and Ana Ribeiro');
    expect(docVersionLabel({ source: 'editor', authors: [], origin: none })).toBe('Edit in the editor');
    expect(docVersionLabel({ source: 'mcp', authors: [agent], origin: { kind: 'session', sessionName: 'Notes' } })).toBe('Agent Claude Code via MCP · connection Notes');
    expect(docVersionLabel({ source: 'mcp', authors: [agent], origin: none })).toBe('Agent Claude Code via MCP');
    expect(docVersionLabel({ source: 'mcp', authors: [], origin: none })).toBe('Agent via MCP');
    expect(docVersionLabel({ source: 'brain', authors: [agent], origin: { kind: 'brain' } })).toBe('Brain');
    expect(docVersionLabel({ source: 'restore', authors: [you], origin: { kind: 'restore', createdAt: '2026-10-25T16:02:00-03:00' } })).toBe('Restored the version from Oct 25, 2026 at 4:02 PM');
    expect(docVersionLabel({ source: 'restore', authors: [you], origin: none })).toBe('Restored a previous version');
    expect(docVersionLabel({ source: 'undo', authors: [you], origin: none })).toBe('Undone');
    expect(DOC_VERSION_STILL_RESTORING).toBe('Still restoring. The text changes when the server applies it.');
  });

  it('[web-api:doc-versions-client] the refusal of a failed restore by code; an unknown or absent code is the generic one', () => {
    expect(docVersionRefusalOf('changed_after')).toBe('changed_after');
    expect(docVersionRefusalOf('too_big')).toBe('too_big');
    expect(docVersionRefusalOf('something_new')).toBe('apply_failed');
    expect(docVersionRefusalOf(null)).toBe('apply_failed');
  });

  it('[web-api:doc-versions-client] the history of the doc says the restore of a version', () => {
    expect(docLifecycleAction('restore_doc_version')).toBe(RESTORED_DOC_VERSION_ACTION);
    expect(RESTORED_DOC_VERSION_ACTION).toBe('restored a doc version');
    expect(typeof activityPhrases).toBe('function');
  });
});
