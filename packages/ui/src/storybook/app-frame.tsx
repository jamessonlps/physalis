import type { ReactNode } from 'react';

import type { BackupOverview } from '#lib/backup';
import type { FavoriteItem, SpaceNode } from '#lib/domain';
import { AgentSessionBanner } from '#domain/agent-session-banner';
import { AppSidebar, type AppSection } from '#domain/app-sidebar';
import { AppTopBar } from '#domain/app-top-bar';
import { SimulationMenu } from '#domain/simulation-menu';
import { NOW, sampleSession, sampleSpaces, you } from '#fixtures/tasks';
import { AppShell } from '#patterns/app-shell';
import { BackupBanner } from '#patterns/backup-banner';

import { logAction } from './csf';

export interface AppFrameProps {
  section: AppSection | null;
  activeListId?: string | null;
  banner?: boolean;
  backupBanner?: BackupOverview['evaluation'];
  panel?: ReactNode;
  chat?: ReactNode;
  defaultNavigationOpen?: boolean;
  editing?: boolean;
  menuFor?: string;
  commands?: boolean;
  favorites?: FavoriteItem[];
  unreadNotifications?: number;
  organization?: { pendingApprovals: number };
  archived?: boolean;
  library?: { docCount: number; imports: boolean };
  spaces?: SpaceNode[];
  activeDocId?: string | null;
  signOut?: boolean;
  children: ReactNode;
}

export function AppFrame({
  section,
  activeListId = null,
  banner = false,
  backupBanner,
  panel = null,
  chat = null,
  defaultNavigationOpen = false,
  editing = false,
  menuFor,
  commands = false,
  favorites = [],
  unreadNotifications = 3,
  organization,
  archived = false,
  library,
  spaces = sampleSpaces,
  activeDocId = null,
  signOut = false,
  children,
}: AppFrameProps) {
  return (
    <AppShell
      defaultNavigationOpen={defaultNavigationOpen}
      sidebar={
        <AppSidebar
          section={section}
          activeListId={activeListId}
          activeDocId={activeDocId}
          spaces={spaces}
          myWorkCount={6}
          user={you}
          favorites={favorites}
          {...(signOut ? { onSignOut: logAction('onSignOut') } : {})}
          {...(organization ? { organization } : {})}
          {...(archived ? { archived } : {})}
          {...(library ? { library } : {})}
          {...(editing
            ? {
                editing: {
                  onCreate: logAction('onCreate'),
                  onRename: logAction('onRename'),
                  ...(library ? { onCreateDoc: logAction('onCreateDoc') } : {}),
                },
              }
            : {})}
          {...(menuFor === undefined ? {} : { defaultMenuFor: menuFor })}
        />
      }
      topBar={
        <AppTopBar
          onSearch={logAction('onSearch')}
          notifications={{ unread: unreadNotifications }}
          chat={{ open: chat !== null, onToggle: logAction('onToggleChat') }}
          {...(commands ? { onOpenCommands: logAction('onOpenCommands') } : {})}
          actions={
            <SimulationMenu
              value={{
                slow: false,
                degradedSearch: false,
                listError: false,
                loadMoreError: false,
                uploadFails: false,
                aiError: false,
                agentEditsDocs: false,
              }}
              onChange={logAction('onSimulationChange')}
              onReset={logAction('onReset')}
            />
          }
        />
      }
      banner={
        banner || backupBanner ? (
          <>
            {backupBanner ? <BackupBanner evaluation={backupBanner} /> : null}
            {banner ? (
              <AgentSessionBanner
                session={sampleSession}
                connectionId="tok-1"
                now={NOW}
                onUndoImport={logAction('onUndoImport')}
              />
            ) : null}
          </>
        ) : null
      }
      panel={panel}
      chat={chat}
    >
      {children}
    </AppShell>
  );
}

export const MOBILE_GLOBALS: Record<string, unknown> = { viewport: { value: 'mobile', isRotated: false } };
