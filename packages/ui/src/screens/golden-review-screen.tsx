import { m } from '@physalis/i18n';

import { Button } from '#components/button';
import { NavTab, NavTabs } from '#components/nav-tabs';
import { Skeleton } from '#components/skeleton';
import { EmptyState } from '#domain/empty-state';
import { GoldenCandidateCard } from '#domain/golden-candidate-card';
import type { ScreenState } from '#lib/domain';
import {
  GOLDEN_EMPTY,
  GOLDEN_REVIEW_STATES,
  GOLDEN_TAB_LABEL,
  goldenPendingSummary,
  type GoldenCandidateItem,
  type GoldenDecision,
  type GoldenReviewState,
} from '#lib/golden';
import { Callout } from '#patterns/callout';
import { SettingsLayout } from '#patterns/settings-layout';

export interface GoldenReviewScreenProps {
  state: ScreenState;
  /** The open tab: "Pending", "Accepted" or "Rejected". The tabs are links (`golden-review`). */
  tab: GoldenReviewState;
  /** The candidates of the tab, from the newest to the oldest. */
  items: GoldenCandidateItem[];
  /** How many of your answers await review (applies to every tab); null while loading. */
  pendingCount: number | null;
  /** The decisions being saved right now, by candidate id (each one keeps its own card busy). */
  deciding?: Readonly<Record<string, 'accept' | 'reject'>>;
  /** Why the decision for a candidate was not saved, as a sentence, by id. */
  errors?: Readonly<Record<string, string>>;
  /** Accepts or rejects a pending candidate. */
  onDecide: (id: string, decision: GoldenDecision) => void;
  onRetry?: () => void;
  /** There are more candidates beyond the ones shown (the queue is paginated on the server). */
  hasMore?: boolean;
  loadingMore?: boolean;
  /** The next page did not load; the ones already here remain valid. */
  loadMoreError?: boolean;
  onLoadMore?: () => void;
}

export function GoldenReviewScreen({
  state,
  tab,
  items,
  pendingCount,
  deciding = {},
  errors = {},
  onDecide,
  onRetry,
  hasMore = false,
  loadingMore = false,
  loadMoreError = false,
  onLoadMore,
}: GoldenReviewScreenProps) {
  return (
    <SettingsLayout
      section="golden"
      busy={state === 'loading'}
      meta={pendingCount === null ? undefined : goldenPendingSummary(pendingCount)}
      description={m.goldenSet.description}
    >
      <div className="flex flex-col gap-4">
        <NavTabs aria-label={m.goldenSet.tabsLabel}>
          {GOLDEN_REVIEW_STATES.map((item) => (
            <NavTab key={item} to={{ kind: 'golden-review', state: item }} current={item === tab}>
              {GOLDEN_TAB_LABEL[item]}
            </NavTab>
          ))}
        </NavTabs>

        {state === 'loading' ? (
          <ul className="flex flex-col gap-3" aria-busy>
            {Array.from({ length: 3 }, (_, index) => (
              <li key={index} className="flex flex-col gap-2 rounded-lg border border-border p-4">
                <Skeleton className="h-4 w-1/2" />
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-16 w-full" />
              </li>
            ))}
            <span className="sr-only">{m.goldenSet.loadingQueue}</span>
          </ul>
        ) : null}

        {state === 'error' ? (
          <EmptyState
            kind="error"
            title={m.goldenSet.queueFailedTitle}
            description={m.goldenSet.queueFailedDescription}
            action={
              onRetry ? (
                <Button variant="outline" onClick={onRetry}>
                  {m.common.tryAgain}
                </Button>
              ) : null
            }
          />
        ) : null}

        {state === 'ready' && items.length === 0 ? <EmptyState kind="empty" title={GOLDEN_EMPTY[tab].title} description={GOLDEN_EMPTY[tab].description} /> : null}

        {state === 'ready' && items.length > 0 ? (
          <>
            <ul className="flex flex-col gap-3">
              {items.map((item) => (
                <li key={item.id}>
                  <GoldenCandidateCard
                    item={item}
                    deciding={deciding[item.id] ?? null}
                    error={errors[item.id] ?? null}
                    onDecide={(decision) => {
                      onDecide(item.id, decision);
                    }}
                  />
                </li>
              ))}
            </ul>
            {loadMoreError ? (
              <Callout
                tone="error"
                title={m.goldenSet.moreFailedTitle}
                actions={
                  onLoadMore ? (
                    <Button size="sm" variant="outline" onClick={onLoadMore}>
                      {m.common.tryAgain}
                    </Button>
                  ) : null
                }
              >
                {m.goldenSet.moreFailedDescription}
              </Callout>
            ) : hasMore ? (
              <div>
                <Button variant="outline" size="sm" loading={loadingMore} onClick={onLoadMore} disabled={!onLoadMore}>
                  {loadingMore ? m.common.loading : m.goldenSet.loadMore}
                </Button>
              </div>
            ) : null}
          </>
        ) : null}
      </div>
    </SettingsLayout>
  );
}
