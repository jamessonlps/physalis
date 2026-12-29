import { it, expect, describe } from 'vitest';

import {
  deleteRefusalText,
  DELETE_CONFLICT_TEXT,
  DELETE_NOT_FOUND_TEXT,
  restoreFromTrashRefusalText,
  NOT_IN_TRASH_TEXT,
  PARENT_IN_TRASH_TEXT,
  LIST_GONE_TEXT,
  purgeRefusalText,
} from './trash';

const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';

describe('[web-api:trash-client] the four "Trash" routes', () => {

  it('[web-api:trash-client] the text of each refusal: the route’s sentences; failed has no text (the caller shows the trace)', () => {
    expect(deleteRefusalText({ ok: false, reason: 'conflict' })).toBe(DELETE_CONFLICT_TEXT);
    expect(deleteRefusalText({ ok: false, reason: 'not-found' })).toBe(DELETE_NOT_FOUND_TEXT);
    expect(restoreFromTrashRefusalText({ ok: false, reason: 'list-gone' })).toBe('The source list no longer exists.');
    expect(restoreFromTrashRefusalText({ ok: false, reason: 'not-in-trash' })).toBe('This task already left Trash.');
    expect(restoreFromTrashRefusalText({ ok: false, reason: 'not-found' })).toBe(NOT_IN_TRASH_TEXT);
    expect(restoreFromTrashRefusalText({ ok: false, reason: 'parent-in-trash' })).toBe(PARENT_IN_TRASH_TEXT);
    expect(PARENT_IN_TRASH_TEXT).toBe('The parent task is also in Trash. Restore it first.');
    expect(LIST_GONE_TEXT).toBe('The source list no longer exists.');
    expect(purgeRefusalText({ ok: false, reason: 'not-in-trash' })).toBe(NOT_IN_TRASH_TEXT);
    expect(purgeRefusalText({ ok: false, reason: 'not-found' })).toBe(NOT_IN_TRASH_TEXT);
    const failed = { ok: false, reason: 'failed', traceId: TRACE } as const;
    expect(deleteRefusalText(failed)).toBeNull();
    expect(restoreFromTrashRefusalText(failed)).toBeNull();
    expect(purgeRefusalText(failed)).toBeNull();
  });
});
