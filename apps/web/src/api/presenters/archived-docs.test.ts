import { it, expect, describe } from 'vitest';

import { restoreDocRefusalText } from './archived-docs';

const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';

describe('[web-api:restore-doc] restoring an archived doc', () => {

  it('[web-api:restore-doc] each refusal has its own text; failed has no text of its own (the caller shows the trace)', () => {
    expect(restoreDocRefusalText({ ok: false, reason: 'not-found' })).toBe('The doc no longer exists.');
    expect(restoreDocRefusalText({ ok: false, reason: 'not-archived' })).toBe('The doc was already restored.');
    expect(restoreDocRefusalText({ ok: false, reason: 'location-archived' })).toBe(
      "The doc's place is archived. While it stays archived, the doc can't come back.",
    );
    expect(restoreDocRefusalText({ ok: false, reason: 'failed', traceId: TRACE })).toBeNull();
  });
});
