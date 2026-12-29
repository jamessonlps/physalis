import { ListPlansOutput, PLANS_PAGE_LIMIT_MAX, PlanOutput, PlanDecisionResponse, type PlanState as PlanStateOutput } from '@physalis/contracts';

import type { ApiClient } from '../core/client';
import { isApiError } from '../core/errors';
import { workspacePath, withSignal } from '../core/paths';

export interface PlansPageParams {
  state?: PlanStateOutput | null;
  cursor?: string | null;
}

export async function fetchPlansPage(client: ApiClient, workspaceId: string, params: PlansPageParams = {}, signal?: AbortSignal): Promise<ListPlansOutput> {
  return client.read({
    path: workspacePath(workspaceId, 'plans'),
    query: { state: params.state ?? null, cursor: params.cursor ?? null, limit: PLANS_PAGE_LIMIT_MAX },
    schema: ListPlansOutput,
    ...withSignal(signal),
  });
}

export async function fetchPlan(client: ApiClient, workspaceId: string, planId: string, signal?: AbortSignal): Promise<PlanOutput | null> {
  try {
    return await client.read({ path: workspacePath(workspaceId, 'plans', planId), schema: PlanOutput, ...withSignal(signal) });
  } catch (error) {
    if (isApiError(error) && error.kind === 'not-found') return null;
    throw error;
  }
}

export async function fetchPendingPlanCount(client: ApiClient, workspaceId: string, signal?: AbortSignal): Promise<number> {
  const page = await client.read({
    path: workspacePath(workspaceId, 'plans'),
    query: { state: 'pending', limit: 1 },
    schema: ListPlansOutput,
    ...withSignal(signal),
  });
  return page.pendingCount;
}

export type PlanDecisionResult =
  | { ok: true; state: PlanStateOutput; changed: boolean }
  | { ok: false; reason: 'not-found' }
  | { ok: false; reason: 'failed'; traceId: string | null };

async function decide(client: ApiClient, workspaceId: string, planId: string, action: 'approve' | 'reject'): Promise<PlanDecisionResult> {
  try {
    const response = await client.write({ method: 'POST', path: workspacePath(workspaceId, 'plans', planId, action), schema: PlanDecisionResponse });
    return { ok: true, state: response.plan.state, changed: response.changed };
  } catch (error) {
    if (!isApiError(error)) return { ok: false, reason: 'failed', traceId: null };
    if (error.kind === 'not-found') return { ok: false, reason: 'not-found' };
    return { ok: false, reason: 'failed', traceId: error.traceId };
  }
}

export function approvePlan(client: ApiClient, workspaceId: string, planId: string): Promise<PlanDecisionResult> {
  return decide(client, workspaceId, planId, 'approve');
}

export function rejectPlan(client: ApiClient, workspaceId: string, planId: string): Promise<PlanDecisionResult> {
  return decide(client, workspaceId, planId, 'reject');
}
