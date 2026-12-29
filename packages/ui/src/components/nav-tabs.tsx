import { cn } from 'cn';
import type { ComponentProps, ReactNode } from 'react';

import { AppLink } from '#components/link';
import type { LinkDestination } from '#lib/domain';
import { focusRing } from '#lib/styles';

function NavTabs({ className, children, ...props }: ComponentProps<'nav'>) {
  return (
    <nav data-slot="nav-tabs" className={cn('flex h-9 items-stretch gap-5 border-b border-border', className)} {...props}>
      {children}
    </nav>
  );
}

function NavTab({
  to,
  current,
  icon,
  children,
}: {
  to: LinkDestination;
  current: boolean;
  icon?: ReactNode;
  children: ReactNode;
}) {
  return (
    <AppLink
      to={to}
      aria-current={current ? 'page' : undefined}
      className={cn(
        'relative inline-flex items-center gap-1.5 rounded-sm px-0.5 text-sm font-semibold text-muted-foreground',
        'transition-colors duration-fast hover:text-foreground [&_svg]:size-4 [&_svg]:shrink-0',
        'after:absolute after:inset-x-0 after:-bottom-px after:h-0.5 after:rounded-full',
        'aria-[current=page]:text-foreground aria-[current=page]:after:bg-primary',
        focusRing,
      )}
    >
      {icon}
      {children}
    </AppLink>
  );
}

export { NavTabs, NavTab };
