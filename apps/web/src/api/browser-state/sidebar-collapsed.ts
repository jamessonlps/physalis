export const SIDEBAR_COLLAPSED_KEY = 'physalis:sidebar';

const COLLAPSED = 'collapsed';
const OPEN = 'open';

export type SidebarStorage = Pick<Storage, 'getItem' | 'setItem'>;

export type SidebarStorageSource = () => SidebarStorage;

export const browserSidebarStorage: SidebarStorageSource = () => window.localStorage;

export function readSidebarCollapsed(storage: SidebarStorageSource): boolean {
  try {
    return storage().getItem(SIDEBAR_COLLAPSED_KEY) === COLLAPSED;
  } catch {
    return false;
  }
}

export function writeSidebarCollapsed(storage: SidebarStorageSource, collapsed: boolean): boolean {
  try {
    storage().setItem(SIDEBAR_COLLAPSED_KEY, collapsed ? COLLAPSED : OPEN);
    return true;
  } catch {
    return false;
  }
}
