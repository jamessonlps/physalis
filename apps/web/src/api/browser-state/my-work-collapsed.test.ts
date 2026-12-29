import { describe, expect, it } from 'vitest';

import {
  browserMyWorkStorage,
  MY_WORK_COLLAPSED_DEFAULT,
  MY_WORK_COLLAPSED_KEY_PREFIX,
  readMyWorkCollapsed,
  writeMyWorkCollapsed,
  type MyWorkStorage,
} from './my-work-collapsed';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const OTHER_WS = '9b2f5c1a-0d3e-4b6f-8a7c-2e1d0f9a8b7c';

function fakeStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  const storage: MyWorkStorage = {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
  };
  return { data, source: () => storage };
}

const throwing = () => {
  throw new Error('storage blocked');
};

describe('[web:my-work-collapsed] what is collapsed in "My work", kept in the browser', () => {
  it('[web:my-work-collapsed] with nothing stored, only the done block is collapsed and everything else is open', () => {
    const collapsed = readMyWorkCollapsed(fakeStorage().source, WS);

    expect([...collapsed]).toEqual(['done']);
    expect(collapsed).toBe(MY_WORK_COLLAPSED_DEFAULT);
  });

  it('[web:my-work-collapsed] what was stored comes back as it was, so opening the done block is remembered', () => {
    const { source, data } = fakeStorage();

    expect(writeMyWorkCollapsed(source, WS, new Set(['week/space-1', 'overdue']))).toBe(true);
    expect(data.get(`${MY_WORK_COLLAPSED_KEY_PREFIX}${WS}`)).toBe('["week/space-1","overdue"]');
    expect([...readMyWorkCollapsed(source, WS)]).toEqual(['week/space-1', 'overdue']);

    expect(writeMyWorkCollapsed(source, WS, new Set())).toBe(true);
    expect([...readMyWorkCollapsed(source, WS)]).toEqual([]);
  });

  it('[web:my-work-collapsed] each workspace keeps its own choice', () => {
    const { source } = fakeStorage();

    writeMyWorkCollapsed(source, WS, new Set(['week']));

    expect([...readMyWorkCollapsed(source, WS)]).toEqual(['week']);
    expect(readMyWorkCollapsed(source, OTHER_WS)).toBe(MY_WORK_COLLAPSED_DEFAULT);
  });

  it('[web:my-work-collapsed] a value that is not a list of texts is ignored and the default holds', () => {
    for (const stored of ['not json', '{"done":true}', '"done"', '42', '["done", 1]', 'null']) {
      const { source } = fakeStorage({ [`${MY_WORK_COLLAPSED_KEY_PREFIX}${WS}`]: stored });

      expect(readMyWorkCollapsed(source, WS), stored).toBe(MY_WORK_COLLAPSED_DEFAULT);
    }
  });

  it('[web:my-work-collapsed] with a storage that throws (blocked site, full), reading gives the default and writing just does not remember, without an error', () => {
    expect(readMyWorkCollapsed(throwing, WS)).toBe(MY_WORK_COLLAPSED_DEFAULT);
    expect(writeMyWorkCollapsed(throwing, WS, new Set(['week']))).toBe(false);

    const refusing: MyWorkStorage = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('quota exceeded');
      },
    };
    expect(readMyWorkCollapsed(() => refusing, WS)).toBe(MY_WORK_COLLAPSED_DEFAULT);
    expect(writeMyWorkCollapsed(() => refusing, WS, new Set())).toBe(false);
  });

  it('[web:my-work-collapsed] the browser storage is the window localStorage, and without a window reading gives the default', () => {
    expect(readMyWorkCollapsed(browserMyWorkStorage, WS)).toBe(MY_WORK_COLLAPSED_DEFAULT);
    expect(writeMyWorkCollapsed(browserMyWorkStorage, WS, new Set())).toBe(false);
  });
});
