import { beforeEach, describe, expect, it } from 'vitest';

import { buildDocActions } from './docs';
import { trashListOf } from './doc-trash-sim';
import { getState, mutate, resetState, tick } from './engine/store';
import { archivedDocItemsOf, docsOfLocation } from './selectors/docs';
import { buildTrashMutations } from './trash';
import * as trashStore from './trash-store';

const DAY = 24 * 60 * 60 * 1000;

beforeEach(() => {
  resetState();
  trashStore.resetTrash();
});

const visible = () => docsOfLocation(getState(), null).map((doc) => doc.id);
const archived = () => archivedDocItemsOf(getState()).map((item) => item.id);
const trashedDocs = () => trashListOf(getState(), trashStore.getTrashed()).flatMap((item) => (item.kind === 'doc' ? [[item.id, item.archived]] : []));

describe('[web:doc-archive-trash-mock] archiving and the Trash of docs in simulated mode', () => {
  it('[web:doc-archive-trash-mock] the seed has a doc in the Trash, mixed with the tasks, with its place and who deleted it', () => {
    const list = trashListOf(getState(), trashStore.getTrashed());
    const doc = list.find((item) => item.kind === 'doc');
    expect(doc).toMatchObject({ kind: 'doc', id: 'DOC-33', title: 'Old script draft', daysLeft: 28, archived: false });
    expect(doc?.kind === 'doc' ? doc.location : '').not.toBe('');
    expect(doc?.deletedBy.isCurrentUser).toBe(true);
    expect(visible()).not.toContain('DOC-33');
  });

  it('[web:doc-archive-trash-mock] archiving takes the doc out of the reads and into Archived; the archived one is refused, and the restore brings it back', async () => {
    const actions = buildDocActions();

    expect(await actions.archive('doc-view')).toMatchObject({ ok: true, ref: 'doc-view', revision: 2 });
    expect(visible()).not.toContain('doc-view');
    expect(archived()[0]).toBe('doc-view');
    expect(await actions.archive('doc-view')).toEqual({ ok: false, reason: 'already-archived' });
    expect(await actions.archive('DOC-33')).toEqual({ ok: false, reason: 'not-found' });

    expect(await actions.restore('doc-view')).toMatchObject({ ok: true });
    expect(visible()).toContain('doc-view');
  });

  it('[web:doc-archive-trash-mock] deleting sends the active doc and the archived one to the Trash; restoring brings each back to where it was', async () => {
    const actions = buildDocActions();
    const trash = buildTrashMutations();

    expect(await actions.delete('doc-view')).toMatchObject({ ok: true, ref: 'doc-view' });
    expect(await actions.delete('DOC-31')).toMatchObject({ ok: true, ref: 'DOC-31' });
    expect(await actions.delete('doc-view')).toEqual({ ok: false, reason: 'not-found' });
    expect(visible()).not.toContain('doc-view');
    expect(archived()).not.toContain('DOC-31');
    expect(trashedDocs()).toEqual([
      ['doc-view', false],
      ['DOC-31', true],
      ['DOC-33', false],
    ]);

    expect(await trash.restoreDoc('doc-view')).toMatchObject({ ok: true, ref: 'doc-view' });
    expect(await trash.restoreDoc('DOC-31')).toMatchObject({ ok: true, ref: 'DOC-31' });
    expect(visible()).toContain('doc-view');
    expect(archived()).toContain('DOC-31');
    expect(await trash.restoreDoc('doc-view')).toEqual({ ok: false, reason: 'not-in-trash' });
    expect(await trash.restoreDoc('DOC-99')).toEqual({ ok: false, reason: 'not-found' });
  });

  it('[web:doc-archive-trash-mock] restoring refuses the doc whose place is gone, and the expired doc is out of the Trash', async () => {
    const trash = buildTrashMutations();
    mutate((state) => ({
      ...state,
      trashedDocs: state.trashedDocs.map((entry) => ({ ...entry, doc: { ...entry.doc, location: { kind: 'space' as const, id: 'sp-vanished' } } })),
    }));
    expect(await trash.restoreDoc('DOC-33')).toEqual({ ok: false, reason: 'location-archived' });

    tick(new Date(Date.parse(getState().now) + 29 * DAY));
    expect(trashedDocs()).toEqual([]);
    expect(await trash.restoreDoc('DOC-33')).toEqual({ ok: false, reason: 'not-found' });
  });

  it('[web:doc-archive-trash-mock] deleting for good erases the doc of the Trash with its attachments; outside the Trash it is refused', async () => {
    const trash = buildTrashMutations();
    mutate((state) => ({
      ...state,
      attachments: [
        ...state.attachments,
        { id: 'at-doc', owner: { kind: 'doc', id: 'DOC-33' }, name: 'a.txt', mime: 'text/plain', sizeBytes: 1, status: 'ready', progress: 100, error: null, uploadedBy: state.currentActorId, at: state.now, previewUrl: null },
      ],
    }));

    expect(await trash.purgeDoc('doc-view')).toEqual({ ok: false, reason: 'not-in-trash' });
    expect(await trash.purgeDoc('DOC-33')).toEqual({ ok: true, ref: 'DOC-33' });
    expect(trashedDocs()).toEqual([]);
    expect(getState().attachments.some((attachment) => attachment.owner.id === 'DOC-33')).toBe(false);
    expect(await trash.purgeDoc('DOC-33')).toEqual({ ok: false, reason: 'not-found' });
  });
});
