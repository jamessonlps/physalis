import { it, expect, describe } from 'vitest';

import { archiveRefusalText, restoreRefusalText } from './archive';

const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';

describe('[web-api:archive-refusals] the text of each refusal', () => {
  it('[web-api:archive-refusals] each refusal to archive has its own text; failed has no text of its own (the caller shows the trace)', () => {
    expect(archiveRefusalText({ ok: false, reason: 'not-found' })).toBe('The task no longer exists or is already archived.');
    expect(archiveRefusalText({ ok: false, reason: 'already-archived' })).toBe('The task was already archived.');
    expect(archiveRefusalText({ ok: false, reason: 'conflict' })).toBe('The task changed while you were looking at it. Open it again and try to archive.');
    expect(archiveRefusalText({ ok: false, reason: 'failed', traceId: TRACE })).toBeNull();
  });

  it('[web-api:archive-refusals] each refusal to restore has its own text; failed has no text of its own', () => {
    expect(restoreRefusalText({ ok: false, reason: 'not-found' })).toBe('The task no longer exists.');
    expect(restoreRefusalText({ ok: false, reason: 'not-archived' })).toBe('The task was already restored.');
    expect(restoreRefusalText({ ok: false, reason: 'parent-archived' })).toBe('The parent task is still archived. Restore the parent first.');
    expect(restoreRefusalText({ ok: false, reason: 'failed', traceId: null })).toBeNull();
  });
});
