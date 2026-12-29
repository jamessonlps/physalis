import { it, expect, describe } from 'vitest';

import { decisionBody } from './golden';

describe('[web-api:golden-adapter] the golden set queue on the API', () => {

  it('[web-api:golden-adapter] the decision body: the cause only on accept and the trimmed note; an empty one is left out', () => {
    expect(decisionBody({ decision: 'accept', cause: 'context', note: '  was missing  ' })).toEqual({ decision: 'accept', cause: 'context', note: 'was missing' });
    expect(decisionBody({ decision: 'accept', cause: 'search', note: '   ' })).toEqual({ decision: 'accept', cause: 'search' });
    expect(decisionBody({ decision: 'reject', note: '' })).toEqual({ decision: 'reject' });
    expect(decisionBody({ decision: 'reject', note: 'mistake' })).toEqual({ decision: 'reject', note: 'mistake' });
  });
});
