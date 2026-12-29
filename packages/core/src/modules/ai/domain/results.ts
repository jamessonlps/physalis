import type {
  AiAppModelsWrite,
  SetBrainAbilityResponse,
  AiCredentialWrite,
  SpaceAiPolicy,
} from '@physalis/contracts';

export interface SetSpaceAiPolicyResult {
  readonly response: SpaceAiPolicy;
  readonly replayed: boolean;
}

export interface AiCredentialResult {
  readonly response: AiCredentialWrite;
  readonly replayed: boolean;
}

export interface AiAppModelsResult {
  readonly response: AiAppModelsWrite;
  readonly replayed: boolean;
}

export interface BrainAbilityResult {
  readonly response: SetBrainAbilityResponse;
  readonly replayed: boolean;
}
