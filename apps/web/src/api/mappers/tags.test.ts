import { it, expect, describe } from 'vitest';

import { toTag, toTagUsage } from './tags';

const TAG_A = '00000000-0000-4000-8000-000000000a01';

describe('[web-api:tags] tags client', () => {

  it('[web-api:tags] the adapters copy only the tag fields and the usage', () => {
    expect(toTag({ id: TAG_A, name: 'backend', color: 'blue', ...{ extra: 1 } })).toEqual({ id: TAG_A, name: 'backend', color: 'blue' });
    expect(toTagUsage({ id: TAG_A, name: 'backend', color: 'blue', taskCount: 4, ...{ extra: 1 } })).toEqual({ id: TAG_A, name: 'backend', color: 'blue', taskCount: 4 });
  });
});
