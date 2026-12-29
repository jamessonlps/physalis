import { m } from '@physalis/i18n';

import type { Actor } from '#lib/model/base';

export type PlanKind = 'move' | 'archive' | 'bulk-update';

export const PLAN_KIND_LABEL: Record<PlanKind, string> = {
  move: m.approvals.kindMove,
  archive: m.approvals.kindArchive,
  'bulk-update': m.approvals.kindBulkUpdate,
};

export type PlanState = 'pending' | 'applied' | 'rejected' | 'expired' | 'conflict' | 'failed';

export const PLAN_STATE_LABEL: Record<PlanState, string> = {
  pending: m.approvals.stateLabelPending,
  applied: m.approvals.stateLabelApplied,
  rejected: m.approvals.stateLabelRejected,
  expired: m.approvals.stateLabelExpired,
  conflict: m.approvals.stateLabelConflict,
  failed: m.approvals.stateLabelFailed,
};

export interface PlanFieldChange {
  field: string;
  before: string | null;
  after: string | null;
}

export type PlanOperationKind = 'move' | 'archive' | 'update';

export const PLAN_OPERATION_LABEL: Record<PlanOperationKind, string> = {
  move: m.approvals.opMove,
  archive: m.approvals.opArchive,
  update: m.approvals.opUpdate,
};

export interface PlanOperation {
  id: string;
  kind: PlanOperationKind;
  ref: string;
  title: string;
  expectedRevision: number;
  changes: PlanFieldChange[];
  conflict: { actor: Actor; at: string; detail: string } | null;
}

export interface MutationPlan {
  id: string;
  title: string;
  kind: PlanKind;
  session: string;
  agent: Actor;
  createdAt: string;
  expiresAt: string;
  state: PlanState;
  operations: PlanOperation[];
  hash: string;
  decidedBy: Actor | null;
  decidedAt: string | null;
  outcome: string | null;
}
