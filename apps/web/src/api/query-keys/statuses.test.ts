import { it, expect, describe } from 'vitest';

import { queryKeys } from './index';
import { statusKeys, keysAffectedByStatusWrite } from './statuses';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const LIST = '00000000-0000-4000-8000-000000000201';
const OTHER_LIST = '00000000-0000-4000-8000-000000000202';

describe('[web-api:status-adapter] client for the statuses of a list', () => {

  it('[web-api:status-adapter] the key for the statuses of a list sits under the hierarchy, and a status write re-reads the whole workspace', () => {
    expect(statusKeys.list(WS, LIST)).toEqual(['workspace', WS, 'hierarchy', 'statuses', LIST]);
    expect(statusKeys.list(WS, LIST).slice(0, 3)).toEqual(queryKeys.hierarchy(WS));
    expect(statusKeys.list(WS, LIST)).not.toEqual(statusKeys.list(WS, OTHER_LIST));
    expect(keysAffectedByStatusWrite(WS)).toEqual([queryKeys.workspace(WS)]);
  });
});
