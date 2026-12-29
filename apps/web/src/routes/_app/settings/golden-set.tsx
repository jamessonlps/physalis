import { GoldenReviewScreen, goldenDecisionErrorText, type GoldenReviewState } from '@physalis/ui';
import { createFileRoute } from '@tanstack/react-router';
import { useState } from 'react';

import { screenStateOf, useGoldenReview, useGoldenReviewActions, useRetry } from '../../../data/hooks';

interface GoldenSearch {
  decision?: 'accepted' | 'rejected';
}

export const Route = createFileRoute('/_app/settings/golden-set')({
  validateSearch: (search: Record<string, unknown>): GoldenSearch => {
    const decision = search['decision'];
    return decision === 'accepted' || decision === 'rejected' ? { decision } : {};
  },
  component: GoldenSetRoute,
});

function GoldenSetRoute() {
  const { decision } = Route.useSearch();
  const tab: GoldenReviewState = decision ?? 'pending';
  const review = useGoldenReview(tab);
  const actions = useGoldenReviewActions();
  const retry = useRetry();
  const [deciding, setDeciding] = useState<Readonly<Record<string, 'accept' | 'reject'>>>({});
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const more = review.data?.more;

  return (
    <GoldenReviewScreen
      state={screenStateOf(review)}
      tab={tab}
      items={review.data?.items ?? []}
      pendingCount={review.data?.pendingCount ?? null}
      deciding={deciding}
      errors={errors}
      onRetry={retry}
      hasMore={more?.hasMore ?? false}
      loadingMore={more?.loading ?? false}
      loadMoreError={more?.failed ?? false}
      {...(more ? { onLoadMore: more.load } : {})}
      onDecide={(id, decision) => {
        setDeciding((current) => ({ ...current, [id]: decision.decision }));
        setErrors((current) => Object.fromEntries(Object.entries(current).filter(([key]) => key !== id)));
        void actions.decide(id, decision).then((result) => {
          setDeciding((current) => Object.fromEntries(Object.entries(current).filter(([key]) => key !== id)));
          if (!result.ok) setErrors((current) => ({ ...current, [id]: goldenDecisionErrorText(result.reason, result.reason === 'failed' ? result.traceId : null) }));
        });
      }}
    />
  );
}
