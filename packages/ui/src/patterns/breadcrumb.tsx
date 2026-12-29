import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { ChevronRightIcon } from 'lucide-react';

import { AppLink } from '#components/link';
import type { LinkDestination } from '#lib/domain';
import { focusRing } from '#lib/styles';

export interface BreadcrumbItem {
  label: string;
  to?: LinkDestination;
}

interface BreadcrumbProps {
  items: BreadcrumbItem[];
  /** Name of the navigation for screen readers. */
  label?: string;
  className?: string;
}

function Breadcrumb({ items, label = m.shell.breadcrumb, className }: BreadcrumbProps) {
  if (items.length === 0) return null;
  return (
    <nav aria-label={label} data-slot="breadcrumb" className={cn('min-w-0', className)}>
      <ol className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
        {items.map((item, index) => (
          <li
            key={`${String(index)}-${item.label}`}
            className={cn('flex min-w-0 items-center gap-1', index === items.length - 1 && 'max-w-3/5 shrink-0')}
          >
            {index > 0 ? <ChevronRightIcon aria-hidden className="size-3 shrink-0" /> : null}
            {item.to ? (
              <AppLink
                to={item.to}
                className={cn('truncate rounded-xs transition-colors duration-fast hover:text-foreground hover:underline', focusRing)}
              >
                {item.label}
              </AppLink>
            ) : (
              <span className="truncate">{item.label}</span>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

export { Breadcrumb, type BreadcrumbProps };
