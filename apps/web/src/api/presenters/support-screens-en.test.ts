import { forceLocale } from '@physalis/i18n/testing';
import { describe, expect, it } from 'vitest';

forceLocale('en');
const { m } = await import('@physalis/i18n');
const { planDecisionNotice } = await import('./plans');
const { archiveRefusalText, restoreRefusalText } = await import('./archive');
const { restoreDocRefusalText } = await import('./archived-docs');
const { archiveDocRefusalText, deleteDocRefusalText, restoreDocFromTrashRefusalText, purgeDocRefusalText } = await import('./doc-trash');
const { deleteRefusalText, restoreFromTrashRefusalText, purgeRefusalText } = await import('./trash');
const { partialRetryTitle, IMPORT_ERROR_TEXT } = await import('./imports');

describe('[i18n:support-screens-en] the refusals and notices of the support screens in English', () => {
  it('[i18n:support-screens-en] approvals: each decision shows its notice, with the title and the sentence', () => {
    expect(planDecisionNotice('approve', { ok: true, changed: true, state: 'applied' })).toEqual({
      tone: 'success',
      title: 'Plan applied',
      description: 'All operations were applied.',
      traceId: null,
    });
    expect(planDecisionNotice('reject', { ok: true, changed: true, state: 'rejected' })).toMatchObject({
      tone: 'info',
      title: 'Plan rejected',
      description: 'Nothing was changed.',
    });
    expect(planDecisionNotice('approve', { ok: true, changed: false, state: 'applied' })).toMatchObject({
      title: 'The plan was already decided',
      description: 'See the result on the page.',
    });
    expect(planDecisionNotice('approve', { ok: false, reason: 'not-found' })).toMatchObject({
      title: "The plan isn't available anymore",
      description: 'Go back to Approvals.',
    });
    expect(planDecisionNotice('approve', { ok: false, reason: 'failed', traceId: 'trace-1' })).toEqual({
      tone: 'error',
      title: m.approvals.decideFailedTitle,
      description: null,
      traceId: 'trace-1',
    });
    expect(planDecisionNotice('approve', { ok: true, changed: true, state: 'expired' })).toMatchObject({ tone: 'error', title: m.approvals.planExpiredTitle });
    expect(planDecisionNotice('approve', { ok: true, changed: true, state: 'conflict' })).toMatchObject({ tone: 'error', title: m.approvals.conflictTitle });
    expect(planDecisionNotice('approve', { ok: true, changed: true, state: 'failed' })).toMatchObject({ tone: 'error', title: m.approvals.applyFailedTitle });
    expect(planDecisionNotice('approve', { ok: true, changed: true, state: 'pending' })).toMatchObject({ tone: 'info', title: m.approvals.alreadyDecidedTitle });
    expect(planDecisionNotice('approve', { ok: true, changed: true, state: 'rejected' })).toMatchObject({ tone: 'info', title: m.approvals.alreadyDecidedTitle });
  });

  it('[i18n:support-screens-en] trash and archive: the refusal of each action names what is left to do, and a failure has no text of its own', () => {
    expect(archiveRefusalText({ ok: false, reason: 'not-found' })).toBe(m.trash.archiveNotFound);
    expect(archiveRefusalText({ ok: false, reason: 'already-archived' })).toBe(m.trash.archiveAlready);
    expect(archiveRefusalText({ ok: false, reason: 'conflict' })).toBe(m.trash.archiveConflict);
    expect(archiveRefusalText({ ok: false, reason: 'failed', traceId: 'x' })).toBeNull();

    expect(restoreRefusalText({ ok: false, reason: 'not-found' })).toBe(m.trash.restoreNotFound);
    expect(restoreRefusalText({ ok: false, reason: 'not-archived' })).toBe(m.trash.restoreNotArchived);
    expect(restoreRefusalText({ ok: false, reason: 'parent-archived' })).toBe(m.trash.restoreParentArchived);
    expect(restoreRefusalText({ ok: false, reason: 'failed', traceId: 'x' })).toBeNull();

    expect(deleteRefusalText({ ok: false, reason: 'not-found' })).toBe(m.trash.deleteNotFound);
    expect(deleteRefusalText({ ok: false, reason: 'conflict' })).toBe(m.trash.deleteConflict);
    expect(deleteRefusalText({ ok: false, reason: 'failed', traceId: 'x' })).toBeNull();

    expect(restoreFromTrashRefusalText({ ok: false, reason: 'not-found' })).toBe(m.trash.notInTrash);
    expect(restoreFromTrashRefusalText({ ok: false, reason: 'not-in-trash' })).toBe(m.trash.notInTrash);
    expect(restoreFromTrashRefusalText({ ok: false, reason: 'list-gone' })).toBe(m.trash.listGone);
    expect(restoreFromTrashRefusalText({ ok: false, reason: 'parent-in-trash' })).toBe(m.trash.parentInTrash);
    expect(restoreFromTrashRefusalText({ ok: false, reason: 'failed', traceId: 'x' })).toBeNull();

    expect(purgeRefusalText({ ok: false, reason: 'not-found' })).toBe('This task already left Trash.');
    expect(purgeRefusalText({ ok: false, reason: 'not-in-trash' })).toBe('This task already left Trash.');
    expect(purgeRefusalText({ ok: false, reason: 'failed', traceId: 'x' })).toBeNull();
  });

  it('[i18n:support-screens-en] docs: archive, restore, delete and purge refusals each read in English', () => {
    expect(archiveDocRefusalText({ ok: false, reason: 'not-found' })).toBe(m.trash.docGone);
    expect(archiveDocRefusalText({ ok: false, reason: 'already-archived' })).toBe(m.trash.docAlreadyArchived);
    expect(archiveDocRefusalText({ ok: false, reason: 'failed', traceId: 'x' })).toBeNull();

    expect(deleteDocRefusalText({ ok: false, reason: 'failed', traceId: 'x' })).toBeNull();
    expect(purgeDocRefusalText({ ok: false, reason: 'not-found' })).toBe('This doc already left Trash.');
    expect(purgeDocRefusalText({ ok: false, reason: 'not-in-trash' })).toBe('This doc already left Trash.');
    expect(purgeDocRefusalText({ ok: false, reason: 'failed', traceId: 'x' })).toBeNull();

    expect(restoreDocFromTrashRefusalText({ ok: false, reason: 'not-found' })).toBe(m.trash.docNotInTrash);
    expect(restoreDocFromTrashRefusalText({ ok: false, reason: 'not-in-trash' })).toBe(m.trash.docNotInTrash);
    expect(restoreDocFromTrashRefusalText({ ok: false, reason: 'location-archived' })).toBe(m.trash.docLocationArchivedRestore);
    expect(restoreDocFromTrashRefusalText({ ok: false, reason: 'failed', traceId: 'x' })).toBeNull();

    expect(restoreDocRefusalText({ ok: false, reason: 'not-found' })).toBe(m.trash.docRestoreNotFound);
    expect(restoreDocRefusalText({ ok: false, reason: 'not-archived' })).toBe(m.trash.docRestoreNotArchived);
    expect(restoreDocRefusalText({ ok: false, reason: 'location-archived' })).toBe(m.trash.docLocationArchived);
    expect(restoreDocRefusalText({ ok: false, reason: 'failed', traceId: 'x' })).toBeNull();
  });

  it('[i18n:support-screens-en] imports: the partial retry title counts in English and each error code reads as one sentence', () => {
    expect(partialRetryTitle(1, 2)).toBe('1 imported, 2 still failing');
    expect(partialRetryTitle(0, 1)).toBe('0 imported, 1 still failing');
    expect(IMPORT_ERROR_TEXT.quota_exhausted).toBe('The old session limit ran out before this note.');
    expect(IMPORT_ERROR_TEXT.other).toBe('The note was not imported.');
    expect(Object.values(IMPORT_ERROR_TEXT).every((text) => text.endsWith('.'))).toBe(true);
    expect(m.imports.noneImported).toBe('No notes were imported');
  });
});
