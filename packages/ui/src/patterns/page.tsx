import { cn } from 'cn';
import type { ReactNode } from 'react';

type PageWidth = 'reading' | 'content' | 'wide';

const WIDTH_CLASS: Record<PageWidth, string> = {
  reading: 'mx-auto w-full max-w-page-reading @container',
  content: 'mx-auto w-full max-w-page-content @container',
  wide: '',
};

interface PageProps {
  header?: ReactNode;
  children: ReactNode;
  width?: PageWidth;
  bleed?: boolean;
  busy?: boolean;
}

function Page({ header, children, width = 'wide', bleed = false, busy = false }: PageProps) {
  return (
    <div
      data-slot="page"
      data-width={width}
      aria-busy={busy || undefined}
      className={cn('flex min-h-full flex-1 flex-col', WIDTH_CLASS[width])}
    >
      {header}
      <div
        data-slot="page-content"
        className={cn(
          'flex flex-1 flex-col',
          bleed ? 'min-h-0' : 'gap-8 px-4 pt-5 pb-12 sm:px-6',
        )}
      >
        {children}
      </div>
    </div>
  );
}

export { Page, type PageProps, type PageWidth };
