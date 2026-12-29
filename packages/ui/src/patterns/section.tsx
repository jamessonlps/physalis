import { cn } from 'cn';
import { ChevronRightIcon } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';

import { focusRing } from '#lib/styles';

interface SectionProps {
  /** Title (h2). It can be text or a component, such as the StatusBadge of a group. */
  title: ReactNode;
  /** Item count, next to the title. */
  count?: number;
  /** Short explanation next to the title; hidden on mobile. */
  hint?: ReactNode;
  /** danger when the group needs attention, such as "Overdue". */
  tone?: 'default' | 'danger';
  /** Buttons on the right of the title. */
  actions?: ReactNode;
  /** The title becomes a button that collapses and expands the content. */
  collapsible?: boolean;
  /** Open or collapsed, when controlled from outside. */
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}

function Section({
  title,
  count,
  hint,
  tone = 'default',
  actions,
  collapsible = false,
  open: controlledOpen,
  defaultOpen = true,
  onOpenChange,
  children,
}: SectionProps) {
  const headingId = useId();
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const open = controlledOpen ?? uncontrolledOpen;

  function toggle() {
    setUncontrolledOpen(!open);
    onOpenChange?.(!open);
  }

  const heading = (
    <>
      <span className={cn('text-lg font-bold', tone === 'danger' ? 'text-priority-urgent' : 'text-foreground')}>
        {title}
      </span>
      {count === undefined ? null : <span className="text-sm text-muted-foreground tabular-nums">{count}</span>}
    </>
  );

  return (
    <section data-slot="section" aria-labelledby={headingId} className="flex flex-col">
      <div className="flex min-h-9 items-center gap-2 pb-2">
        {collapsible ? (
          <h2 id={headingId} className="flex">
            <button
              type="button"
              aria-expanded={open}
              onClick={toggle}
              className={cn(
                '-ml-1 flex cursor-pointer items-center gap-2 rounded-md py-1 pr-2 pl-1 transition-colors duration-fast hover:bg-accent/60',
                focusRing,
              )}
            >
              <ChevronRightIcon
                aria-hidden
                className={cn('size-4 text-muted-foreground transition-transform duration-fast', open && 'rotate-90')}
              />
              {heading}
            </button>
          </h2>
        ) : (
          <h2 id={headingId} className="flex items-baseline gap-2">
            {heading}
          </h2>
        )}
        {hint ? <span className="hidden text-xs text-muted-foreground sm:inline">{hint}</span> : null}
        {actions ? (
          <>
            <span className="flex-1" />
            {actions}
          </>
        ) : null}
      </div>
      {open ? children : null}
    </section>
  );
}

export { Section, type SectionProps };
