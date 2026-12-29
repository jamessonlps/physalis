import { ListAiProvidersOutput, ListAiPoliciesOutput, SetSpaceAiPolicyInput, SpaceAiPolicy } from '@physalis/contracts';
import type { AiSpacePolicyItem } from '@physalis/ui';

import type { ApiClient } from '../core/client';
import { workspacePath, withSignal } from '../core/paths';
import { aiProvidersViewOf, aiSpacePolicyItemOf, type AiProvidersView } from '../mappers/ai';
import type { AiSettingsFailure } from '../presenters/ai';

export type AiSettingsResult = { ok: true } | ({ ok: false } & AiSettingsFailure);

export async function fetchAiProviders(client: ApiClient, workspaceId: string, signal?: AbortSignal): Promise<AiProvidersView> {
  const output = await client.read({ path: workspacePath(workspaceId, 'ai', 'providers'), schema: ListAiProvidersOutput, ...withSignal(signal) });
  return aiProvidersViewOf(output);
}

export async function fetchAiPolicies(client: ApiClient, workspaceId: string, signal?: AbortSignal): Promise<AiSpacePolicyItem[]> {
  const output = await client.read({ path: workspacePath(workspaceId, 'ai', 'policies'), schema: ListAiPoliciesOutput, ...withSignal(signal) });
  return output.spaces.map(aiSpacePolicyItemOf);
}

export async function setSpaceLocalOnly(client: ApiClient, workspaceId: string, spaceId: string, localOnly: boolean): Promise<AiSpacePolicyItem> {
  const body: SetSpaceAiPolicyInput = { aiPolicy: localOnly ? 'local_only' : 'allowed' };
  const response = await client.write({
    method: 'PUT',
    path: workspacePath(workspaceId, 'spaces', spaceId, 'ai-policy'),
    body,
    schema: SpaceAiPolicy,
  });
  return aiSpacePolicyItemOf(response);
}
