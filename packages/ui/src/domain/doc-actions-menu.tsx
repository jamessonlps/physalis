import { cn } from 'cn';
import { ArchiveIcon, ArrowDownIcon, ArrowUpIcon, FolderInputIcon, HistoryIcon, MoreHorizontalIcon, Trash2Icon } from 'lucide-react';
import type { ComponentProps } from 'react';

import { Button } from '#components/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '#components/dropdown-menu';
import { DOC_ARCHIVE_LABEL, DOC_DELETE_LABEL, docActionsLabel } from '#lib/doc-lifecycle';
import { DOC_VERSIONS_TITLE } from '#lib/doc-versions';
import { MOVE_MENU_LABEL } from '#lib/hierarchy-move';

interface DocActionsMenuProps extends Omit<ComponentProps<typeof Button>, 'children' | 'onClick' | 'variant'> {
  /** Doc ref (DOC-n), in the button's accessible name. */
  docRef: string;
  /** Archives the doc, without confirmation (the container shows the toast with "Undo"). */
  onArchive: () => void;
  /** Asks to move the doc to the "Trash" (the confirmation dialog belongs to the caller). The last item, in red and separated. */
  onDelete: () => void;
  /** With these functions, the menu gets "Move to…", "Move up" and "Move down" (each only when given). */
  onMoveTo?: () => void;
  onMoveUp?: () => void;
  onMoveDown?: () => void;
  /** Opens the "Version history" of the doc; with it, the menu starts with that item (only on the doc page). */
  onOpenHistory?: () => void;
  /** Menu open on mount (for stories). */
  defaultOpen?: boolean;
  /** Where the menu opens from the button. */
  side?: 'bottom' | 'right';
}

function DocActionsMenu({
  docRef,
  onArchive,
  onDelete,
  onMoveTo,
  onMoveUp,
  onMoveDown,
  onOpenHistory,
  defaultOpen = false,
  side = 'bottom',
  size = 'icon-sm',
  className,
  ...props
}: DocActionsMenuProps) {
  const moves = [
    { label: MOVE_MENU_LABEL.moveTo, icon: <FolderInputIcon />, onSelect: onMoveTo },
    { label: MOVE_MENU_LABEL.up, icon: <ArrowUpIcon />, onSelect: onMoveUp },
    { label: MOVE_MENU_LABEL.down, icon: <ArrowDownIcon />, onSelect: onMoveDown },
  ].filter((item) => item.onSelect !== undefined);
  return (
    <DropdownMenu modal={false} {...(defaultOpen ? { defaultOpen } : {})}>
      <DropdownMenuTrigger asChild>
        <Button {...props} data-slot="doc-actions-trigger" variant="ghost" size={size} aria-label={docActionsLabel(docRef)} className={cn('text-muted-foreground', className)}>
          <MoreHorizontalIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align={side === 'right' ? 'start' : 'end'} side={side} className="w-48">
        {onOpenHistory ? (
          <>
            <DropdownMenuItem onSelect={onOpenHistory}>
              <HistoryIcon />
              {DOC_VERSIONS_TITLE}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        ) : null}
        {moves.map((item) => (
          <DropdownMenuItem key={item.label} onSelect={item.onSelect}>
            {item.icon}
            {item.label}
          </DropdownMenuItem>
        ))}
        {moves.length > 0 ? <DropdownMenuSeparator /> : null}
        <DropdownMenuItem onSelect={onArchive}>
          <ArchiveIcon />
          {DOC_ARCHIVE_LABEL}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onSelect={onDelete}>
          <Trash2Icon />
          {DOC_DELETE_LABEL}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export { DocActionsMenu, type DocActionsMenuProps };
