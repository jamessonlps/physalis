import { describe, expect, it } from 'vitest';

import { captureListId } from './capture-list';

const LISTS = [{ id: 'l-first' }, { id: 'l-second' }];

describe('[web-api:quick-capture] the list of the quick capture', () => {
  it('[web-api:e2e-finding-capture-default-list] with no lists yet there is no list, and the default one shows up when they arrive', () => {
    expect(captureListId(null, null, [])).toBeNull();
    expect(captureListId(null, 'l-second', LISTS)).toBe('l-second');
    expect(captureListId(null, null, LISTS)).toBe('l-first');
  });

  it('[web-api:e2e-finding-capture-default-list] the list the person picked stays when the default one changes', () => {
    expect(captureListId('l-second', 'l-first', LISTS)).toBe('l-second');
  });
});
