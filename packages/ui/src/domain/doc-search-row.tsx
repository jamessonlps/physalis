import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { FileTextIcon } from 'lucide-react';
import type { ComponentProps } from 'react';

import { AppLink } from '#components/link';
import type { DocSearchResult } from '#lib/domain';
import { isSemanticOnly } from '#lib/search';
import { focusRing } from '#lib/styles';

import { HighlightedText } from './highlighted-text';
import { RefChip } from './ref-chip';
import { SearchLayerMark } from './search-layer-mark';

interface DocSearchRowProps extends Omit<ComponentProps<'div'>, 'children'> {
  result: DocSearchResult;
}

function DocSearchRow({ result, className, ...props }: DocSearchRowProps) {
  const semanticOnly = isSemanticOnly(result.matched);
  return (
    <div
      data-slot="doc-search-row"
      className={cn(
        'group/row relative flex min-h-row items-center gap-2 border-b border-border py-1.5 pr-2 pl-1',
        'transition-colors duration-fast hover:bg-accent/40',
        className,
      )}
      {...props}
    >
      <div className="flex w-7 shrink-0 items-center justify-center text-muted-foreground">
        <FileTextIcon aria-hidden className="size-4" />
      </div>
      <div className="flex min-w-0 flex-1 flex-col justify-center">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 @2xl:flex-nowrap">
          <span className="sr-only">{m.search.docLabel}</span>
          <RefChip code={result.id} className="relative" />
          <AppLink
            to={{ kind: 'doc', docId: result.id }}
            className={cn(
              'order-last line-clamp-2 min-w-0 basis-full rounded-xs text-left text-base font-semibold break-words text-foreground hover:underline hover:decoration-border hover:underline-offset-4 after:absolute after:inset-0',
              '@2xl:order-none @2xl:line-clamp-1 @2xl:basis-auto',
              focusRing,
            )}
          >
            {result.title}
          </AppLink>
        </div>
        {result.location !== '' ? <p className="truncate pl-0.5 text-xs text-muted-foreground">{result.location}</p> : null}
        {result.snippet ? (
          <p className="line-clamp-2 pt-0.5 pl-0.5 text-sm text-muted-foreground">
            <HighlightedText parts={result.snippet} />
          </p>
        ) : null}
        {semanticOnly ? <SearchLayerMark className="pt-0.5 pl-0.5" /> : null}
      </div>
    </div>
  );
}

export { DocSearchRow, type DocSearchRowProps };
