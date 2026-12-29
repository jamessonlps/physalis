import { it, expect, describe } from 'vitest';

import { captureFailureMessage, CAPTURE_LIST_GONE } from './quick-capture';

const describeFailure = (traceId: string | null) => (traceId === null ? 'general' : `general ${traceId}`);

describe('[web-api:quick-capture] quick capture in the API mode', () => {

  it('[web-api:quick-capture] the list that no longer exists and the general failure give different sentences, the general one with the trace', () => {
    expect(captureFailureMessage({ reason: 'not-found' }, describeFailure)).toBe(CAPTURE_LIST_GONE);
    expect(CAPTURE_LIST_GONE).toBe('The chosen list no longer exists. Nothing was created; choose another list.');
    expect(captureFailureMessage({ reason: 'failed', traceId: 'abc123' }, describeFailure)).toBe('general abc123');
    expect(captureFailureMessage({ reason: 'failed', traceId: null }, describeFailure)).toBe('general');
  });
});
