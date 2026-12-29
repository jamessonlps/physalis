import { describe, expect, it } from 'vitest';

import { browserSidebarStorage, readSidebarCollapsed, SIDEBAR_COLLAPSED_KEY, writeSidebarCollapsed, type SidebarStorage } from './sidebar-collapsed';

function fakeStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  const storage: SidebarStorage = {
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

describe('[web-api:stored-sidebar-menu] the sidebar choice in the browser', () => {
  it('[web-api:stored-sidebar-menu] the stored value comes back as it was chosen: collapse and then expand', () => {
    const { source, data } = fakeStorage();

    expect(writeSidebarCollapsed(source, true)).toBe(true);
    expect(data.get(SIDEBAR_COLLAPSED_KEY)).toBe('collapsed');
    expect(readSidebarCollapsed(source)).toBe(true);

    expect(writeSidebarCollapsed(source, false)).toBe(true);
    expect(data.get(SIDEBAR_COLLAPSED_KEY)).toBe('open');
    expect(readSidebarCollapsed(source)).toBe(false);
  });

  it('[web-api:stored-sidebar-menu] without anything stored, or with a value that is not the collapsed one, the menu starts open', () => {
    expect(readSidebarCollapsed(fakeStorage().source)).toBe(false);
    expect(readSidebarCollapsed(fakeStorage({ [SIDEBAR_COLLAPSED_KEY]: 'true' }).source)).toBe(false);
    expect(readSidebarCollapsed(fakeStorage({ 'other-key': 'collapsed' }).source)).toBe(false);
  });

  it('[web-api:stored-sidebar-menu] with a storage that throws (site blocked, full), reading gives open and writing just does not remember, without error', () => {
    expect(readSidebarCollapsed(throwing)).toBe(false);
    expect(writeSidebarCollapsed(throwing, true)).toBe(false);

    const refusing: SidebarStorage = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('quota exceeded');
      },
    };
    expect(readSidebarCollapsed(() => refusing)).toBe(false);
    expect(writeSidebarCollapsed(() => refusing, false)).toBe(false);
  });

  it('[web-api:stored-sidebar-menu] the browser storage is the window’s localStorage, and without a window reading gives open', () => {
    expect(readSidebarCollapsed(browserSidebarStorage)).toBe(false);
    expect(writeSidebarCollapsed(browserSidebarStorage, true)).toBe(false);
  });
});
