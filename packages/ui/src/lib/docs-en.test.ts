import { forceLocale } from '@physalis/i18n/testing';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { DocEditor } from '#lib/domain';

forceLocale('en');
const lifecycle = await import('#lib/doc-lifecycle');
const versions = await import('#lib/doc-versions');
const editorContract = await import('#lib/doc-block-editor');
const references = await import('#lib/references');
const catalog = await import('../domain/doc-block-editor/catalog');
const presence = await import('#domain/doc-presence');
const { DocsScreen } = await import('#screens/docs-screen');
const { m } = await import('@physalis/i18n');

const peer = (name: string, self = false) => ({ id: name, name, self });
const editor = (name: string, kind: 'human' | 'agent', isCurrentUser = false): DocEditor => ({
  actor: { id: name, kind, name, isCurrentUser },
  since: '2026-11-30T12:00:00.000Z',
});
const textOf = (markup: string) => markup.replace(/<[^>]*>/g, '').replace(/&#x27;/g, "'");
const find = (query: string) => catalog.searchDocBlocks(catalog.DOC_BLOCK_CATALOG, query).map((entry) => entry.id);

describe('[i18n:docs-en] the docs texts in English', () => {
  it('[i18n:docs-en] words and docs counted with 0, 1 and 2', () => {
    expect([0, 1, 2].map((count) => m.docs.words({ count }))).toEqual(['0 words', '1 word', '2 words']);
    expect([0, 1, 2].map((count) => m.docs.count({ count }))).toEqual(['0 docs', '1 doc', '2 docs']);
  });

  it('[i18n:docs-en] "All docs" starts with the folders collapsed, and an open one shows five docs and says how many are left', () => {
    const folder = { id: 'intake', name: 'Intake', kind: 'folder' as const };
    const docs = Array.from({ length: 8 }, (_, index) => ({
      id: `DOC-${String(index)}`,
      title: `Note ${String(index)}`,
      location: [{ id: 'work', name: 'Work', kind: 'space' as const }, folder],
      excerpt: '',
      updatedAt: `2026-11-0${String(index + 1)}T12:00:00.000Z`,
      updatedBy: { id: 'you', kind: 'human' as const, name: 'You' },
      editors: [],
      source: null,
      wordCount: 0,
    }));
    const screen = (defaultToggled: string[]) => renderToStaticMarkup(
      createElement(DocsScreen, {
        state: 'ready',
        location: [],
        spaces: [{ id: 'work', name: 'Work', folders: [{ id: 'intake', name: 'Intake', lists: [] }], lists: [] }],
        docs,
        total: docs.length,
        query: '',
        onQueryChange: () => undefined,
        now: '2026-11-30T12:00:00.000Z',
        defaultToggled,
      }),
    );
    const markup = screen(['folder:intake']);

    expect(screen([])).not.toContain('Note');

    expect([...markup.matchAll(/Note \d/g)].map(([title]) => title)).toEqual(['Note 7', 'Note 6', 'Note 5', 'Note 4', 'Note 3']);
    expect(markup).toContain('aria-label="3 more docs in Intake"');
    expect([1, 2].map((count) => m.docs.moreDocs({ count }))).toEqual(['1 more doc', '2 more docs']);
    expect([1, 2].map((count) => m.docs.foundIn({ docs: m.docs.count({ count }), count }))).toEqual(['1 doc in 1 space', '2 docs in 2 spaces']);
  });

  it('[i18n:docs-en] the blocks a version touched and its accessible name', () => {
    expect(versions.docVersionChangesText({ added: 0, removed: 0, changed: 0 })).toBe('No changes');
    expect(versions.docVersionChangesText({ added: 1, removed: 0, changed: 0 })).toBe('+1 block');
    expect(versions.docVersionChangesText({ added: 1, removed: 1, changed: 0 })).toBe('+1 −1 blocks');
    expect(versions.docVersionRefusalText('changed_after')).toBe('The doc changed in this passage. Compare again.');
    expect(versions.DOC_VERSION_LOAD_MORE_LABEL).toBe('Load more');
  });

  it('[i18n:docs-en] archive, delete and the unavailable doc', () => {
    expect(lifecycle.docActionsLabel('DOC-12')).toBe('More actions for DOC-12');
    expect(lifecycle.deleteDocDescription()).toBe('The doc goes to Trash and disappears after 30 days. Until then, you can restore it.');
    expect(lifecycle.docUnavailableDescription('DOC-9')).toMatch(/^Doc DOC-9 may have been archived/);
    expect(lifecycle.docUnavailableDescription()).toMatch(/^This doc may have been archived/);
  });

  it('[i18n:docs-en] the state of the editor', () => {
    const status = { connection: 'connected' as const, synced: true, saved: true, savedAt: null };
    expect(editorContract.docBlockIndicator(status).label).toBe('Saved');
    expect(editorContract.docBlockIndicator({ ...status, connection: 'disconnected' }).label).toBe('Offline');
    expect(editorContract.docBlockIndicator({ ...status, savedAt: '2026-11-30T12:00:00.000Z' }).label).toMatch(/^Saved at /);
  });

  it('[i18n:docs-en] who has the doc open: the verb follows the people, and you alone get a sentence of your own', () => {
    expect(editorContract.docPeersSentence([])).toBeNull();
    expect(editorContract.docPeersSentence([peer('Ana')])).toBe('Ana is in this doc');
    expect(editorContract.docPeersSentence([peer('Ana'), peer('me', true)])).toBe('Ana and you in another tab are in this doc');
    expect(editorContract.docPeersSentence([peer('me', true)])).toBe('You have this doc open in another tab');
  });

  it('[i18n:docs-en] who is editing and which agent is writing', () => {
    const editing = (editors: DocEditor[]) => textOf(renderToStaticMarkup(createElement(presence.DocPresence, { editors })));
    expect(editing([editor('Ana', 'human')])).toContain('Ana is editing');
    expect(editing([editor('Codex', 'agent')])).toContain('Codex (agent) is editing');
    expect(editing([editor('Ana', 'human'), editor('Codex', 'agent')])).toContain('Ana and Codex (agent) are editing');
    const writing = (editors: DocEditor[]) => textOf(renderToStaticMarkup(createElement(presence.AgentEditingNotice, { editors })));
    expect(writing([editor('Codex', 'agent')])).toContain('Codex is writing in this doc since ');
    expect(writing([editor('Codex', 'agent'), editor('Claude', 'agent')])).toContain('are writing in this doc since ');
  });

  it('[i18n:docs-en] the references and the block menu', () => {
    expect(references.originMarks(['linked', 'mentions', 'mentioned_by']).map((mark) => mark.label)).toEqual(['Linked', 'Mentioned here', 'Mentions this task']);
    expect(references.unlinkLabel('DOC-1')).toBe('Unlink DOC-1');
    expect(catalog.DOC_BLOCK_GROUPS.map((group) => group.label)).toEqual(['Text', 'Lists', 'Insert']);
  });

  it('[i18n:docs-en] the block menu finds the words in English', () => {
    expect(find('heading 2')).toEqual(['h2']);
    expect(find('h2')).toEqual(['h2']);
    expect(find('task list')).toEqual(['todo']);
    expect(find('to-do list')).toEqual(['todo']);
    expect(find('ordered list')).toEqual(['ol']);
    expect(find('numbered list')).toEqual(['ol']);
    expect(find('code block')).toEqual(['code']);
    expect(find('table')).toEqual(['table']);
  });
});
