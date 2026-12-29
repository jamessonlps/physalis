import { DndContext, DragOverlay, PointerSensor, pointerWithin, useDraggable, useDroppable, useSensor, useSensors, type Announcements, type DragMoveEvent } from '@dnd-kit/core';
import { m } from '@physalis/i18n';
import { cn } from 'cn';
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronRightIcon,
  FilePlusIcon,
  FileTextIcon,
  FilesIcon,
  FolderIcon,
  FolderInputIcon,
  FolderPlusIcon,
  GripVerticalIcon,
  KanbanIcon,
  ListIcon,
  ListPlusIcon,
  MoreHorizontalIcon,
  PencilIcon,
} from 'lucide-react';
import { createContext, useContext, useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';

import { Button } from '#components/button';
import { ConfirmDialog } from '#components/confirm-dialog';
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuLabel, ContextMenuSeparator, ContextMenuTrigger } from '#components/context-menu';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '#components/dropdown-menu';
import { AppLink } from '#components/link';
import { Skeleton } from '#components/skeleton';
import { toast } from '#components/toast';
import type { DocNode, FolderNode, HierarchyMoveRequest, HierarchyTarget, LinkDestination, ListNode, ScreenState, SpaceNode } from '#lib/domain';
import { DELETE_DOC_CONFIRM_LABEL, DELETE_DOC_TITLE, deleteDocDescription } from '#lib/doc-lifecycle';
import {
  canCreateSubfolder,
  childLevel,
  FOLDER_ROW_INDENT,
  ITEM_ROW_INDENT,
  LIST_DOC_INDENT,
  type ContainerLevel,
  type FolderLevel,
} from '#lib/folder-tree';
import {
  DRAG_ANNOUNCEMENT,
  DRAG_INSTRUCTIONS,
  dropOutcome,
  dropZone,
  localOnlyPolicyOf,
  MOVE_MENU_LABEL,
  MOVE_REFUSAL,
  moveDecision,
  moveMenuOf,
  policyConfirmation,
  type DropOutcome,
  type DropZone,
  type MoveSubject,
} from '#lib/hierarchy-move';
import { focusRing } from '#lib/styles';

import { DocActionsMenu } from './doc-actions-menu';
import { HierarchyNameDialog, type HierarchyKind, type HierarchyNameRequest } from './hierarchy-name-dialog';
import { MoveStructureDialog, type MoveStructureSubject } from './move-structure-dialog';
import type {} from './dnd-kit-jsx';

export interface HierarchyCreateInput {
  kind: HierarchyKind;
  parent: HierarchyTarget | null;
  name: string;
}

export interface HierarchyRenameInput {
  kind: HierarchyKind;
  id: string;
  name: string;
}

export interface HierarchyEditing {
  onCreate: (input: HierarchyCreateInput) => void;
  onRename?: (input: HierarchyRenameInput) => void;
  onCreateDoc?: (parent: HierarchyTarget) => void;
  onArchiveDoc?: (doc: DocNode) => void;
  onDeleteDoc?: (doc: DocNode) => void;
  onMove?: (request: HierarchyMoveRequest) => void;
  localOnlySpaceIds?: readonly string[] | null;
  localOnlyFailed?: boolean;
  onRetryLocalOnly?: () => void;
  moveReconfirm?: HierarchyMoveRequest | null;
  onMoveReconfirmClose?: () => void;
}

export interface SidebarMovePreview {
  subject: MoveSubject;
  over: MoveSubject;
  zone: DropZone;
}

interface DocMenuActions {
  onArchive: (doc: DocNode) => void;
  onDelete: (doc: DocNode) => void;
  defaultOpenFor: string | undefined;
  moves: ((doc: DocNode) => MoveItems) | null;
}

interface MoveItems {
  moveTo?: () => void;
  up?: () => void;
  down?: () => void;
}

interface SidebarTreeProps {
  spaces: SpaceNode[];
  /** List open now (in List or Board). */
  activeListId?: string | null;
  /** Doc open now. */
  activeDocId?: string | null;
  state?: ScreenState;
  onRetry?: () => void;
  /** Context menu and ⋯ button on each node, to create and rename. */
  editing?: HierarchyEditing;
  /** Id of the node with the menu open on mount (for stories). */
  defaultMenuFor?: string;
  /** A drop indicator drawn on mount, without dragging (for stories). */
  movePreview?: SidebarMovePreview;
  /** The policy confirmation open on mount (for stories). */
  defaultPolicyConfirm?: HierarchyMoveRequest;
  className?: string;
}

