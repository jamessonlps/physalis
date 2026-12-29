import { cn } from 'cn';
import { CircleAlertIcon, CircleCheckIcon, InfoIcon, TriangleAlertIcon, type LucideIcon } from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';

export type CalloutTone = 'info' | 'success' | 'warning' | 'error';

const TONE: Record<CalloutTone, { icon: LucideIcon; box: string; mark: string }> = {
  info: { icon: InfoIcon, box: 'border-primary/30 bg-primary/6', mark: 'text-primary' },
  success: { icon: CircleCheckIcon, box: 'border-success/40 bg-success/10', mark: 'text-success' },
  warning: { icon: TriangleAlertIcon, box: 'border-warning/60 bg-warning/12', mark: 'text-warning' },
  error: { icon: CircleAlertIcon, box: 'border-destructive/40 bg-destructive/8', mark: 'text-destructive' },
};

interface CalloutProps extends Omit<ComponentProps<'div'>, 'title'> {
  tone?: CalloutTone;
  /** Bold sentence that says what happened. */
  title?: ReactNode;
  /** What this changes for the person and what to do. */
  children?: ReactNode;
  /** Response buttons, such as those of a revision conflict. */
  actions?: ReactNode;
}

function Callout({ tone = 'info', title, children, actions, className, role, ...props }: CalloutProps) {
  const { icon: Icon, box, mark } = TONE[tone];
  return (
    <div
      data-slot="callout"
      data-tone={tone}
      role={role ?? (tone === 'error' ? 'alert' : 'status')}
      className={cn('flex gap-3 rounded-lg border p-3 text-sm text-foreground', box, className)}
      {...props}
    >
      <Icon aria-hidden className={cn('mt-0.5 size-4 shrink-0', mark)} />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        {title || children ? (
          <div className="flex flex-col gap-0.5">
            {title ? <p className="font-bold">{title}</p> : null}
            {children ? <div className="text-pretty">{children}</div> : null}
          </div>
        ) : null}
        {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
      </div>
    </div>
  );
}

export { Callout, type CalloutProps };
