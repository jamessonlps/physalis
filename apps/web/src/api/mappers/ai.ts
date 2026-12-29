import { BRAIN_ABILITY_GROUPS, BRAIN_ABILITY_KEYS, ListAiProvidersOutput, SpaceAiPolicy, type AiProviderInfo, type AiModelSlot, type BrainAbilities } from '@physalis/contracts';
import { aiUnavailableText, type AiProviderItem, type AiModelSlotItem, type AiSpacePolicyItem, type BrainAbilityItem } from '@physalis/ui';

export function aiProviderItemOf(provider: AiProviderInfo): AiProviderItem {
  return {
    id: provider.id,
    name: provider.name,
    kind: provider.kind,
    unavailable: provider.unavailable === null ? null : aiUnavailableText(provider.unavailable),
    credential: provider.credential,
    models: provider.models,
    budget: provider.budget,
  };
}

function aiModelSlotItemOf(kind: AiProviderInfo['kind'], slot: AiModelSlot, providers: readonly AiProviderInfo[]): AiModelSlotItem {
  return {
    value: slot.ref === null ? null : { providerId: slot.ref.provider, modelId: slot.ref.model },
    source: slot.source,
    options: providers
      .filter((provider) => provider.kind === kind)
      .flatMap((provider) =>
        provider.models
          .filter((model) => model.purpose === 'chat')
          .map((model) => ({ providerId: provider.id, modelId: model.id, label: model.name, providerName: provider.name, available: provider.unavailable === null })),
      ),
  };
}

export interface AiProvidersView {
  providers: AiProviderItem[];
  mode: 'auto' | 'fake';
  secretsKeyMissing: boolean;
  appModels: { cloud: AiModelSlotItem; local: AiModelSlotItem };
  brainAbilities: BrainAbilityItem[];
}

export function brainAbilityItemsOf(abilities: BrainAbilities): BrainAbilityItem[] {
  return BRAIN_ABILITY_GROUPS.map((group) => ({ group, enabled: abilities[BRAIN_ABILITY_KEYS[group]] }));
}

export function aiProvidersViewOf(output: ListAiProvidersOutput): AiProvidersView {
  return {
    providers: output.providers.map(aiProviderItemOf),
    mode: output.mode,
    secretsKeyMissing: output.secretsKey === 'missing',
    appModels: {
      cloud: aiModelSlotItemOf('cloud', output.appModels.cloud, output.providers),
      local: aiModelSlotItemOf('local', output.appModels.local, output.providers),
    },
    brainAbilities: brainAbilityItemsOf(output.brainAbilities),
  };
}

export function aiSpacePolicyItemOf(space: SpaceAiPolicy): AiSpacePolicyItem {
  return { spaceId: space.spaceId, name: space.name, localOnly: space.aiPolicy === 'local_only' };
}

export type LocalOnlySpacesState = { state: 'loading' } | { state: 'error'; retry: () => void } | { state: 'ready'; ids: readonly string[] };

export function localOnlySpacesStateOf(query: { status: 'pending' | 'error' | 'success'; data: readonly AiSpacePolicyItem[] | undefined }, retry: () => void): LocalOnlySpacesState {
  if (query.data !== undefined) return { state: 'ready', ids: query.data.filter((policy) => policy.localOnly).map((policy) => policy.spaceId) };
  return query.status === 'error' ? { state: 'error', retry } : { state: 'loading' };
}
