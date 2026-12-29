import { beforeEach, describe, expect, it } from 'vitest';

import { buildDocActions } from './docs';
import { archivedDocItemsOf, archivedDocsMatching, docsOfLocation } from './selectors/docs';
import { getState, mutate, resetState } from './engine/store';

beforeEach(() => {
  resetState();
});

const refs = () => archivedDocItemsOf(getState()).map((item) => item.id);

describe('[web:archived-docs-mock] the archived docs in simulated mode', () => {
  it('[web:archived-docs-mock] the seed has two archived docs, from the newest to the oldest, one by you and one by an agent, with the location they came from', () => {
    const items = archivedDocItemsOf(getState());

    expect(items.map((item) => [item.id, item.title])).toEqual([
      ['DOC-31', 'Draft of the partnership contract'],
      ['DOC-32', 'Notes from the import session'],
    ]);
    expect(items.map((item) => item.archivedBy.kind)).toEqual(['human', 'agent']);
    expect(items[0]?.archivedBy.isCurrentUser).toBe(true);
    expect(items[1]?.archivedBy.isCurrentUser).toBeUndefined();
    expect(items[0]?.location.map((segment) => segment.kind)).toEqual(['space']);
    expect(items[1]?.location.map((segment) => segment.kind)).toEqual(['space', 'folder', 'list']);
    expect((items[0]?.archivedAt ?? '') > (items[1]?.archivedAt ?? '')).toBe(true);
    const visible = docsOfLocation(getState(), null).map((doc) => doc.id);
    expect(visible).not.toContain('DOC-31');
    expect(visible).not.toContain('DOC-32');
  });

  it('[web:archived-docs-mock] the search matches the ref and the title without accent or case, all the terms together; without a search, all of them', () => {
    const all = archivedDocItemsOf(getState());

    expect(archivedDocsMatching(all, '')).toHaveLength(2);
    expect(archivedDocsMatching(all, '   ')).toHaveLength(2);
    expect(archivedDocsMatching(all, 'doc-31').map((item) => item.id)).toEqual(['DOC-31']);
    expect(archivedDocsMatching(all, 'SÉSSION').map((item) => item.id)).toEqual(['DOC-32']);
    expect(archivedDocsMatching(all, 'import session').map((item) => item.id)).toEqual(['DOC-32']);
    expect(archivedDocsMatching(all, 'contract session')).toEqual([]);
    expect(archivedDocsMatching(all, 'none-of-this')).toEqual([]);
  });

  it('[web:archived-docs-mock] restoring moves the doc back to the docs, with its text, and it disappears from the archived ones', async () => {
    const before = getState().archivedDocs.find((entry) => entry.doc.id === 'DOC-31');
    const actions = buildDocActions();

    const result = await actions.restore('DOC-31');

    expect(result).toEqual({ ok: true, ref: 'DOC-31', revision: 2 });
    expect(refs()).toEqual(['DOC-32']);
    const restored = getState().docs.find((doc) => doc.id === 'DOC-31');
    expect(restored).toMatchObject({ title: 'Draft of the partnership contract', contentMd: before?.doc.contentMd, location: before?.doc.location });
    expect(restored?.updatedBy).toBe(getState().currentActorId);
    expect(docsOfLocation(getState(), null).map((doc) => doc.id)).toContain('DOC-31');
  });

  it('[web:archived-docs-mock] restoring again, or a doc that is not archived, is not-found, and nothing changes', async () => {
    const actions = buildDocActions();
    await actions.restore('DOC-31');
    const after = getState().docs.length;

    expect(await actions.restore('DOC-31')).toEqual({ ok: false, reason: 'not-found' });
    expect(await actions.restore('doc-view')).toEqual({ ok: false, reason: 'not-found' });
    expect(await actions.restore('DOC-999')).toEqual({ ok: false, reason: 'not-found' });
    expect(getState().docs).toHaveLength(after);
    expect(refs()).toEqual(['DOC-32']);
  });

  it('[web:archived-docs-mock] a doc whose location no longer exists is location-archived and stays archived; without a location, the item has an empty path', async () => {
    mutate((state) => ({
      ...state,
      archivedDocs: state.archivedDocs.map((entry) => (entry.doc.id === 'DOC-31' ? { ...entry, doc: { ...entry.doc, location: { kind: 'space' as const, id: 'sp-vanished' } } } : entry)),
    }));

    expect(archivedDocItemsOf(getState()).find((item) => item.id === 'DOC-31')?.location).toEqual([]);
    expect(await buildDocActions().restore('DOC-31')).toEqual({ ok: false, reason: 'location-archived' });
    expect(refs()).toEqual(['DOC-31', 'DOC-32']);
    expect(getState().docs.map((doc) => doc.id)).not.toContain('DOC-31');
  });
});
