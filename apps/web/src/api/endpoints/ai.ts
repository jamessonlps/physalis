import { AiCredentialOutput, SetAiCredentialInput, AiCredentialProvider, SetAiAppModelsInput, AiProviderId, AiAppModelSlots, SetBrainAbilityResponse, type SetBrainAbilityInput } from '@physalis/contracts';
import type { AiModelRefItem } from '@physalis/ui';

import type { ApiClient } from '../core/client';
import { workspacePath } from '../core/paths';

export async function setAiCredential(client: ApiClient, workspaceId: string, providerId: string, secret: string): Promise<AiCredentialOutput> {
  const body: SetAiCredentialInput = { secret };
  return client.write({ method: 'PUT', path: workspacePath(workspaceId, 'ai', 'providers', AiCredentialProvider.parse(providerId), 'credential'), body, schema: AiCredentialOutput });
}

export async function removeAiCredential(client: ApiClient, workspaceId: string, providerId: string): Promise<AiCredentialOutput> {
  return client.write({ method: 'DELETE', path: workspacePath(workspaceId, 'ai', 'providers', AiCredentialProvider.parse(providerId), 'credential'), schema: AiCredentialOutput });
}

function modelRefOf(ref: AiModelRefItem | null): SetAiAppModelsInput['cloud'] {
  if (ref === null) return null;
  return { provider: AiProviderId.parse(ref.providerId), model: ref.modelId };
}

export async function setAiAppModels(
  client: ApiClient,
  workspaceId: string,
  models: { cloud: AiModelRefItem | null; local: AiModelRefItem | null },
): Promise<AiAppModelSlots> {
  const body: SetAiAppModelsInput = { cloud: modelRefOf(models.cloud), local: modelRefOf(models.local) };
  return client.write({ method: 'PUT', path: workspacePath(workspaceId, 'ai', 'app-models'), body, schema: AiAppModelSlots });
}

export async function setBrainAbility(client: ApiClient, workspaceId: string, input: SetBrainAbilityInput): Promise<SetBrainAbilityResponse> {
  return client.write({ method: 'PUT', path: workspacePath(workspaceId, 'ai', 'brain-abilities'), body: input, schema: SetBrainAbilityResponse });
}
