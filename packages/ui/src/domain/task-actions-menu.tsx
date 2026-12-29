import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { MoreHorizontalIcon, SquareArrowOutUpRightIcon, Trash2Icon } from 'lucide-react';
import type { ComponentProps } from 'react';

import { Button } from '#components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '#components/dropdown-menu';

interface TaskActionsMenuProps extends Omit<ComponentProps<typeof Button>, 'children' | 'onClick' | 'variant' | 'size'> {
  /** Task ref, in the button's accessible name. */
  taskRef: string;
  /** Opens the task; without this function, the "Open" item does not appear. */
  onOpen?: () => void;
  /** Asks to move the task to the "Trash" (the confirmation dialog belongs to the caller). The last item, in red and separated. */
  onDelete: () => void;
  /** Menu open on mount (for stories). */
  defaultOpen?: boolean;
}

function TaskActionsMenu({ taskRef, onOpen, onDelete, defaultOpen = false, className, ...props }: TaskActionsMenuProps) {
  return (
    <DropdownMenu modal={false} {...(defaultOpen ? { defaultOpen } : {})}>
      <DropdownMenuTrigger asChild>
        <Button
          {...props}
          data-slot="task-actions-trigger"
          variant="ghost"
          size="icon-xs"
          aria-label={m.tasks.moreActionsFor({ ref: taskRef })}
          className={cn('text-muted-foreground', className)}
          onClick={(event) => {
            event.stopPropagation();
          }}
          onPointerDown={(event) => {
            event.stopPropagation();
          }}
          onKeyDown={(event) => {
            event.stopPropagation();
          }}
        >
          <MoreHorizontalIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-48"
        onClick={(event) => {
          event.stopPropagation();
        }}
        onKeyDown={(event) => {
          event.stopPropagation();
        }}
      >
        {onOpen ? (
          <>
            <DropdownMenuItem onSelect={onOpen}>
              <SquareArrowOutUpRightIcon />
              {m.tasks.open}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        ) : null}
        <DropdownMenuItem variant="destructive" onSelect={onDelete}>
          <Trash2Icon />
          {m.tasks.delete}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export { TaskActionsMenu, type TaskActionsMenuProps };
