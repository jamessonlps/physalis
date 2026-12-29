import type { Actor } from '@physalis/ui';
import { DOC_TASK_LINKS_MAX, MeResponse, ReferencedItem, TASK_DOC_LINKS_MAX } from '@physalis/contracts';
import { forceLocale } from '@physalis/i18n/testing';
import { describe, expect, it } from 'vitest';

forceLocale('en');
const versions = await import('./doc-versions');
const references = await import('./item-references');
const { toDocMentionCandidate } = await import('../realtime/collab-mention');
const { publishedIdentity } = await import('../realtime/collab-presence');

const person = (name: string, isCurrentUser = false): Actor => ({ id: name, kind: 'human', name, isCurrentUser });
const label = (source: Parameters<typeof versions.docVersionLabel>[0]['source'], authors: Actor[], origin: Parameters<typeof versions.docVersionLabel>[0]['origin'] = { kind: 'none' }) =>
  versions.docVersionLabel({ source, authors, origin });

describe('[i18n:docs-en] the presenters of the docs in English', () => {
  it('[i18n:docs-en] the phrase of each version', () => {
    expect(label('baseline', [])).toBe('First saved version');
    expect(label('editor', [])).toBe('Edit in the editor');
    expect(label('editor', [person('Ana', true)])).toBe('You');
    expect(label('editor', [person('Ana', true), person('Bruno')])).toBe('You and Bruno');
    expect(label('mcp', [])).toBe('Agent via MCP');
    expect(label('mcp', [person('Codex')], { kind: 'session', sessionName: 'Notes' })).toBe('Agent Codex via MCP · connection Notes');
    expect(label('brain', [])).toBe('Brain');
    expect(label('restore', [], { kind: 'restore', createdAt: '2026-11-30T14:32:00.000Z' })).toMatch(/^Restored the version from Nov 30, 2026 at /);
    expect(label('restore', [])).toBe('Restored a previous version');
    expect(label('undo', [], { kind: 'session', sessionName: 'Notes' })).toBe('Undid the work period of Notes');
    expect(label('undo', [], { kind: 'brain' })).toBe("Undid Brain's edit");
    expect(label('undo', [])).toBe('Undone');
    expect(versions.DOC_VERSION_STILL_RESTORING).toBe('Still restoring. The text changes when the server applies it.');
    expect(versions.DOC_VERSION_UNCHANGED_TEXT).toBe('This version has the same text as the current one.');
  });

  it('[i18n:docs-en] links between a task and a doc: toasts and refusals change with the side', () => {
    expect(references.docLinkedToast('task', 'DOC-1')).toEqual({ title: 'Doc linked', description: 'DOC-1' });
    expect(references.docLinkedToast('doc', 'TASK-1')).toEqual({ title: 'Task linked', description: 'TASK-1' });
    expect(references.docUnlinkedToast('task', 'DOC-1').title).toBe('Doc unlinked');
    expect(references.docUnlinkedToast('doc', 'TASK-1').title).toBe('Task unlinked');
    expect(references.docLinkRefusalText('already-linked', 'task')).toBe('This doc is already linked to this task');
    expect(references.docLinkRefusalText('already-linked', 'doc')).toBe('This task is already linked to this doc');
    expect(references.docLinkRefusalText('limit', 'task')).toBe(`This task already has ${TASK_DOC_LINKS_MAX.toLocaleString('en-US')} linked docs`);
    expect(references.docLinkRefusalText('limit', 'doc')).toBe(`This doc already has ${DOC_TASK_LINKS_MAX.toLocaleString('en-US')} linked tasks`);
    expect(references.docLinkRefusalText('task-archived', 'doc')).toBe('The task is archived');
    expect(references.docLinkRefusalText('missing', 'task')).toBe("The doc no longer exists");
    expect(references.docLinkRefusalText('missing', 'doc')).toBe("The task no longer exists");
    expect(references.DOC_LINK_FAILED_TITLE).toBe("The link wasn't saved");
    expect(references.DOC_UNLINK_FAILED_TITLE).toBe("The link wasn't removed");
  });

  it('[i18n:docs-en] an untitled doc and a person without a name in the workspace', () => {
    const item = ReferencedItem.parse({ kind: 'doc', id: '00000000-0000-4000-8000-0000000009a1', ref: 'DOC-3', title: ' ', location: { kind: 'list', id: '00000000-0000-4000-8000-0000000000c1' } });
    expect(toDocMentionCandidate(item)).toEqual({ ref: 'DOC-3', title: 'Untitled' });
    const me = MeResponse.parse({
      user: { id: '0b7a3f1e-3c1d-4f7a-9a52-1c2d3e4f5a6b', email: 'dev@physalis.local', timezone: 'America/Sao_Paulo', locale: 'en' },
      workspaces: [{ id: '7c9e6679-7425-40de-944b-e07fc1f90ae7', name: 'Personal', role: 'owner', actor: null }],
    });
    expect(publishedIdentity(me)?.name).toBe('No name');
  });
});
