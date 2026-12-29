import { HierarchyOutput } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';

import { hierarchyIndex } from '../mappers/hierarchy';
import { browserStorage, forgetRecent, paletteRecentOf, pushRecent, readRecent, recentStorageKey, RECENT_LIMIT, type RecentStorage, type StoredRecent } from './recent';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const OTHER_WS = '9b2f5c1a-0d3e-4b6f-8a7c-2e1d0f9a8b7c';
const SPACE = '00000000-0000-4000-8000-0000000000a1';
const FOLDER = '00000000-0000-4000-8000-0000000000b1';
const LIST = '00000000-0000-4000-8000-0000000000c1';
const LIST_ON_SPACE = '00000000-0000-4000-8000-0000000000c2';
const GONE = '00000000-0000-4000-8000-0000000000c9';
const STATUS = { id: 's-1', name: 'To do', group: 'not-started' } as const;

const INDEX = hierarchyIndex(
  HierarchyOutput.parse({
    spaces: [
      {
        id: SPACE,
        name: 'Personal',
        folders: [{ id: FOLDER, name: 'Home', folders: [], lists: [{ id: LIST, name: 'Renovation', openCount: 0, statuses: [], docs: [] }], docs: [] }],
        lists: [{ id: LIST_ON_SPACE, name: 'Loose', openCount: 0, statuses: [], docs: [] }],
        docs: [],
      },
    ],
  }),
);

