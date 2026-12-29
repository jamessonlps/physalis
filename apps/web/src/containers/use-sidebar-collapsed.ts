import { useCallback, useState } from 'react';

import { browserSidebarStorage, readSidebarCollapsed, writeSidebarCollapsed } from '../api/browser-state/sidebar-collapsed';

export function useSidebarCollapsed(): [boolean, (collapsed: boolean) => void] {
  const [collapsed, setCollapsed] = useState(() => readSidebarCollapsed(browserSidebarStorage));
  const change = useCallback((next: boolean) => {
    setCollapsed(next);
    writeSidebarCollapsed(browserSidebarStorage, next);
  }, []);
  return [collapsed, change];
}
