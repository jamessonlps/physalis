import { m } from '@physalis/i18n';
import { cn } from 'cn';
import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';

import { focusRing } from '#lib/styles';

export const propertyButton = cn(
  'flex h-8 min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-left text-sm',
  'transition-colors duration-fast hover:bg-accent disabled:cursor-default disabled:hover:bg-transparent',
  focusRing,
);

export function Property({
  icon: Icon,
  label,
  children,
  className,
  slot,
  align = 'center',
}: {
  icon: LucideIcon;
  label: string;
  children: ReactNode;
  className?: string;
  slot?: string;
  align?: 'center' | 'start';
}) {
  return (
    <div {...(slot === undefined ? {} : { 'data-slot': slot })} className={cn('flex min-h-9 gap-2', align === 'start' ? 'items-start' : 'items-center', className)}>
      <dt className={cn('flex w-24 shrink-0 items-center gap-2 text-sm whitespace-nowrap text-muted-foreground', align === 'start' && 'h-9')}>
        <Icon aria-hidden className="size-4" />
        {label}
      </dt>
      <dd className={cn('flex min-w-0 flex-1', align === 'start' ? 'items-start' : 'items-center')}>{children}</dd>
    </div>
  );
}

export function Empty({ children = m.tasks.empty }: { children?: ReactNode }) {
  return <span className="text-muted-foreground">{children}</span>;
}

export function SectionHeading({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="mb-2 flex min-h-8 items-center gap-2">
      <h3 className="text-sm font-bold text-foreground">{children}</h3>
      {aside}
    </div>
  );
}
