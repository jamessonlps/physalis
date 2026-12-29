import type {
  AiListContext,
  AiRelease,
  AiReservation,
  AiSettlement,
  AiTaskContext,
  AiUsageToday,
  AiWorkspaceConfig,
  ExecutionContextInput,
  ListAiPoliciesOutput,
  ReleaseAiCallInput,
  ReserveAiCallInput,
  SetAiAppModelsInput,
  SetAiCredentialInput,
  SetBrainAbilityInput,
  SetSpaceAiPolicyInput,
  SettleAiCallInput,
} from '@physalis/contracts';

import type { AiAppModelsResult, AiCredentialResult, BrainAbilityResult, SetSpaceAiPolicyResult } from './results.ts';

export interface AiCoreBase {
  getAiPolicies(context: ExecutionContextInput): Promise<ListAiPoliciesOutput>;
}

export interface AiCoreApi {
  reserveAiCall(context: ExecutionContextInput, input: ReserveAiCallInput, now: Date): Promise<AiReservation>;
  settleAiCall(context: ExecutionContextInput, usageId: string, input: SettleAiCallInput, now: Date): Promise<AiSettlement>;
  releaseAiCall(context: ExecutionContextInput, usageId: string, input: ReleaseAiCallInput, now: Date): Promise<AiRelease>;
  getAiUsage(context: ExecutionContextInput, options: { readonly now: Date }): Promise<AiUsageToday>;
  setSpaceAiPolicy(context: ExecutionContextInput, spaceId: string, input: SetSpaceAiPolicyInput, idempotencyKey: string): Promise<SetSpaceAiPolicyResult>;
  setAiCredential(context: ExecutionContextInput, provider: string, input: SetAiCredentialInput, idempotencyKey: string): Promise<AiCredentialResult>;
  removeAiCredential(context: ExecutionContextInput, provider: string, idempotencyKey: string): Promise<AiCredentialResult>;
  setAiAppModels(context: ExecutionContextInput, input: SetAiAppModelsInput, idempotencyKey: string): Promise<AiAppModelsResult>;
  setBrainAbility(context: ExecutionContextInput, input: SetBrainAbilityInput, idempotencyKey: string): Promise<BrainAbilityResult>;
  loadAiConfig(context: ExecutionContextInput): Promise<AiWorkspaceConfig>;
  getTaskAiContext(context: ExecutionContextInput, task: string, purpose: 'description' | 'subtasks'): Promise<AiTaskContext>;
  getListAiContext(context: ExecutionContextInput, listId: string): Promise<AiListContext>;
}

export interface AiCore extends AiCoreBase, AiCoreApi {}