interface MenuNode {
  kind: HierarchyKind;
  id: string;
  name: string;
  level?: FolderLevel;
}

type MenuAction =
  | { type: 'create'; kind: HierarchyKind }
  | { type: 'rename' }
  | { type: 'board' }
  | { type: 'new-doc' }
  | { type: 'docs' }
  | { type: 'move-to' }
  | { type: 'move-up' }
  | { type: 'move-down' };

const RENAME_LABEL: Record<HierarchyKind, string> = { space: m.shell.renameSpace, folder: m.shell.renameFolder, list: m.shell.renameList };

type MenuItemSpec = { action: MenuAction; label: string; icon: ReactNode };

function actionsFor(node: MenuNode, withDocs: boolean, withRename: boolean, moves: MoveItems): MenuItemSpec[][] {
  const move: MenuItemSpec[] = [
    ...(moves.moveTo ? [{ action: { type: 'move-to' as const }, label: MOVE_MENU_LABEL.moveTo, icon: <FolderInputIcon /> }] : []),
    ...(moves.up ? [{ action: { type: 'move-up' as const }, label: MOVE_MENU_LABEL.up, icon: <ArrowUpIcon /> }] : []),
    ...(moves.down ? [{ action: { type: 'move-down' as const }, label: MOVE_MENU_LABEL.down, icon: <ArrowDownIcon /> }] : []),
  ];
  return [...actionGroupsFor(node, withDocs, withRename), move].filter((group) => group.length > 0);
}

function actionGroupsFor({ kind, level }: MenuNode, withDocs: boolean, withRename: boolean): MenuItemSpec[][] {
  const rename = withRename ? [{ action: { type: 'rename' as const }, label: RENAME_LABEL[kind], icon: <PencilIcon /> }] : [];
  const newFolder = { action: { type: 'create' as const, kind: 'folder' as const }, label: m.shell.newFolder, icon: <FolderPlusIcon /> };
  const newList = { action: { type: 'create' as const, kind: 'list' as const }, label: m.shell.newList, icon: <ListPlusIcon /> };
  const newDoc = { action: { type: 'new-doc' as const }, label: m.shell.newDoc, icon: <FilePlusIcon /> };
  const docs = { action: { type: 'docs' as const }, label: m.shell.docsHere, icon: <FilesIcon /> };
  const extra = withDocs ? [newDoc] : [];
  const browse = withDocs ? [docs] : [];
  switch (kind) {
    case 'space':
      return [
        [newFolder, newList, ...extra],
        [...browse, ...rename],
      ];
    case 'folder':
      return [[...(canCreateSubfolder(level ?? 1) ? [newFolder] : []), newList, ...extra], [...browse, ...rename]];
    case 'list':
      return [[{ action: { type: 'board' }, label: m.shell.openBoard, icon: <KanbanIcon /> }, ...extra], [...browse, ...rename]];
  }
}

function destinationOf(node: MenuNode, action: MenuAction): LinkDestination | null {
  if (action.type === 'board') return { kind: 'board', listId: node.id };
  if (action.type === 'docs') return { kind: 'docs', location: { kind: node.kind, id: node.id } };
  return null;
}

