import { m } from '@physalis/i18n';
import { AppSidebar, AppTopBar, CommandPalette, QuickCaptureScreen, ShortcutsDialog, SimulationMenu, toast, type PrototypeScreen } from '@physalis/ui';
import { useNavigate, useParams, useRouterState } from '@tanstack/react-router';
import { useCallback, useState } from 'react';

import {
  useChatReopenId,
  useCurrentUser,
  useDocCount,
  useFavorites,
  useHierarchy,
  useMyWork,
  usePendingPlans,
  useResetData,
  useRetry,
  useSimulation,
  useUnreadCount,
} from '../data/hooks';
import { isSimulation, NAVIGATION } from '../data/source';
import { sectionOf } from './app-chrome/section-of';
import { useCommandCenter } from './app-chrome/use-command-center';
import { useSidebarEditing } from './app-chrome/use-sidebar-editing';
import { useChatNavigation } from './use-chat-navigation';

export function SidebarContainer() {
  const spaces = useHierarchy();
  const work = useMyWork();
  const user = useCurrentUser();
  const retry = useRetry();
  const favorites = useFavorites();
  const pendingApprovals = usePendingPlans();
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const { listId, ref } = useParams({ strict: false });
  const section = sectionOf(pathname);
  const docCount = useDocCount();
  const editing = useSidebarEditing();
  return (
    <AppSidebar
      section={section}
      activeListId={listId ?? null}
      activeDocId={section === 'doc' ? (ref ?? null) : null}
      library={{ docCount, imports: true }}
      spaces={spaces.data ?? []}
      spacesState={spaces.status === 'pending' ? 'loading' : spaces.status === 'error' ? 'error' : 'ready'}
      onRetrySpaces={retry}
      myWorkCount={work.status === 'success' ? work.data.openCount : null}
      user={user}
      favorites={favorites}
      {...(NAVIGATION.signOut
        ? {
            onSignOut: () => {
              void navigate({ to: '/sign-out' });
            },
          }
        : {})}
      organization={{ pendingApprovals }}
      archived
      trash
      editing={editing}
    />
  );
}

const SCREEN_PATH: Record<PrototypeScreen, string> = {
  'sign-in': '/sign-in',
  onboarding: '/first-access',
  'initial-loading': '/state/loading',
  'server-unavailable': '/state/server-unavailable',
  'session-expired': '/state/session-expired',
  crash: '/unexpected-error',
};

function CommandCenter({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { palette, shortcuts, capture } = useCommandCenter();

  return (
    <>
      <CommandPalette open={open} onOpenChange={onOpenChange} {...palette} />
      <ShortcutsDialog {...shortcuts} />
      <QuickCaptureScreen {...capture} />
    </>
  );
}

export function TopBarContainer() {
  const navigate = useNavigate();
  const [simulation, setSimulation] = useSimulation();
  const reset = useResetData();
  const unread = useUnreadCount();
  const { chat, openChat, closeChat } = useChatNavigation();
  const reopenId = useChatReopenId();
  const chatOpen = chat !== undefined;
  const toggleChat = useCallback(() => {
    if (chatOpen) closeChat();
    else openChat(reopenId);
  }, [chatOpen, closeChat, openChat, reopenId]);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const openPalette = useCallback(() => {
    setPaletteOpen(true);
  }, []);
  const simulationMenu = (
    <SimulationMenu
      value={simulation}
      onChange={setSimulation}
      onReset={() => {
        reset();
        toast(m.shell.dataRestored, { description: m.shell.dataRestoredDescription });
      }}
      onOpenScreen={(screen) => {
        void navigate({ to: SCREEN_PATH[screen] });
      }}
    />
  );

  return (
    <>
      <AppTopBar
        onSearch={(query) => {
          void navigate({ to: '/search', search: query === '' ? {} : { q: query } });
        }}
        onOpenCommands={openPalette}
        notifications={{ unread }}
        chat={{ open: chatOpen, onToggle: toggleChat }}
        {...(isSimulation ? { actions: simulationMenu } : {})}
      />
      <CommandCenter open={paletteOpen} onOpenChange={setPaletteOpen} />
    </>
  );
}
