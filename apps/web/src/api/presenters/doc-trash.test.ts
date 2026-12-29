import { ActivityEntry } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';

import { activityPhrases, docLifecycleAction, nameLookup } from './activity';
import {
  archiveDocRefusalText,
  deleteDocRefusalText,
  DOC_ALREADY_ARCHIVED_TEXT,
  DOC_GONE_TEXT,
  DOC_LOCATION_ARCHIVED_TEXT,
  DOC_NOT_IN_TRASH_TEXT,
  purgeDocRefusalText,
  restoreDocFromTrashRefusalText,
} from './doc-trash';

const ID = '00000000-0000-4000-8000-0000000000';
const LOOKUP = nameLookup([], { get: () => ({ name: 'Ana' }) });
const FAILED = { ok: false, reason: 'failed', traceId: 'abc' } as const;

function entry(operation: string) {
  return ActivityEntry.parse({
    id: `${ID}02`,
    operation,
    revision: 2,
    createdAt: '2026-11-27T13:00:00.000Z',
    actor: { id: `${ID}01`, kind: 'user', name: 'Ana' },
    session: null,
    changes: [],
    detail: null,
  });
}

describe('[web-api:doc-archive-trash-client] the history phrases and the refusal texts of the doc lifecycle', () => {
  it('[web-api:doc-archive-trash-client] the history says "archived the doc", "moved the doc to Trash" and "restored the doc from Trash"', () => {
    const action = (operation: string) => activityPhrases(entry(operation), LOOKUP).map((phrase) => phrase.action);
    expect(action('archive_doc')).toEqual(['archived the doc']);
    expect(action('delete_doc')).toEqual(['moved the doc to Trash']);
    expect(action('restore_doc_from_trash')).toEqual(['restored the doc from Trash']);
    expect(action('restore_doc')).toEqual(['restored the doc']);
    expect(action('purge_doc')).toEqual(['permanently deleted the doc']);
    expect(docLifecycleAction('archive_task')).toBeNull();
    expect(action('reorder_task')).toEqual(['changed the task position']);
  });

  it('[web-api:doc-archive-trash-client] each refusal has its text, and failed has none', () => {
    expect(archiveDocRefusalText({ ok: false, reason: 'not-found' })).toBe(DOC_GONE_TEXT);
    expect(archiveDocRefusalText({ ok: false, reason: 'already-archived' })).toBe(DOC_ALREADY_ARCHIVED_TEXT);
    expect(archiveDocRefusalText(FAILED)).toBeNull();
    expect(deleteDocRefusalText({ ok: false, reason: 'not-found' })).toBe(DOC_GONE_TEXT);
    expect(deleteDocRefusalText(FAILED)).toBeNull();
    expect(restoreDocFromTrashRefusalText({ ok: false, reason: 'not-found' })).toBe(DOC_NOT_IN_TRASH_TEXT);
    expect(restoreDocFromTrashRefusalText({ ok: false, reason: 'not-in-trash' })).toBe(DOC_NOT_IN_TRASH_TEXT);
    expect(restoreDocFromTrashRefusalText({ ok: false, reason: 'location-archived' })).toBe(DOC_LOCATION_ARCHIVED_TEXT);
    expect(restoreDocFromTrashRefusalText(FAILED)).toBeNull();
    expect(purgeDocRefusalText({ ok: false, reason: 'not-in-trash' })).toBe(DOC_NOT_IN_TRASH_TEXT);
    expect(purgeDocRefusalText({ ok: false, reason: 'not-found' })).toBe(DOC_NOT_IN_TRASH_TEXT);
    expect(purgeDocRefusalText(FAILED)).toBeNull();
  });
});