function NodeMenu({
  node,
  defaultOpen,
  withDocs,
  withRename,
  moves,
  onAction,
  children,
}: {
  node: MenuNode;
  withDocs: boolean;
  withRename: boolean;
  moves: MoveItems;
  defaultOpen: boolean;
  onAction: (node: MenuNode, action: MenuAction) => void;
  children: ReactElement;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const groups = actionsFor(node, withDocs, withRename, moves);
  return (
    <div className="group/node relative">
      <ContextMenu>
        <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
        <ContextMenuContent className="w-52">
          <ContextMenuLabel className="truncate">{node.name}</ContextMenuLabel>
          {groups.map((group, index) => (
            <div key={index}>
              {index > 0 ? <ContextMenuSeparator /> : null}
              {group.map((item) => {
                const destination = destinationOf(node, item.action);
                return destination ? (
                  <ContextMenuItem key={item.label} asChild>
                    <AppLink to={destination}>
                      {item.icon}
                      {item.label}
                    </AppLink>
                  </ContextMenuItem>
                ) : (
                  <ContextMenuItem
                    key={item.label}
                    onSelect={() => {
                      onAction(node, item.action);
                    }}
                  >
                    {item.icon}
                    {item.label}
                  </ContextMenuItem>
                );
              })}
            </div>
          ))}
        </ContextMenuContent>
      </ContextMenu>
      <DropdownMenu open={open} onOpenChange={setOpen} modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={m.shell.actionsOf({ name: node.name })}
            className="absolute top-0.5 right-0.5 bg-sidebar text-muted-foreground opacity-0 group-hover/node:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 hover:bg-accent"
          >
            <MoreHorizontalIcon />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" side="right" className="w-52">
          <DropdownMenuLabel className="truncate">{node.name}</DropdownMenuLabel>
          {groups.map((group, index) => (
            <div key={index}>
              {index > 0 ? <DropdownMenuSeparator /> : null}
              {group.map((item) => {
                const destination = destinationOf(node, item.action);
                return destination ? (
                  <DropdownMenuItem key={item.label} asChild>
                    <AppLink to={destination}>
                      {item.icon}
                      {item.label}
                    </AppLink>
                  </DropdownMenuItem>
                ) : (
                  <DropdownMenuItem
                    key={item.label}
                    onSelect={() => {
                      onAction(node, item.action);
                    }}
                  >
                    {item.icon}
                    {item.label}
                  </DropdownMenuItem>
                );
              })}
            </div>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

interface MoveState {
  indicatorFor: (node: MoveSubject) => { zone: DropZone; reason: string | null } | null;
}

const MoveContext = createContext<MoveState | null>(null);

function dragId(node: MoveSubject): string {
  return `${node.kind}:${node.id}`;
}

function subjectOf(data: unknown): (MoveSubject & { name: string }) | null {
  if (typeof data !== 'object' || data === null || !('kind' in data) || !('id' in data) || !('name' in data)) return null;
  const { kind, id, name } = data;
  if (typeof id !== 'string' || typeof name !== 'string') return null;
  if (kind !== 'space' && kind !== 'folder' && kind !== 'list' && kind !== 'doc') return null;
  return { kind, id, name };
}

function MovableRow({ node, children }: { node: MoveSubject & { name: string }; children: ReactElement }) {
  const move = useContext(MoveContext);
  if (move === null) return children;
  return (
    <DraggableRow node={node} indicator={move.indicatorFor(node)}>
      {children}
    </DraggableRow>
  );
}

function DraggableRow({ node, indicator, children }: { node: MoveSubject & { name: string }; indicator: { zone: DropZone; reason: string | null } | null; children: ReactElement }) {
  const id = dragId(node);
  const { listeners, setNodeRef: setHandleRef, isDragging } = useDraggable({ id, data: node });
  const { setNodeRef: setRowRef } = useDroppable({ id, data: node });
  return (
    <div ref={setRowRef} data-slot="sidebar-move-row" className={cn('group/move relative', isDragging && 'opacity-50')}>
      <span
        ref={setHandleRef}
        {...listeners}
        aria-hidden
        tabIndex={-1}
        data-slot="sidebar-drag-handle"
        className="absolute top-1.5 -left-2 z-sticky flex h-4 w-2.5 cursor-grab touch-none items-center justify-center text-muted-foreground opacity-0 group-hover/move:opacity-100 active:cursor-grabbing"
      >
        <GripVerticalIcon className="size-3" />
      </span>
      {children}
      {indicator === null ? null : <DropIndicator zone={indicator.zone} reason={indicator.reason} />}
    </div>
  );
}

function DropIndicator({ zone, reason }: { zone: DropZone; reason: string | null }) {
  if (reason !== null) {
    return (
      <span data-slot="sidebar-drop-refused" className="pointer-events-none absolute inset-0 flex items-center justify-end rounded-md bg-destructive/10 pr-2 ring-1 ring-destructive">
        <span className="truncate rounded-sm bg-sidebar px-1 text-2xs text-destructive">{reason}</span>
      </span>
    );
  }
  if (zone === 'inside') return <span data-slot="sidebar-drop-inside" className="pointer-events-none absolute inset-0 rounded-md bg-primary/10 ring-1 ring-primary" />;
  return (
    <span
      data-slot={zone === 'before' ? 'sidebar-drop-before' : 'sidebar-drop-after'}
      className={cn('pointer-events-none absolute inset-x-1 h-0.5 rounded-full bg-primary', zone === 'before' ? '-top-px' : '-bottom-px')}
    />
  );
}

const rowBase = cn(
  'flex h-7 w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-left text-sm text-sidebar-foreground',
  'transition-colors duration-fast hover:bg-accent hover:text-accent-foreground',
  focusRing,
);

function Disclosure({ open }: { open: boolean }) {
  return (
    <ChevronRightIcon
      aria-hidden
      className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform duration-fast', open && 'rotate-90')}
    />
  );
}

function SpaceMark({ name }: { name: string }) {
  return (
    <span
      aria-hidden
      className="flex size-5 shrink-0 items-center justify-center rounded-sm bg-foreground text-2xs font-bold text-background"
    >
      {name.charAt(0).toUpperCase()}
    </span>
  );
}

const docRow = cn(
  rowBase,
  'aria-[current=page]:bg-card aria-[current=page]:font-semibold aria-[current=page]:text-foreground aria-[current=page]:shadow-xs aria-[current=page]:ring-1 aria-[current=page]:ring-border',
);

function DocItems({ docs, indent, activeDocId, menu }: { docs: DocNode[]; indent: string; activeDocId: string | null; menu: DocMenuActions | null }) {
  return docs.map((doc) => (
    <li key={doc.id} className={cn(menu && 'group/node relative')}>
      <MovableRow node={{ kind: 'doc', id: doc.id, name: doc.title }}>
        <AppLink to={{ kind: 'doc', docId: doc.id }} aria-current={doc.id === activeDocId ? 'page' : undefined} className={cn(docRow, indent, menu && 'pr-7')}>
          <FileTextIcon aria-hidden className={cn('size-4 shrink-0', doc.id === activeDocId ? 'text-primary' : 'text-muted-foreground')} />
          <span className="min-w-0 flex-1 truncate">{doc.title}</span>
        </AppLink>
      </MovableRow>
      {menu ? (
        <DocActionsMenu
          docRef={doc.id}
          size="icon-xs"
          side="right"
          defaultOpen={menu.defaultOpenFor === doc.id}
          className="absolute top-0.5 right-0.5 bg-sidebar opacity-0 group-focus-within/node:opacity-100 group-hover/node:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 hover:bg-accent"
          onArchive={() => {
            menu.onArchive(doc);
          }}
          onDelete={() => {
            menu.onDelete(doc);
          }}
          {...(menu.moves === null ? {} : docMoveProps(menu.moves(doc)))}
        />
      ) : null}
    </li>
  ));
}

function docMoveProps(items: MoveItems): { onMoveTo?: () => void; onMoveUp?: () => void; onMoveDown?: () => void } {
  return {
    ...(items.moveTo ? { onMoveTo: items.moveTo } : {}),
    ...(items.up ? { onMoveUp: items.up } : {}),
    ...(items.down ? { onMoveDown: items.down } : {}),
  };
}

function ListItem({
  list,
  active,
  activeDocId,
  container,
  wrap,
  docMenu,
}: {
  list: ListNode;
  active: boolean;
  activeDocId: string | null;
  container: ContainerLevel;
  wrap: (node: MenuNode, row: ReactElement) => ReactElement;
  docMenu: DocMenuActions | null;
}) {
  return (
    <li>
      {wrap(
        { kind: 'list', id: list.id, name: list.name },
        <AppLink
        to={{ kind: 'list', listId: list.id }}
        aria-current={active ? 'page' : undefined}
        className={cn(
          rowBase,
          ITEM_ROW_INDENT[container],
          'aria-[current=page]:bg-card aria-[current=page]:font-semibold aria-[current=page]:text-foreground aria-[current=page]:shadow-xs aria-[current=page]:ring-1 aria-[current=page]:ring-border',
        )}
      >
        <ListIcon aria-hidden className={cn('size-4 shrink-0', active ? 'text-primary' : 'text-muted-foreground')} />
        <span className="min-w-0 flex-1 truncate">{list.name}</span>
        {list.openCount > 0 ? (
          <span className="text-xs text-muted-foreground tabular-nums group-hover/node:invisible group-has-data-[state=open]/node:invisible">
            {list.openCount}
          </span>
        ) : null}
      </AppLink>,
      )}
      {list.docs && list.docs.length > 0 ? (
        <ul className="mt-0.5 flex flex-col gap-0.5">
          <DocItems docs={list.docs} indent={LIST_DOC_INDENT[container]} activeDocId={activeDocId} menu={docMenu} />
        </ul>
      ) : null}
    </li>
  );
}

function FolderItem({
  folder,
  level,
  collapsed,
  onToggle,
  activeListId,
  activeDocId,
  wrap,
  docMenu,
}: {
  folder: FolderNode;
  level: FolderLevel;
  collapsed: ReadonlySet<string>;
  onToggle: (id: string) => void;
  activeListId: string | null;
  activeDocId: string | null;
  wrap: (node: MenuNode, row: ReactElement) => ReactElement;
  docMenu: DocMenuActions | null;
}) {
  const open = !collapsed.has(folder.id);
  const next = childLevel(level);
  return (
    <li>
      {wrap(
        { kind: 'folder', id: folder.id, name: folder.name, level },
        <button
          type="button"
          aria-expanded={open}
          onClick={() => {
            onToggle(folder.id);
          }}
          className={cn(rowBase, FOLDER_ROW_INDENT[level])}
        >
          <Disclosure open={open} />
          <FolderIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="truncate">{folder.name}</span>
        </button>,
      )}
      {open ? (
        <ul className="mt-0.5 flex flex-col gap-0.5">
          {next === null
            ? null
            : (folder.folders ?? []).map((child) => (
                <FolderItem
                  key={child.id}
                  folder={child}
                  level={next}
                  collapsed={collapsed}
                  onToggle={onToggle}
                  activeListId={activeListId}
                  activeDocId={activeDocId}
                  wrap={wrap}
                  docMenu={docMenu}
                />
              ))}
          {folder.lists.map((list) => (
            <ListItem key={list.id} list={list} container={level} active={list.id === activeListId} activeDocId={activeDocId} wrap={wrap} docMenu={docMenu} />
          ))}
          <DocItems docs={folder.docs ?? []} indent={ITEM_ROW_INDENT[level]} activeDocId={activeDocId} menu={docMenu} />
        </ul>
      ) : null}
    </li>
  );
}

const EXPAND_ON_HOVER_MS = 600;

function SidebarTree({
  spaces,
  activeListId = null,
  activeDocId = null,
  state = 'ready',
  onRetry,
  editing,
  defaultMenuFor,
  movePreview,
  defaultPolicyConfirm,
  className,
}: SidebarTreeProps) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [request, setRequest] = useState<{ name: HierarchyNameRequest; node: MenuNode } | null>(null);
  const [deleting, setDeleting] = useState<DocNode | null>(null);
  const [drag, setDrag] = useState<{ subject: MoveSubject & { name: string }; over: MoveSubject | null; zone: DropZone; outcome: DropOutcome } | null>(null);
  const [confirming, setConfirming] = useState<HierarchyMoveRequest | null>(defaultPolicyConfirm ?? null);
  const [movingTo, setMovingTo] = useState<MoveStructureSubject | null>(null);
  const hover = useRef<{ id: string; timer: ReturnType<typeof setTimeout> } | null>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  const onMove = editing?.onMove;
  const localOnlyFailed = editing?.localOnlyFailed === true;
  const onRetryLocalOnly = editing?.onRetryLocalOnly;
  const localOnly = localOnlyPolicyOf(editing?.localOnlySpaceIds, localOnlyFailed);
  const lastDrag = useRef<{ over: MoveSubject | null; zone: DropZone; outcome: DropOutcome } | null>(null);
  const reconfirm = editing?.moveReconfirm ?? null;
  const onArchiveDoc = editing?.onArchiveDoc;
  const onDeleteDoc = editing?.onDeleteDoc;
  const docMenu: DocMenuActions | null =
    onArchiveDoc && onDeleteDoc
      ? { onArchive: onArchiveDoc, onDelete: setDeleting, defaultOpenFor: defaultMenuFor, moves: onMove ? (doc) => movesFor({ kind: 'doc', id: doc.id, name: doc.title }) : null }
      : null;

  useEffect(
    () => () => {
      if (hover.current) clearTimeout(hover.current.timer);
    },
    [],
  );

  function requestMove(subject: MoveSubject, target: { parent: HierarchyTarget | null; beforeId: string | null; afterId: string | null }) {
    if (!onMove) return;
    const decision = moveDecision(spaces, subject, target, localOnly);
    if (decision?.kind === 'send') onMove(decision.request);
    else if (decision?.kind === 'confirm') setConfirming(decision.request);
  }

  function movesFor(node: MoveSubject & { name: string }): MoveItems {
    if (!onMove) return {};
    const { moveTo, up, down } = moveMenuOf(spaces, node);
    const kind = node.kind;
    return {
      ...(!moveTo || kind === 'space' ? {} : { moveTo: () => {
        setMovingTo({ kind, id: node.id, name: node.name });
      } }),
      ...(up === null ? {} : { up: () => {
        requestMove(node, up);
      } }),
      ...(down === null ? {} : { down: () => {
        requestMove(node, down);
      } }),
    };
  }

  function scheduleExpand(over: MoveSubject | null, zone: DropZone) {
    const id = over !== null && zone === 'inside' && (over.kind === 'space' || over.kind === 'folder') && collapsed.has(over.id) ? over.id : null;
    if (hover.current?.id === id) return;
    if (hover.current) clearTimeout(hover.current.timer);
    hover.current = id === null ? null : {
      id,
      timer: setTimeout(() => {
        setCollapsed((current) => {
          const next = new Set(current);
          next.delete(id);
          return next;
        });
        hover.current = null;
      }, EXPAND_ON_HOVER_MS),
    };
  }

  function onDragMove(event: DragMoveEvent) {
    const subject = subjectOf(event.active.data.current);
    if (subject === null) return;
    const over = event.over === null ? null : subjectOf(event.over.data.current);
    const start = 'clientY' in event.activatorEvent && typeof event.activatorEvent.clientY === 'number' ? event.activatorEvent.clientY : null;
    const rect = event.over?.rect ?? null;
    const zone = over === null || rect === null ? 'inside' : dropZone(rect, start === null ? null : start + event.delta.y, over.kind, subject.kind);
    const outcome: DropOutcome = over === null ? { kind: 'unchanged' } : dropOutcome(spaces, subject, over, zone, localOnly);
    lastDrag.current = { over, zone, outcome };
    scheduleExpand(over, zone);
    setDrag((current) =>
      current !== null && current.over?.kind === over?.kind && current.over?.id === over?.id && current.zone === zone ? current : { subject, over, zone, outcome },
    );
  }

  function endDrag() {
    if (hover.current) clearTimeout(hover.current.timer);
    hover.current = null;
    setDrag(null);
  }

  const preview = drag ?? (movePreview ? { ...movePreview, outcome: dropOutcome(spaces, movePreview.subject, movePreview.over, movePreview.zone, localOnly) } : null);

  const nameOfDrag = (data: unknown) => subjectOf(data)?.name ?? '';
  const lastOf = (over: unknown): { overName: string | null; zone: DropZone; outcome: DropOutcome } => {
    const overNode = subjectOf(over);
    const last = lastDrag.current;
    if (overNode === null) return { overName: null, zone: 'inside', outcome: { kind: 'unchanged' } };
    const same = last !== null && last.over?.kind === overNode.kind && last.over.id === overNode.id;
    return { overName: overNode.name, zone: same ? last.zone : 'inside', outcome: same ? last.outcome : { kind: 'unchanged' } };
  };
  const announcements: Announcements = {
    onDragStart: ({ active }) => DRAG_ANNOUNCEMENT.start(nameOfDrag(active.data.current)),
    onDragOver: ({ active, over }) => {
      const at = lastOf(over?.data.current);
      return DRAG_ANNOUNCEMENT.over(nameOfDrag(active.data.current), at.overName, at.zone, at.outcome);
    },
    onDragEnd: ({ active, over }) => {
      const at = lastOf(over?.data.current);
      return DRAG_ANNOUNCEMENT.end(nameOfDrag(active.data.current), at.overName, at.zone, at.outcome);
    },
    onDragCancel: ({ active }) => DRAG_ANNOUNCEMENT.cancel(nameOfDrag(active.data.current)),
  };
  const moveState: MoveState | null = onMove
    ? {
        indicatorFor: (node) => {
          if (preview?.over == null || preview.over.kind !== node.kind || preview.over.id !== node.id || preview.outcome.kind === 'unchanged') return null;
          return { zone: preview.zone, reason: preview.outcome.kind === 'refused' ? preview.outcome.reason : null };
        },
      }
    : null;
  const policyRequest = confirming ?? reconfirm;
  const policyTexts = policyRequest?.policyChange ? policyConfirmation(policyRequest.policyChange) : null;

  function onAction(node: MenuNode, action: MenuAction) {
    if (action.type === 'board' || action.type === 'docs') return;
    if (action.type === 'move-to' || action.type === 'move-up' || action.type === 'move-down') {
      const items = movesFor(node);
      (action.type === 'move-to' ? items.moveTo : action.type === 'move-up' ? items.up : items.down)?.();
      return;
    }
    if (action.type === 'new-doc') {
      editing?.onCreateDoc?.({ kind: node.kind, id: node.id });
      return;
    }
    setRequest({
      node,
      name:
        action.type === 'rename'
          ? { mode: 'rename', kind: node.kind, currentName: node.name }
          : { mode: 'create', kind: action.kind, parentName: node.name },
    });
  }

  function submit(name: string) {
    if (!request || !editing) return;
    if (request.name.mode === 'rename') {
      editing.onRename?.({ kind: request.node.kind, id: request.node.id, name });
    } else {
      editing.onCreate({ kind: request.name.kind, parent: { kind: request.node.kind, id: request.node.id }, name });
    }
    setRequest(null);
  }

  function wrap(node: MenuNode, row: ReactElement): ReactElement {
    if (!editing) return row;
    return (
      <MovableRow key={node.id} node={node}>
        <NodeMenu
          node={node}
          defaultOpen={defaultMenuFor === node.id}
          withDocs={editing.onCreateDoc !== undefined}
          withRename={editing.onRename !== undefined}
          moves={movesFor(node)}
          onAction={onAction}
        >
          {row}
        </NodeMenu>
      </MovableRow>
    );
  }

  function toggle(id: string) {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  if (state === 'loading') {
    return (
      <div className={cn('flex flex-col gap-2 px-2', className)} aria-busy>
        {Array.from({ length: 6 }, (_, index) => (
          <Skeleton key={index} className={cn('h-4', index % 3 === 0 ? 'w-3/4' : 'ml-6 w-1/2')} />
        ))}
        <span className="sr-only">{m.shell.loadingSpaces}</span>
      </div>
    );
  }

  if (state === 'error') {
    return (
      <div role="alert" className={cn('flex flex-col gap-2 px-3 text-sm', className)}>
        <p className="text-muted-foreground">{m.shell.spacesFailed}</p>
        {onRetry ? (
          <Button variant="outline" size="xs" className="self-start" onClick={onRetry}>
            {m.common.tryAgain}
          </Button>
        ) : null}
      </div>
    );
  }

  if (spaces.length === 0) {
    return (
      <p className={cn('px-3 text-sm text-muted-foreground', className)}>
        {m.shell.noSpacesYet}
      </p>
    );
  }

  const tree = (
      <ul className="flex flex-col gap-0.5">
        {spaces.map((space) => {
          const open = !collapsed.has(space.id);
          return (
            <li key={space.id}>
              {wrap(
                { kind: 'space', id: space.id, name: space.name },
                <button
                  type="button"
                  aria-expanded={open}
                  onClick={() => {
                    toggle(space.id);
                  }}
                  className={cn(rowBase, 'font-semibold text-foreground')}
                >
                  <Disclosure open={open} />
                  <SpaceMark name={space.name} />
                  <span className="truncate">{space.name}</span>
                </button>,
              )}
              {open ? (
                <ul className="mt-0.5 flex flex-col gap-0.5">
                  {space.folders.map((folder) => (
                    <FolderItem
                      key={folder.id}
                      folder={folder}
                      level={1}
                      collapsed={collapsed}
                      onToggle={toggle}
                      activeListId={activeListId}
                      activeDocId={activeDocId}
                      wrap={wrap}
                      docMenu={docMenu}
                    />
                  ))}
                  {space.lists.map((list) => (
                    <ListItem key={list.id} list={list} container={0} active={list.id === activeListId} activeDocId={activeDocId} wrap={wrap} docMenu={docMenu} />
                  ))}
                  <DocItems docs={space.docs ?? []} indent="pl-6" activeDocId={activeDocId} menu={docMenu} />
                </ul>
              ) : null}
            </li>
          );
        })}
      </ul>
  );

  return (
    <nav aria-label={m.shell.spaces} className={cn('flex flex-col gap-0.5 px-2', className)}>
      {moveState ? (
        <MoveContext.Provider value={moveState}>
          <DndContext
            sensors={sensors}
            collisionDetection={pointerWithin}
            accessibility={{ announcements, screenReaderInstructions: { draggable: DRAG_INSTRUCTIONS } }}
            onDragStart={({ active }) => {
              const subject = subjectOf(active.data.current);
              lastDrag.current = null;
              if (subject) setDrag({ subject, over: null, zone: 'inside', outcome: { kind: 'unchanged' } });
            }}
            onDragMove={onDragMove}
            onDragOver={onDragMove}
            onDragCancel={endDrag}
            onDragEnd={() => {
              const done = drag;
              endDrag();
              if (done?.outcome.kind === 'move') requestMove(done.subject, done.outcome.target);
              else if (done?.outcome.kind === 'refused' && done.outcome.reason === MOVE_REFUSAL.policyFailed) {
                toast.error(m.shell.policyFailedTitle, {
                  description: m.shell.nothingMoved,
                  ...(onRetryLocalOnly ? { action: { label: m.common.tryAgain, onClick: onRetryLocalOnly } } : {}),
                });
              }
            }}
          >
            {tree}
            <DragOverlay dropAnimation={null}>
              {drag ? (
                <span data-slot="sidebar-drag-ghost" className="flex h-7 max-w-56 items-center gap-1.5 rounded-md bg-card px-2 text-sm text-foreground shadow-md ring-1 ring-border">
                  <GripVerticalIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
                  <span className="truncate">{drag.subject.name}</span>
                </span>
              ) : null}
            </DragOverlay>
          </DndContext>
        </MoveContext.Provider>
      ) : (
        tree
      )}
      {onMove ? (
        <>
          <MoveStructureDialog
            subject={movingTo}
            spaces={spaces}
            localOnlySpaceIds={editing.localOnlySpaceIds === undefined ? [] : editing.localOnlySpaceIds}
            localOnlyFailed={localOnlyFailed}
            {...(onRetryLocalOnly ? { onRetryLocalOnly } : {})}
            onOpenChange={(open) => {
              if (!open) setMovingTo(null);
            }}
            onSubmit={(move) => {
              setMovingTo(null);
              onMove(move);
            }}
          />
          <ConfirmDialog
            open={policyTexts !== null}
            onOpenChange={(open) => {
              if (open) return;
              setConfirming(null);
              if (reconfirm) editing.onMoveReconfirmClose?.();
            }}
            title={policyTexts?.title ?? ''}
            description={policyTexts?.description ?? ''}
            confirmLabel={policyTexts?.confirmLabel ?? ''}
            tone="default"
            onConfirm={() => {
              if (policyRequest) onMove(policyRequest);
              setConfirming(null);
              if (reconfirm) editing.onMoveReconfirmClose?.();
            }}
          />
        </>
      ) : null}
      {editing ? (
        <HierarchyNameDialog
          request={request?.name ?? null}
          onOpenChange={(open) => {
            if (!open) setRequest(null);
          }}
          onSubmit={submit}
        />
      ) : null}
      {docMenu ? (
        <ConfirmDialog
          open={deleting !== null}
          onOpenChange={(open) => {
            if (!open) setDeleting(null);
          }}
          title={DELETE_DOC_TITLE}
          description={deleteDocDescription()}
          confirmLabel={DELETE_DOC_CONFIRM_LABEL}
          onConfirm={() => {
            if (deleting) onDeleteDoc?.(deleting);
            setDeleting(null);
          }}
        />
      ) : null}
    </nav>
  );
}

export { SidebarTree, type SidebarTreeProps };
