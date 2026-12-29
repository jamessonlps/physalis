import { m } from '@physalis/i18n';
import { cn } from 'cn';
import {
  ArchiveIcon,
  FilesIcon,
  GemIcon,
  InboxIcon,
  ListIcon,
  LogOutIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
  ShieldCheckIcon,
  StarIcon,
  Trash2Icon,
  type LucideIcon,
} from 'lucide-react';
import { createContext, useContext, useState, type ReactNode } from 'react';

import { Button } from '#components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '#components/dropdown-menu';
import { Kbd } from '#components/kbd';
import { AppLink } from '#components/link';
import { Tooltip, TooltipContent, TooltipTrigger } from '#components/tooltip';
import type { Actor, FavoriteItem, LinkDestination, ScreenState, SpaceNode } from '#lib/domain';
import { spaceHasList, walkFolders } from '#lib/folder-tree';
import { upperCase } from '#lib/format';
import { focusRing } from '#lib/styles';

import { ActorAvatar } from './actor-avatar';
import { Brand } from './brand';
import { HierarchyNameDialog } from './hierarchy-name-dialog';
import { RefChip } from './ref-chip';
import { SidebarTree, type HierarchyEditing } from './sidebar-tree';

export type AppSection = 'my-work' | 'search' | 'list' | 'settings' | 'archived' | 'trash' | 'approvals' | 'docs' | 'doc' | 'imports';

interface AppSidebarProps {
  section: AppSection | null;
  /** List open now, when section is list. */
  activeListId?: string | null;
  /** Doc open now, when section is doc. */
  activeDocId?: string | null;
  spaces: SpaceNode[];
  spacesState?: ScreenState;
  onRetrySpaces?: () => void;
  /** Tasks due today and overdue; null while loading. */
  myWorkCount: number | null;
  user: Actor;
  /** Create and rename spaces, folders and lists from each node's menu and from the "+" in "Spaces". */
  editing?: HierarchyEditing;
  /** Id of the node with the menu open on mount (for stories). */
  defaultMenuFor?: string;
  /** Favorite lists and tasks; without favorites, the section does not appear. */
  favorites?: FavoriteItem[];
  /** "Approvals" in the navigation, with the pending plans; without this prop, the item does not appear. */
  organization?: { pendingApprovals: number };
  /** "Archived" in the navigation (after "Approvals", if both exist); without this prop, the item does not appear. */
  archived?: boolean;
  /** "Trash" in the navigation, right after "Archived"; without this prop, the item does not appear. */
  trash?: boolean;
  /**
   * Docs and imports in the navigation: "Docs" (with the total) appears whenever the prop exists; "Imports" only with
   * `imports`. Without this prop, neither item appears.
   */
  library?: { docCount: number; imports: boolean };
  /** "Sign out", next to "Settings" in the user area; without this callback, the action does not appear. */
  onSignOut?: () => void;
}

const userAction = cn(
  'flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors duration-fast hover:bg-accent hover:text-foreground',
  'aria-[current=page]:bg-card aria-[current=page]:text-foreground aria-[current=page]:shadow-xs aria-[current=page]:ring-1 aria-[current=page]:ring-border',
  focusRing,
);

const navItem = cn(
  'flex h-8 items-center gap-2 rounded-md px-2 text-sm font-semibold text-sidebar-foreground',
  'transition-colors duration-fast hover:bg-accent hover:text-accent-foreground',
  'aria-[current=page]:bg-card aria-[current=page]:text-foreground aria-[current=page]:shadow-xs aria-[current=page]:ring-1 aria-[current=page]:ring-border',
  focusRing,
);

interface SidebarCollapse {
  collapsed: boolean;
  onCollapsedChange?: (collapsed: boolean) => void;
  controlsId?: string;
}

const SidebarCollapseContext = createContext<SidebarCollapse>({ collapsed: false });

function SidebarCollapseProvider({ value, children }: { value: SidebarCollapse; children: ReactNode }) {
  return <SidebarCollapseContext value={value}>{children}</SidebarCollapseContext>;
}

function spaceInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter((word) => word !== '');
  const letters = words.slice(0, 2).map((word) => Array.from(word)[0] ?? '');
  return upperCase(letters.join('')) || '?';
}

function NavItem({
  to,
  current,
  icon: Icon,
  label,
  collapsed,
  trailing,
  badge,
}: {
  to: LinkDestination;
  current: boolean;
  icon: LucideIcon;
  label: string;
  collapsed: boolean;
  trailing?: ReactNode;
  badge?: string | null;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <AppLink
          to={to}
          aria-current={current ? 'page' : undefined}
          aria-label={collapsed ? label : undefined}
          className={cn(navItem, collapsed && 'relative size-9 justify-center px-0')}
        >
          <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          {collapsed ? null : <span className="flex-1">{label}</span>}
          {collapsed ? null : trailing}
          {collapsed && badge ? <span aria-hidden className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-primary" /> : null}
        </AppLink>
      </TooltipTrigger>
      {collapsed ? (
        <TooltipContent side="right">
          {label}
          {badge ? <span className="text-background/70">{badge}</span> : null}
        </TooltipContent>
      ) : null}
    </Tooltip>
  );
}

function RailSpace({ space, active }: { space: SpaceNode; active: boolean }) {
  const groups = [
    { id: 'direct', name: null, lists: space.lists },
    ...walkFolders(space.folders).map(({ folder, ancestors }) => ({
      id: folder.id,
      name: [...ancestors, folder].map((node) => node.name).join(' › '),
      lists: folder.lists,
    })),
  ].filter((group) => group.lists.length > 0);
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={m.shell.spaceNamed({ name: space.name })}
              data-active={active || undefined}
              className={cn(
                'flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-md transition-colors duration-fast hover:bg-accent',
                'data-active:bg-card data-active:shadow-xs data-active:ring-1 data-active:ring-border',
                focusRing,
              )}
            >
              <span aria-hidden className="flex size-6 items-center justify-center rounded-sm bg-foreground text-2xs font-bold text-background">
                {spaceInitials(space.name)}
              </span>
            </button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="right">{space.name}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent side="right" align="start" className="max-h-96 min-w-56 overflow-y-auto">
        <DropdownMenuLabel>{space.name}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {groups.length === 0 ? <DropdownMenuItem disabled>{m.shell.noListsYet}</DropdownMenuItem> : null}
        {groups.map((group) => (
          <div key={group.id} role="group" aria-label={group.name ?? space.name}>
            {group.name ? <DropdownMenuLabel className="text-xs font-semibold text-muted-foreground">{group.name}</DropdownMenuLabel> : null}
            {group.lists.map((list) => (
              <DropdownMenuItem key={list.id} asChild>
                <AppLink to={{ kind: 'list', listId: list.id }}>
                  <ListIcon aria-hidden className="text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">{list.name}</span>
                </AppLink>
              </DropdownMenuItem>
            ))}
          </div>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function AppSidebar({
  section,
  activeListId = null,
  spaces,
  spacesState = 'ready',
  onRetrySpaces,
  myWorkCount,
  user,
  editing,
  defaultMenuFor,
  favorites = [],
  organization,
  archived = false,
  trash = false,
  library,
  activeDocId = null,
  onSignOut,
}: AppSidebarProps) {
  const [creatingSpace, setCreatingSpace] = useState(false);
  const { collapsed, onCollapsedChange, controlsId } = useContext(SidebarCollapseContext);
  const toggleLabel = collapsed ? m.shell.expandMenu : m.shell.collapseMenu;
  const ToggleIcon = collapsed ? PanelLeftOpenIcon : PanelLeftCloseIcon;
  return (
    <div data-slot="app-sidebar" data-collapsed={collapsed || undefined} className="flex h-full min-h-0 flex-col bg-sidebar">
      <div className={cn('flex h-12 shrink-0 items-center', collapsed ? 'justify-center px-2' : 'gap-2 pr-2.5 pl-4')}>
        {collapsed ? null : (
          <AppLink to={{ kind: 'my-work' }} aria-label={m.shell.brandHome} className={cn('mr-auto rounded-md', focusRing)}>
            <Brand />
          </AppLink>
        )}
        {onCollapsedChange ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={toggleLabel}
                aria-expanded={!collapsed}
                aria-controls={controlsId}
                className="text-muted-foreground"
                onClick={() => {
                  onCollapsedChange(!collapsed);
                }}
              >
                <ToggleIcon />
              </Button>
            </TooltipTrigger>
            <TooltipContent side={collapsed ? 'right' : 'bottom'}>
              {toggleLabel}
              <Kbd>[</Kbd>
            </TooltipContent>
          </Tooltip>
        ) : null}
      </div>

      <nav aria-label={m.shell.mainNavigation} className={cn('flex flex-col gap-0.5 pt-1 pb-4', collapsed ? 'items-center px-2' : 'px-2')}>
        <NavItem
          to={{ kind: 'my-work' }}
          current={section === 'my-work'}
          icon={InboxIcon}
          label={m.shell.myWork}
          collapsed={collapsed}
          badge={myWorkCount !== null && myWorkCount > 0 ? String(myWorkCount) : null}
          trailing={
            myWorkCount !== null && myWorkCount > 0 ? (
              <span className="rounded-sm bg-primary/10 px-1.5 text-xs font-bold text-primary tabular-nums">{myWorkCount}</span>
            ) : null
          }
        />
        <NavItem to={{ kind: 'search' }} current={section === 'search'} icon={SearchIcon} label={m.shell.searchPage} collapsed={collapsed} trailing={<Kbd>/</Kbd>} />
        {library ? (
          <>
            <NavItem
              to={{ kind: 'docs' }}
              current={section === 'docs'}
              icon={FilesIcon}
              label={m.shell.docs}
              collapsed={collapsed}
              trailing={library.docCount > 0 ? <span className="text-xs text-muted-foreground tabular-nums">{library.docCount}</span> : null}
            />
            {library.imports ? (
              <NavItem to={{ kind: 'obsidian-import' }} current={section === 'imports'} icon={GemIcon} label={m.shell.imports} collapsed={collapsed} />
            ) : null}
          </>
        ) : null}
        {organization ? (
          <NavItem
            to={{ kind: 'approvals' }}
            current={section === 'approvals'}
            icon={ShieldCheckIcon}
            label={m.shell.approvals}
            collapsed={collapsed}
            badge={organization.pendingApprovals > 0 ? m.shell.waitingForYou({ count: organization.pendingApprovals }) : null}
            trailing={
              organization.pendingApprovals > 0 ? (
                <span
                  className="rounded-sm bg-primary/10 px-1.5 text-xs font-bold text-primary tabular-nums"
                  title={m.shell.waitingForYou({ count: organization.pendingApprovals })}
                >
                  {organization.pendingApprovals}
                </span>
              ) : null
            }
          />
        ) : null}
        {archived ? <NavItem to={{ kind: 'archived' }} current={section === 'archived'} icon={ArchiveIcon} label={m.shell.archived} collapsed={collapsed} /> : null}
        {trash ? <NavItem to={{ kind: 'trash' }} current={section === 'trash'} icon={Trash2Icon} label={m.shell.trash} collapsed={collapsed} /> : null}
      </nav>

      {favorites.length > 0 && !collapsed ? (
        <nav aria-label={m.shell.favorites} className="flex flex-col gap-0.5 px-2 pb-4">
          <p className="flex items-center gap-1.5 px-2 pb-1 text-xs font-semibold text-muted-foreground">
            <StarIcon aria-hidden className="size-3.5" />
            {m.shell.favorites}
          </p>
          <ul className="flex max-h-40 flex-col gap-0.5 overflow-y-auto">
            {favorites.map((item) => (
              <li key={item.kind === 'list' ? `list:${item.id}` : `task:${item.ref}`}>
                {item.kind === 'list' ? (
                  <AppLink
                    to={{ kind: 'list', listId: item.id }}
                    aria-current={section === 'list' && activeListId === item.id ? 'page' : undefined}
                    title={`${item.location} › ${item.name}`}
                    className={cn(navItem, 'h-7 font-normal')}
                  >
                    <ListIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate">{item.name}</span>
                  </AppLink>
                ) : (
                  <AppLink to={{ kind: 'task', ref: item.ref }} title={item.title} className={cn(navItem, 'h-7 font-normal')}>
                    <RefChip code={item.ref} />
                    <span className="min-w-0 flex-1 truncate">{item.title}</span>
                  </AppLink>
                )}
              </li>
            ))}
          </ul>
        </nav>
      ) : null}

      {collapsed ? (
        <nav aria-label={m.shell.spaces} className="flex min-h-0 flex-1 flex-col items-center gap-1 overflow-y-auto border-t border-border px-2 pt-3 pb-4">
          {spaces.map((space) => (
            <RailSpace key={space.id} space={space} active={section === 'list' && spaceHasList(space, activeListId)} />
          ))}
        </nav>
      ) : editing ? (
        <div className="flex items-center justify-between pr-2.5 pb-1 pl-4">
          <p className="text-xs font-semibold text-muted-foreground">{m.shell.spaces}</p>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={m.shell.newSpace}
                className="text-muted-foreground"
                onClick={() => {
                  setCreatingSpace(true);
                }}
              >
                <PlusIcon />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{m.shell.newSpace}</TooltipContent>
          </Tooltip>
        </div>
      ) : (
        <p className="px-4 pb-1.5 text-xs font-semibold text-muted-foreground">{m.shell.spaces}</p>
      )}
      <div className={cn('min-h-0 flex-1 overflow-y-auto pb-4', collapsed && 'hidden')}>
        <SidebarTree
          state={spacesState}
          spaces={spaces}
          activeListId={section === 'list' ? activeListId : null}
          activeDocId={section === 'doc' ? activeDocId : null}
          {...(onRetrySpaces ? { onRetry: onRetrySpaces } : {})}
          {...(editing ? { editing } : {})}
          {...(defaultMenuFor === undefined ? {} : { defaultMenuFor })}
        />
      </div>

      <div
        className={cn(
          'flex shrink-0 items-center border-t border-border',
          collapsed ? 'flex-col gap-1 py-2' : 'h-12 gap-2 pr-2.5 pl-4',
        )}
      >
        <ActorAvatar actor={user} size="sm" withTooltip={collapsed} className={collapsed ? 'mb-1' : undefined} />
        {collapsed ? null : <span className="min-w-0 flex-1 truncate text-sm text-foreground">{user.name}</span>}
        <Tooltip>
          <TooltipTrigger asChild>
            <AppLink
              to={{ kind: 'settings', section: 'appearance' }}
              aria-label={m.common.settings}
              aria-current={section === 'settings' ? 'page' : undefined}
              className={userAction}
            >
              <SettingsIcon aria-hidden className="size-4" />
            </AppLink>
          </TooltipTrigger>
          <TooltipContent side={collapsed ? 'right' : 'top'}>{m.common.settings}</TooltipContent>
        </Tooltip>
        {onSignOut ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <button type="button" aria-label={m.shell.signOut} className={userAction} onClick={onSignOut}>
                <LogOutIcon aria-hidden className="size-4" />
              </button>
            </TooltipTrigger>
            <TooltipContent side={collapsed ? 'right' : 'top'}>{m.shell.signOut}</TooltipContent>
          </Tooltip>
        ) : null}
      </div>
      {editing ? (
        <HierarchyNameDialog
          request={creatingSpace ? { mode: 'create', kind: 'space', parentName: null } : null}
          onOpenChange={setCreatingSpace}
          onSubmit={(name) => {
            editing.onCreate({ kind: 'space', parent: null, name });
            setCreatingSpace(false);
          }}
        />
      ) : null}
    </div>
  );
}

export { AppSidebar, SidebarCollapseProvider, type AppSidebarProps };
