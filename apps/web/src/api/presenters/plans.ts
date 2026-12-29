import { m } from '@physalis/i18n';
import type { PlanDecisionResult } from '../endpoints/plans';

export interface PlanDecisionNotice {
  tone: 'success' | 'info' | 'error';
  title: string;
  description: string | null;
  traceId: string | null;
}

const notice = (tone: PlanDecisionNotice['tone'], title: string, description: string | null, traceId: string | null = null): PlanDecisionNotice => ({
  tone,
  title,
  description,
  traceId,
});

export function planDecisionNotice(action: 'approve' | 'reject', result: PlanDecisionResult): PlanDecisionNotice {
  if (!result.ok) {
    if (result.reason === 'not-found') return notice('error', m.approvals.planGoneTitle, m.approvals.backToApprovals);
    return notice('error', m.approvals.decideFailedTitle, null, result.traceId);
  }
  if (result.state === 'expired') return notice('error', m.approvals.planExpiredTitle, m.approvals.planExpiredDescription);
  if (!result.changed) return notice('info', m.approvals.alreadyDecidedTitle, m.approvals.seeResult);
  if (action === 'reject') return notice('info', m.approvals.rejectedTitle, m.approvals.decisionRejectedDescription);
  switch (result.state) {
    case 'applied':
      return notice('success', m.approvals.appliedTitle, m.approvals.allOperationsApplied);
    case 'conflict':
      return notice('error', m.approvals.conflictTitle, m.approvals.conflictDescription);
    case 'failed':
      return notice('error', m.approvals.applyFailedTitle, m.approvals.applyFailedDescription);
    case 'pending':
    case 'rejected':
      return notice('info', m.approvals.alreadyDecidedTitle, m.approvals.seeResult);
  }
}
