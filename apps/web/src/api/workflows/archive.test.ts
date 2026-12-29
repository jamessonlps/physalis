import { it, expect, describe } from 'vitest';

import { ARCHIVED_SEARCH_DEBOUNCE_MS } from './archive';

describe('[web-api:archived-pagination] pages of the archived list', () => {

  it('[web-api:archived-pagination] the search waits 250 ms after the last keystroke before going to the server', () => {
    expect(ARCHIVED_SEARCH_DEBOUNCE_MS).toBe(250);
  });
});