function fakeStorage() {
  const data = new Map<string, string>();
  const storage: RecentStorage = {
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
const task = (n: number): StoredRecent => ({ kind: 'task', ref: `TASK-${String(n)}`, title: `Task ${String(n)}`, status: STATUS, location: 'Personal › Home › Renovation' });

describe('[web-api:recent] the palette’s recents in the browser', () => {
  it('[web-api:recent] most recent first, without repeats: reopening an item brings it to the start, and reopening the first one changes neither the order nor writes again', () => {
    const { source, data } = fakeStorage();

    expect(pushRecent(source, WS, task(1))).toBe(true);
    pushRecent(source, WS, { kind: 'list', id: LIST });
    pushRecent(source, WS, task(2));
    expect(readRecent(source, WS).map((item) => (item.kind === 'task' ? item.ref : item.id))).toEqual(['TASK-2', LIST, 'TASK-1']);

    pushRecent(source, WS, task(1));
    expect(readRecent(source, WS).map((item) => (item.kind === 'task' ? item.ref : item.id))).toEqual(['TASK-1', 'TASK-2', LIST]);
    const before = data.get(recentStorageKey(WS));
    expect(pushRecent(source, WS, task(1))).toBe(false);
    expect(data.get(recentStorageKey(WS))).toBe(before);
    expect(pushRecent(source, WS, { kind: 'task', ref: 'TASK-1', title: 'Brand new title', status: STATUS, location: 'Personal › Home › Renovation' })).toBe(true);
    expect(readRecent(source, WS).map((item) => (item.kind === 'task' ? item.title : item.id))).toEqual(['Brand new title', 'Task 2', LIST]);
  });

  it('[web-api:recent] the list does not repeat either: reopening another list and then the first brings it back to the start', () => {
    const { source } = fakeStorage();
    pushRecent(source, WS, { kind: 'list', id: LIST });
    pushRecent(source, WS, { kind: 'list', id: LIST_ON_SPACE });
    pushRecent(source, WS, { kind: 'list', id: LIST });

    expect(readRecent(source, WS)).toEqual([
      { kind: 'list', id: LIST },
      { kind: 'list', id: LIST_ON_SPACE },
    ]);
  });

  it('[web-api:recent] keeps at most 6 items, dropping the oldest one', () => {
    const { source } = fakeStorage();
    for (let n = 1; n <= RECENT_LIMIT + 3; n += 1) pushRecent(source, WS, task(n));

    const refs = readRecent(source, WS).map((item) => (item.kind === 'task' ? item.ref : item.id));

    expect(refs).toHaveLength(RECENT_LIMIT);
    expect(refs).toEqual(['TASK-9', 'TASK-8', 'TASK-7', 'TASK-6', 'TASK-5', 'TASK-4']);
  });

  it('[web-api:recent] each workspace has its own list, under its own key', () => {
    const { source, data } = fakeStorage();
    pushRecent(source, WS, task(1));
    pushRecent(source, OTHER_WS, task(2));

    expect(recentStorageKey(WS)).toBe(`physalis:recent:${WS}`);
    expect([...data.keys()].sort()).toEqual([recentStorageKey(WS), recentStorageKey(OTHER_WS)].sort());
    expect(readRecent(source, WS).map((item) => item.kind === 'task' && item.ref)).toEqual(['TASK-1']);
    expect(readRecent(source, OTHER_WS).map((item) => item.kind === 'task' && item.ref)).toEqual(['TASK-2']);
  });

  it('[web-api:recent] invalid JSON, a malformed item and a storage that throws give an empty list, without error', () => {
    const { source, data } = fakeStorage();
    const key = recentStorageKey(WS);

    expect(readRecent(source, WS)).toEqual([]);
    for (const text of ['{not json', '{"kind":"task"}', 'null', '42', '"text"', '[1, "a", null, {"kind":"doc","id":"x"}, {"kind":"task","ref":"TASK-1"}, {"kind":"list"}, {"kind":"list","id":""}, {"kind":"task","ref":"TASK-1","title":"a","location":"b","status":{"id":"s","name":"n","group":"other"}}]']) {
      data.set(key, text);
      expect(readRecent(source, WS), text).toEqual([]);
    }
    expect(readRecent(throwing, WS)).toEqual([]);
    expect(readRecent(() => ({ getItem: throwing, setItem: throwing }), WS)).toEqual([]);
    data.set(key, JSON.stringify([task(1), 'garbage', task(1), { kind: 'list', id: LIST }]));
    expect(readRecent(source, WS).map((item) => (item.kind === 'task' ? item.ref : item.id))).toEqual(['TASK-1', LIST]);
  });

  it('[web-api:recent] writing while the storage refuses neither throws nor pretends it wrote', () => {
    const refusing = () => ({ getItem: () => null, setItem: throwing });

    expect(pushRecent(refusing, WS, task(1))).toBe(false);
    expect(pushRecent(throwing, WS, task(1))).toBe(false);
    expect(forgetRecent(refusing, WS, 'TASK-1')).toBe(false);
  });

  it('[web-api:recent] the browser storage is only read inside the try: without window.localStorage, everything is empty', () => {
    expect(() => browserStorage()).toThrow();
    expect(readRecent(browserStorage, WS)).toEqual([]);
    expect(pushRecent(browserStorage, WS, task(1))).toBe(false);
    expect(forgetRecent(browserStorage, WS, 'TASK-1')).toBe(false);
  });

  it('[web-api:recent] forgetRecent removes the task by its ref, keeps the list and the other tasks, and only writes if there was something to remove', () => {
    const { source, data } = fakeStorage();
    pushRecent(source, WS, task(1));
    pushRecent(source, WS, { kind: 'list', id: LIST });
    pushRecent(source, WS, task(2));

    expect(forgetRecent(source, WS, 'TASK-1')).toBe(true);
    expect(readRecent(source, WS).map((item) => (item.kind === 'task' ? item.ref : item.id))).toEqual(['TASK-2', LIST]);
    const before = data.get(recentStorageKey(WS));
    expect(forgetRecent(source, WS, 'TASK-1')).toBe(false);
    expect(forgetRecent(source, WS, LIST)).toBe(false);
    expect(data.get(recentStorageKey(WS))).toBe(before);
  });

  it('[web-api:recent] the palette shows the task from its snapshot and the list by its index; a list outside the index disappears, and without an index only the tasks remain', () => {
    const items: StoredRecent[] = [{ kind: 'list', id: LIST }, task(3), { kind: 'list', id: GONE }, { kind: 'list', id: LIST_ON_SPACE }];

    expect(paletteRecentOf(items, INDEX)).toEqual([
      { kind: 'list', id: LIST, name: 'Renovation', location: 'Personal › Home' },
      { kind: 'task', ref: 'TASK-3', title: 'Task 3', status: STATUS, location: 'Personal › Home › Renovation' },
      { kind: 'list', id: LIST_ON_SPACE, name: 'Loose', location: 'Personal' },
    ]);
    expect(paletteRecentOf(items, null).map((item) => item.kind)).toEqual(['task']);
    expect(paletteRecentOf([], INDEX)).toEqual([]);
  });
});

describe('the recents location uses the presenter’s path', () => {
  it('[web-api:activity-presenter] the recent list shows its place without the last level, and a list directly in the space shows only the space', () => {
    const locations = paletteRecentOf([{ kind: 'list', id: LIST }, { kind: 'list', id: LIST_ON_SPACE }], INDEX).map((item) => (item.kind === 'list' ? item.location : null));

    expect(locations).toEqual(['Personal › Home', 'Personal']);
  });
});
