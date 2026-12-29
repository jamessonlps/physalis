import { cn } from 'cn';
import { ChevronRightIcon } from 'lucide-react';
import { useId, type ReactNode } from 'react';

import { focusRing } from '#lib/styles';

interface CollapsibleGroupProps {
  /** Group title: text, or a component such as the StatusBadge of a status group. */
  title: ReactNode;
  /** How many items the group has, beside the title. */
  count?: number;
  /** Heading level of the title (3 or 4). Without it, the group is labelled by its title but is not a heading, as a status group is. */
  heading?: 3 | 4 | undefined;
  /** Open or collapsed; the caller keeps the state. */
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Level of the group in the tree, from 0: the indent and the weight of the title. */
  level?: 0 | 1 | 2;
  children: ReactNode;
}

const TITLE_CLASS = ['text-base font-semibold', 'text-sm font-semibold', 'text-sm font-medium'] as const;
const INDENT_CLASS = ['', 'pl-4', 'pl-8'] as const;

function CollapsibleGroup({ title, count, heading, open, onOpenChange, level = 0, children }: CollapsibleGroupProps) {
  const labelId = useId();
  const button = (
    <button
      type="button"
      id={heading === undefined ? labelId : undefined}
      aria-expanded={open}
      onClick={() => {
        onOpenChange(!open);
      }}
      className={cn(
        '-ml-1 flex min-h-8 min-w-0 cursor-pointer items-center gap-1.5 rounded-md py-0.5 pr-2 pl-1 text-left transition-colors duration-fast hover:bg-accent/60',
        focusRing,
      )}
    >
      <ChevronRightIcon
        aria-hidden
        className={cn('size-4 shrink-0 text-muted-foreground transition-transform duration-fast', open && 'rotate-90')}
      />
      <span className={cn('min-w-0 text-foreground', TITLE_CLASS[level])}>{title}</span>
      {count === undefined ? null : <span className="text-xs text-muted-foreground tabular-nums">{count}</span>}
    </button>
  );

  return (
    <div
      data-slot="collapsible-group"
      role={heading === undefined ? 'group' : undefined}
      aria-labelledby={heading === undefined ? labelId : undefined}
      className="flex flex-col"
    >
      <div className={cn('flex', INDENT_CLASS[level])}>
        {heading === 3 ? <h3 id={labelId} className="flex min-w-0">{button}</h3> : null}
        {heading === 4 ? <h4 id={labelId} className="flex min-w-0">{button}</h4> : null}
        {heading === undefined ? button : null}
      </div>
      {open ? children : null}
    </div>
  );
}

export { CollapsibleGroup, type CollapsibleGroupProps };
