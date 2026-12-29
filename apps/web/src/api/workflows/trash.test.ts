import { it, expect, describe } from 'vitest';

import { trashIsStale } from './trash';

describe('[web-api:trash-client] the four "Trash" routes', () => {

  it('[web-api:trash-client] only "does not exist" and "is not in the Trash" leave the old "Trash" stale', () => {
    expect(trashIsStale({ reason: 'not-found' })).toBe(true);
    expect(trashIsStale({ reason: 'not-in-trash' })).toBe(true);
    for (const reason of ['conflict', 'list-gone', 'parent-in-trash', 'failed']) expect(trashIsStale({ reason }), reason).toBe(false);
  });
});
