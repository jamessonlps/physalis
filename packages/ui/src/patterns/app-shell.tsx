import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { MenuIcon } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';

import { Button } from '#components/button';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '#components/sheet';
import { SidebarCollapseProvider } from '#domain/app-sidebar';
import { isTypingTarget } from '#lib/keyboard';

const DESKTOP_QUERY = '(min-width: 64rem)';

interface AppShellProps {
  sidebar: ReactNode;
  topBar: ReactNode;
  banner?: ReactNode;
  panel?: ReactNode;
  panelLabel?: string;
  chat?: ReactNode;
  chatLabel?: string;
  children: ReactNode;
  defaultNavigationOpen?: boolean;
  sidebarCollapsed?: boolean;
  onSidebarCollapsedChange?: (collapsed: boolean) => void;
}

function AppShell({
  sidebar,
  topBar,
  banner,
  panel,
  panelLabel = m.shell.taskPanel,
  chat,
  chatLabel = m.shell.aiChat,
  children,
  defaultNavigationOpen = false,
  sidebarCollapsed = false,
  onSidebarCollapsedChange,
}: AppShellProps) {
  const [navigationOpen, setNavigationOpen] = useState(defaultNavigationOpen);
  const drawerRef = useRef<HTMLDivElement>(null);
  const sidebarId = useId();

  useEffect(() => {
    if (!onSidebarCollapsedChange) return undefined;
    const toggle = onSidebarCollapsedChange;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== '[' || event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented || isTypingTarget(event.target)) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-radix-popper-content-wrapper]:not(:has([role="tooltip"]))')) return;
      if (!window.matchMedia(DESKTOP_QUERY).matches) return;
      event.preventDefault();
      toggle(!sidebarCollapsed);
    }
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [onSidebarCollapsedChange, sidebarCollapsed]);

  return (
    <div data-slot="app-shell" className="flex h-dvh overflow-hidden bg-background text-foreground">
      <a
        href="#content"
        className="sr-only rounded-md bg-primary px-3 py-2 text-sm font-semibold text-primary-foreground focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-tooltip"
      >
        {m.shell.skipToContent}
      </a>

      <aside
        id={sidebarId}
        aria-label={m.shell.navigation}
        data-collapsed={sidebarCollapsed || undefined}
        className={cn(
          'hidden shrink-0 overflow-hidden bg-sidebar transition-all duration-base ease-standard motion-reduce:transition-none lg:block',
          sidebarCollapsed ? 'w-rail' : 'w-sidebar',
        )}
      >
        <div className={cn('h-full border-r border-border', sidebarCollapsed ? 'w-rail' : 'w-sidebar')}>
          <SidebarCollapseProvider
            value={{
              collapsed: sidebarCollapsed,
              controlsId: sidebarId,
              ...(onSidebarCollapsedChange ? { onCollapsedChange: onSidebarCollapsedChange } : {}),
            }}
          >
            {sidebar}
          </SidebarCollapseProvider>
        </div>
      </aside>

      <Sheet open={navigationOpen} onOpenChange={setNavigationOpen}>
        <SheetContent
          side="left"
          size="sidebar"
          showCloseButton={false}
          className="gap-0 bg-sidebar p-0 lg:hidden"
          onOpenAutoFocus={(event) => {
            const current = drawerRef.current?.querySelector<HTMLElement>('[aria-current="page"]');
            if (current) {
              event.preventDefault();
              current.focus();
            }
          }}
        >
          <SheetTitle className="sr-only">{m.shell.navigation}</SheetTitle>
          <SheetDescription className="sr-only">{m.shell.navigationDescription}</SheetDescription>
          <div
            ref={drawerRef}
            className="h-full min-h-0"
            onClickCapture={(event) => {
              if (event.target instanceof Element && event.target.closest('a[href]')) setNavigationOpen(false);
            }}
          >
            {sidebar}
          </div>
        </SheetContent>
      </Sheet>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border bg-background px-3 sm:px-4">
          <Button
            variant="ghost"
            size="icon"
            className="lg:hidden"
            aria-label={m.shell.openNavigation}
            aria-expanded={navigationOpen}
            onClick={() => {
              setNavigationOpen(true);
            }}
          >
            <MenuIcon />
          </Button>
          {topBar}
        </header>
        {banner}
        <div className="relative flex min-h-0 flex-1">
          <main id="content" tabIndex={-1} className="@container flex min-w-0 flex-1 flex-col overflow-y-auto outline-none">
            {children}
          </main>
          {chat ? (
            <aside
              aria-label={chatLabel}
              className="fixed inset-y-0 right-0 z-panel flex w-full max-w-chat flex-col border-l border-border bg-card shadow-lg animate-in fade-in-0 slide-in-from-right-8 duration-base ease-standard xl:static xl:w-chat xl:shrink-0 xl:shadow-none"
            >
              {chat}
            </aside>
          ) : null}
          {panel ? (
            <aside
              aria-label={panelLabel}
              className={cn(
                'fixed inset-y-0 right-0 z-panel flex w-full max-w-panel flex-col border-l border-border bg-card shadow-lg animate-in fade-in-0 slide-in-from-right-8 duration-base ease-standard',
                chat ? 'min-[120rem]:static min-[120rem]:shadow-none' : 'xl:static xl:shadow-none',
              )}
            >
              {panel}
            </aside>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export { AppShell, type AppShellProps };
