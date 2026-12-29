import {
  AiDescriptionPreview,
  AiFilterInput,
  AiFilterPreview,
  AiSubtasksPreview,
  AiTaskInput,
  ListAiPoliciesOutput,
  ListAiProvidersOutput,
  AiAppModelSlots,
  AiCredentialOutput,
  SetAiAppModelsInput,
  SetBrainAbilityInput,
  SetBrainAbilityResponse,
  SetAiCredentialInput,
  SetSpaceAiPolicyInput,
  SpaceAiPolicy,
} from '@physalis/contracts';
import '@hono/zod-openapi';

export const ListAiProvidersOutputSchema = ListAiProvidersOutput.extend({}).openapi('ListAiProvidersOutput');

export const ListAiPoliciesOutputSchema = ListAiPoliciesOutput.extend({}).openapi('ListAiPoliciesOutput');

export const SpaceAiPolicySchema = SpaceAiPolicy.extend({}).openapi('SpaceAiPolicy');

export const SetSpaceAiPolicyBodySchema = SetSpaceAiPolicyInput.extend({}).openapi('SetSpaceAiPolicyBody');

export const SetAiCredentialBodySchema = SetAiCredentialInput.extend({}).openapi('SetAiCredentialBody');

export const AiCredentialOutputSchema = AiCredentialOutput.extend({}).openapi('AiCredentialOutput');

export const SetAiAppModelsBodySchema = SetAiAppModelsInput.extend({}).openapi('SetAiAppModelsBody');

export const AiAppModelSlotsSchema = AiAppModelSlots.extend({}).openapi('AiAppModelSlots');

export const SetBrainAbilityBodySchema = SetBrainAbilityInput.extend({}).openapi('SetBrainAbilityBody');

export const SetBrainAbilityResponseSchema = SetBrainAbilityResponse.extend({}).openapi('SetBrainAbilityResponse');

export const AiTaskBodySchema = AiTaskInput.extend({}).openapi('AiTaskBody');

export const AiFilterBodySchema = AiFilterInput.extend({}).openapi('AiFilterBody');

export const AiDescriptionPreviewSchema = AiDescriptionPreview.extend({}).openapi('AiDescriptionPreview');

export const AiSubtasksPreviewSchema = AiSubtasksPreview.extend({}).openapi('AiSubtasksPreview');

export const AiFilterPreviewSchema = AiFilterPreview.extend({}).openapi('AiFilterPreview');
