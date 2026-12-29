import { it, expect, describe } from 'vitest';

import { keysAffectedByBulkWrite } from './bulk';
import { keysOfFieldCatalog } from './field';
import { keysAffectedByTaskWrite } from './index';
import { keysOfTagCatalog } from './tag';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';

describe('[web-api:batch-wired] the bulk action wired in API mode', () => {
  it('[web-api:batch-wired] re-reading the bulk action covers tasks, tags and fields', () => {
    expect(keysAffectedByBulkWrite(WS)).toEqual([...keysAffectedByTaskWrite(WS), ...keysOfTagCatalog(WS), ...keysOfFieldCatalog(WS)]);
    expect(keysAffectedByBulkWrite(WS).length).toBeGreaterThan(keysAffectedByTaskWrite(WS).length + 1);
  });
});
