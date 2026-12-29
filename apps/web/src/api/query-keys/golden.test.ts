import { it, expect, describe } from 'vitest';

import { keysAffectedByGoldenDecision, goldenKeys } from './golden';
import { queryKeys } from './index';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';

describe('[web-api:golden-adapter] the golden set review queue in the API', () => {

  it('[web-api:golden-adapter] a decision invalidates all the tabs of the queue; each tab is a key under the prefix', () => {
    expect(keysAffectedByGoldenDecision(WS)).toEqual([queryKeys.goldenReview(WS)]);
    expect(goldenKeys.all(WS)).toEqual(['workspace', WS, 'golden-review']);
    expect(goldenKeys.list(WS, 'rejected')).toEqual(['workspace', WS, 'golden-review', 'rejected']);
  });
});
