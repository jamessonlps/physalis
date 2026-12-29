import { m } from '@physalis/i18n';

import { Button } from '#components/button';
import { Skeleton } from '#components/skeleton';
import type { DependencySearch } from '#domain/dependency-picker';
import { ItemLinkPicker } from '#domain/item-link-picker';
import { ReferenceList } from '#domain/reference-list';
import type { ItemLinkTarget, ItemReferenceRow } from '#lib/domain';
import {
  referenceBody,
  RETRY_LABEL,
  showMoreLabel,
  TASK_DOCS_EMPTY,
  TASK_DOCS_ERROR,
  TASK_DOCS_TITLE,
} from '#lib/references';

import { Empty, SectionHeading } from './shared';

export interface TaskDocsSectionProps {
  state: 'loading' | 'ready' | 'error';
  items: ItemReferenceRow[];
  total?: number;
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
  onRetry?: () => void;
  titles?: Record<string, string>;
  candidates?: ItemLinkTarget[];
  search?: DependencySearch;
  onLink?: (ref: string) => void;
  onUnlink?: (linkId: string, ref: string) => void;
  onOpen?: (ref: string) => void;
}

export function TaskDocsSection({
  state,
  items,
  total,
  hasMore = false,
  loadingMore = false,
  onLoadMore,
  onRetry,
  candidates = [],
  search,
  onLink,
  onUnlink,
  onOpen,
}: TaskDocsSectionProps) {
  const body = referenceBody(state, items.length);
  const count = total ?? items.length;
  return (
    <section aria-labelledby="panel-docs" className="flex flex-col">
      <SectionHeading
        aside={
          <>
            {body === 'list' && count > 0 ? <span className="text-xs text-muted-foreground tabular-nums">{count}</span> : null}
            {onLink ? (
              <span className="ml-auto">
                <ItemLinkPicker
                  kind="doc"
                  candidates={candidates}
                  existing={items.filter((item) => item.origins.includes('linked')).map((item) => item.ref)}
                  {...(search ? { search } : {})}
                  onAdd={onLink}
                />
              </span>
            ) : null}
          </>
        }
      >
        <span id="panel-docs">{TASK_DOCS_TITLE}</span>
      </SectionHeading>
      {body === 'loading' ? (
        <div aria-busy className="flex flex-col gap-2">
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-5/6" />
          <span className="sr-only">{m.docs.docsLoading}</span>
        </div>
      ) : null}
      {body === 'error' ? (
        <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
          <p className="text-muted-foreground">{TASK_DOCS_ERROR}</p>
          {onRetry ? (
            <Button variant="outline" size="xs" onClick={onRetry}>
              {RETRY_LABEL}
            </Button>
          ) : null}
        </div>
      ) : null}
      {body === 'empty' ? <Empty>{TASK_DOCS_EMPTY}</Empty> : null}
      {body === 'list' ? (
        <ReferenceList items={items} note onOpen={onOpen} onUnlink={onUnlink} />
      ) : null}
      {body === 'list' && hasMore && onLoadMore ? (
        <div className="pt-2">
          <Button variant="outline" size="xs" loading={loadingMore} onClick={onLoadMore}>
            {showMoreLabel(loadingMore)}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
