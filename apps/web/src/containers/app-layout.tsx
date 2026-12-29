import { AppShell, SETTINGS_SECTIONS, SettingsSectionsProvider } from '@physalis/ui';
import { useSearch } from '@tanstack/react-router';
import type { ReactNode } from 'react';

import { useLiveUpdates } from '../data/hooks';
import { SidebarContainer, TopBarContainer } from './app-chrome';
import { BackupBannerContainer } from './backup-banner';
import { ChatPanelContainer } from './chat-panel';
import { SessionBannerContainer } from './session-banner';
import { TaskPanelContainer } from './task-panel';
import { useSidebarCollapsed } from './use-sidebar-collapsed';

export function AppLayout({ children }: { children: ReactNode }) {
  const { task: openRef, chat } = useSearch({ from: '__root__' });
  useLiveUpdates();
  const [sidebarCollapsed, setSidebarCollapsed] = useSidebarCollapsed();

  return (
    <SettingsSectionsProvider sections={SETTINGS_SECTIONS}>
      <AppShell
        sidebar={<SidebarContainer />}
        sidebarCollapsed={sidebarCollapsed}
        onSidebarCollapsedChange={setSidebarCollapsed}
        topBar={<TopBarContainer />}
        banner={
          <>
            <BackupBannerContainer />
            <SessionBannerContainer />
          </>
        }
        chat={chat ? <ChatPanelContainer chatParam={chat} /> : null}
        panel={openRef ? <TaskPanelContainer key={openRef} taskRef={openRef} /> : null}
      >
        {children}
      </AppShell>
    </SettingsSectionsProvider>
  );
}
