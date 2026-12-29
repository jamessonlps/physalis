import { cn } from 'cn';
import type { ReactNode } from 'react';

import { Breadcrumb, type BreadcrumbItem } from './breadcrumb';

interface PageHeaderProps {
  title: ReactNode;
  /** Breadcrumb above the title, as in "Space › Folder". */
  breadcrumb?: BreadcrumbItem[];
  /** Next to the title: a date, a count. */
  meta?: ReactNode;
  /** One sentence below the title that sums up the page; it takes the container width (only the reading width limits it). */
  description?: ReactNode;
  /** Buttons on the right of the title. */
  actions?: ReactNode;
  /** Below the title: tabs, a toolbar or the search field. */
  children?: ReactNode;
  /** Sticks to the top when scrolling, above the content. */
  sticky?: boolean;
}

function PageHeader({ title, breadcrumb, meta, description, actions, children, sticky = false }: PageHeaderProps) {
  return (
    <header
      data-slot="page-header"
      className={cn('flex flex-col gap-3 px-4 pt-5 sm:px-6', sticky && 'sticky top-0 z-sticky bg-background pb-3')}
    >
      <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-1 basis-64 flex-col gap-1">
          {breadcrumb && breadcrumb.length > 0 ? <Breadcrumb items={breadcrumb} /> : null}
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5">
            <h1 className="min-w-0 text-2xl font-bold tracking-tight text-balance break-words text-foreground sm:text-3xl">
              {title}
            </h1>
            {meta ? <div className="text-sm text-muted-foreground">{meta}</div> : null}
          </div>
          {description ? <div className="text-base text-pretty text-muted-foreground">{description}</div> : null}
        </div>
        {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
      </div>
      {children}
    </header>
  );
}

export { PageHeader, type PageHeaderProps };
