import { cn } from 'cn';
import {
  CheckCheckIcon,
  CircleAlertIcon,
  CloudOffIcon,
  ListPlusIcon,
  LockKeyholeIcon,
  SearchXIcon,
  type LucideIcon,
} from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';

type EmptyStateKind = 'empty' | 'no-results' | 'done' | 'error' | 'degraded' | 'forbidden';

const KIND_ICON: Record<EmptyStateKind, LucideIcon> = {
  empty: ListPlusIcon,
  'no-results': SearchXIcon,
  done: CheckCheckIcon,
  error: CircleAlertIcon,
  degraded: CloudOffIcon,
  forbidden: LockKeyholeIcon,
};

const KIND_ACCENT: Record<EmptyStateKind, string> = {
  empty: 'bg-primary text-primary-foreground',
  'no-results': 'bg-secondary text-secondary-foreground',
  done: 'bg-success text-background',
  error: 'bg-destructive text-destructive-foreground',
  degraded: 'bg-warning text-warning-foreground',
  forbidden: 'bg-foreground text-background',
};

function NotebookPage({ kind }: { kind: EmptyStateKind }) {
  const Icon = KIND_ICON[kind];
  return (
    <div aria-hidden className="relative size-16 shrink-0">
      <svg viewBox="0 0 64 64" className="size-16">
        <rect x="6" y="4" width="46" height="56" rx="6" className="fill-card stroke-input" strokeWidth="1.5" />
        <line x1="15" y1="4.75" x2="15" y2="59.25" className="stroke-priority-urgent/50" strokeWidth="1.25" />
        {[18, 27, 36, 45].map((y) => (
          <line key={y} x1="20" y1={y} x2="45" y2={y} className="stroke-border" strokeWidth="1.5" strokeLinecap="round" />
        ))}
      </svg>
      <span
        className={cn(
          'absolute right-0 bottom-0 flex size-7 items-center justify-center rounded-md shadow-sm ring-3 ring-background',
          KIND_ACCENT[kind],
        )}
      >
        <Icon className="size-4" />
      </span>
    </div>
  );
}

interface EmptyStateProps extends Omit<ComponentProps<'div'>, 'title'> {
  kind?: EmptyStateKind;
  title: string;
  description?: ReactNode;
  /** Main action, like a button to create or to try again. */
  action?: ReactNode;
  size?: 'sm' | 'md';
}

function EmptyState({
  kind = 'empty',
  title,
  description,
  action,
  size = 'md',
  className,
  ...props
}: EmptyStateProps) {
  return (
    <div
      data-slot="empty-state"
      data-kind={kind}
      role={kind === 'error' ? 'alert' : 'status'}
      className={cn(
        'flex w-full flex-col items-center gap-3 text-center',
        size === 'md' ? 'px-6 py-12' : 'px-4 py-6',
        className,
      )}
      {...props}
    >
      {size === 'md' ? <NotebookPage kind={kind} /> : null}
      <div className="flex max-w-sm flex-col gap-1">
        <p className={cn('font-bold text-foreground', size === 'md' ? 'text-lg' : 'text-base')}>{title}</p>
        {description ? <div className="text-sm text-muted-foreground">{description}</div> : null}
      </div>
      {action ? <div className="mt-1 flex flex-wrap justify-center gap-2">{action}</div> : null}
    </div>
  );
}

export { EmptyState, type EmptyStateKind, type EmptyStateProps };
