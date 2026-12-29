import { m } from '@physalis/i18n';
import { BellIcon, CommandIcon, MonitorIcon, MoonIcon, SearchIcon, SparklesIcon, SunIcon } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';

import { Button } from '#components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '#components/dropdown-menu';
import { Input } from '#components/input';
import { Kbd, KbdGroup } from '#components/kbd';
import { AppLink } from '#components/link';
import { useTheme } from '#components/theme-provider';
import { Tooltip, TooltipContent, TooltipTrigger } from '#components/tooltip';
import { isTypingTarget } from '#lib/keyboard';

function QuickSearch({ onSearch }: { onSearch: (query: string) => void }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState('');

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === '/' && !isTypingTarget(event.target)) {
        event.preventDefault();
        inputRef.current?.focus();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  return (
    <form
      role="search"
      className="relative w-full max-w-md min-w-0"
      onSubmit={(event) => {
        event.preventDefault();
        onSearch(value.trim());
        setValue('');
        inputRef.current?.blur();
      }}
    >
      <SearchIcon aria-hidden className="pointer-events-none absolute top-2 left-2.5 size-4 text-muted-foreground" />
      <Input
        ref={inputRef}
        type="search"
        aria-label={m.shell.quickSearch}
        placeholder={m.shell.quickSearchPlaceholder}
        className="bg-background pr-9 pl-8 shadow-none"
        value={value}
        onChange={(event) => {
          setValue(event.target.value);
        }}
      />
      <Kbd className="absolute top-1.5 right-2">/</Kbd>
    </form>
  );
}

const THEME_ICON = { light: SunIcon, dark: MoonIcon, system: MonitorIcon } as const;

function ThemeMenu() {
  const { theme, resolvedTheme, setTheme } = useTheme();
  const Icon = THEME_ICON[theme === 'system' ? 'system' : resolvedTheme];
  return (
    <DropdownMenu modal={false}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" aria-label={m.shell.theme}>
              <Icon />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent>{m.shell.theme}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" className="w-44">
        <DropdownMenuLabel>{m.shell.theme}</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={theme}
          onValueChange={(value) => {
            if (value === 'light' || value === 'dark' || value === 'system') setTheme(value);
          }}
        >
          <DropdownMenuRadioItem value="light">
            <SunIcon className="text-muted-foreground" />
            {m.shell.themeLight}
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="dark">
            <MoonIcon className="text-muted-foreground" />
            {m.shell.themeDark}
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="system">
            <MonitorIcon className="text-muted-foreground" />
            {m.shell.themeSystem}
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ChatToggle({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key.toLowerCase() !== 'i' || event.ctrlKey || event.metaKey || event.altKey || isTypingTarget(event.target)) return;
      event.preventDefault();
      onToggle();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [onToggle]);

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant={open ? 'secondary' : 'ghost'}
          size="sm"
          aria-label={m.shell.aiChat}
          aria-pressed={open}
          aria-keyshortcuts="I"
          onClick={onToggle}
        >
          <SparklesIcon />
          <span className="hidden sm:inline">Brain</span>
        </Button>
      </TooltipTrigger>
      <TooltipContent>
        {open ? m.shell.closeChat : m.shell.openChat} <Kbd>I</Kbd>
      </TooltipContent>
    </Tooltip>
  );
}

function NotificationsLink({ unread }: { unread: number }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button asChild variant="ghost" size="icon" className="relative">
          <AppLink
            to={{ kind: 'notifications' }}
            aria-label={unread > 0 ? m.shell.notificationsUnread({ count: unread }) : m.shell.notifications}
          >
            <BellIcon />
            {unread > 0 ? (
              <span
                aria-hidden
                className="absolute top-0 right-0 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-2xs font-bold text-primary-foreground tabular-nums ring-2 ring-background"
              >
                {unread > 9 ? '9+' : unread}
              </span>
            ) : null}
          </AppLink>
        </Button>
      </TooltipTrigger>
      <TooltipContent>{m.shell.notifications}</TooltipContent>
    </Tooltip>
  );
}

interface AppTopBarProps {
  /** Submit of the quick search; empty text opens the search with no term. */
  onSearch: (query: string) => void;
  /** Extra actions before the theme, like the "Simulate" menu of the prototype. */
  actions?: ReactNode;
  /** Opens the command palette; without this function, the button does not appear. */
  onOpenCommands?: () => void;
  /** Notification indicator: the bell leads to the "Notifications" screen and shows how many were not read; without this prop, it does not appear. */
  notifications?: { unread: number };
  /** Button and I shortcut for the AI chat; without this prop, the chat does not open. The function must be stable (useCallback). */
  chat?: { open: boolean; onToggle: () => void };
}

function AppTopBar({ onSearch, actions, onOpenCommands, notifications, chat }: AppTopBarProps) {
  return (
    <>
      <QuickSearch onSearch={onSearch} />
      <span className="flex-1" />
      {actions}
      {chat ? <ChatToggle open={chat.open} onToggle={chat.onToggle} /> : null}
      {notifications ? <NotificationsLink unread={notifications.unread} /> : null}
      {onOpenCommands ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon" aria-label={m.shell.commandPalette} aria-keyshortcuts="Control+K" onClick={onOpenCommands}>
              <CommandIcon />
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            {m.shell.commands}{' '}
            <KbdGroup>
              <Kbd>{m.common.keyCtrl}</Kbd>
              <Kbd>K</Kbd>
            </KbdGroup>
          </TooltipContent>
        </Tooltip>
      ) : null}
      <ThemeMenu />
    </>
  );
}

export { AppTopBar, ThemeMenu, type AppTopBarProps };
