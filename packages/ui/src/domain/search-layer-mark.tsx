import { cn } from 'cn';
import { WaypointsIcon } from 'lucide-react';
import type { ComponentProps } from 'react';

import { SEARCH_LAYER_HINT, SEARCH_LAYER_LABEL } from '#lib/search';

function SearchLayerMark({ className, ...props }: Omit<ComponentProps<'span'>, 'children' | 'title'>) {
  return (
    <span
      data-slot="search-layer-mark"
      title={SEARCH_LAYER_HINT}
      className={cn('inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground', className)}
      {...props}
    >
      <WaypointsIcon aria-hidden className="size-3.5" />
      {SEARCH_LAYER_LABEL}
      <span className="sr-only">. {SEARCH_LAYER_HINT}</span>
    </span>
  );
}

export { SearchLayerMark };
