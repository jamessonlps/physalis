import { toast } from '@physalis/ui';
import { useCallback, useState } from 'react';

import type { PlanDecisionResult } from '../api/endpoints/plans';
import { planDecisionNotice, type PlanDecisionNotice } from '../api/presenters/plans';
import { useOrganizeMutations } from '../data/hooks';
import { failureDescription } from './use-task-actions';

function announce(notice: PlanDecisionNotice) {
  const description = notice.description ?? failureDescription(notice.traceId);
  if (notice.tone === 'success') toast.success(notice.title, { description });
  else if (notice.tone === 'error') toast.error(notice.title, { description });
  else toast(notice.title, { description });
}

const UNEXPECTED: PlanDecisionResult = { ok: false, reason: 'failed', traceId: null };

export function usePlanDecision(planId: string) {
  const mutations = useOrganizeMutations();
  const [deciding, setDeciding] = useState<'approve' | 'reject' | null>(null);

  const decide = useCallback(
    async (action: 'approve' | 'reject') => {
      setDeciding(action);
      let result: PlanDecisionResult;
      try {
        result = await (action === 'approve' ? mutations.approvePlan(planId) : mutations.rejectPlan(planId));
      } catch {
        result = UNEXPECTED;
      }
      setDeciding(null);
      announce(planDecisionNotice(action, result));
    },
    [mutations, planId],
  );

  const approve = useCallback(() => {
    void decide('approve');
  }, [decide]);
  const reject = useCallback(() => {
    void decide('reject');
  }, [decide]);

  return { deciding, approve, reject };
}
