import { BRAIN_ABILITY_GROUPS, type AiBudgetToday, type AiCredentialItem, type AiModelRefItem, type AiModelSlotItem, type AiProviderItem, type AiSpacePolicyItem, type BrainAbilityGroup, type BrainAbilityItem } from '@physalis/ui';

import { CHAT_PROVIDERS } from './seed/chat';

const RESETS_AT = '2026-10-28T00:00:00-03:00';
const LIMIT_MICROS = 5_000_000;

function budget(spentMicros: number, calls: number): AiBudgetToday {
  return { day: '2026-10-27', limitMicros: LIMIT_MICROS, spentMicros, reservedMicros: 0, calls, inFlight: 0, maxInFlight: 3, resetsAt: RESETS_AT };
}

const SIMULATED_BUDGET: Record<string, AiBudgetToday> = {
  anthropic: budget(420_000, 12),
  openai: budget(LIMIT_MICROS, 31),
  google: budget(0, 0),
  ollama: budget(0, 0),
};

const INITIAL_CREDENTIALS: Readonly<Record<string, AiCredentialItem>> = {
  anthropic: { kind: 'key', state: 'configured', source: 'environment', setAt: null },
  openai: { kind: 'key', state: 'configured', source: 'environment', setAt: null },
  google: { kind: 'key', state: 'missing', source: null, setAt: null },
  ollama: { kind: 'url', state: 'missing', source: null, setAt: null },
};

const ENVIRONMENT_HAS: ReadonlySet<string> = new Set(['anthropic', 'openai']);

const NO_CREDENTIAL: AiCredentialItem = { kind: 'key', state: 'missing', source: null, setAt: null };

const UNAVAILABLE_TEXT: Record<string, string> = {
  google: "This provider's key is missing",
  ollama: 'The Ollama address is missing',
};

function providersOf(credentials: Readonly<Record<string, AiCredentialItem>>): AiProviderItem[] {
  return CHAT_PROVIDERS.map((provider) => {
    const credential = credentials[provider.id] ?? NO_CREDENTIAL;
    return {
      id: provider.id,
      name: provider.name,
      kind: provider.kind,
      unavailable: credential.state === 'configured' ? null : (UNAVAILABLE_TEXT[provider.id] ?? "This provider's key is missing"),
      credential,
      models: provider.models.map((model) => ({ id: model.id, name: model.name, description: model.description ?? '', purpose: 'chat' as const })),
      budget: SIMULATED_BUDGET[provider.id] ?? budget(0, 0),
    };
  });
}

type SimulatedAppModels = { readonly cloud: AiModelRefItem | null; readonly local: AiModelRefItem | null };
const INITIAL_APP_MODELS: SimulatedAppModels = { cloud: null, local: null };
const ENVIRONMENT_APP_MODELS: { readonly cloud: AiModelRefItem; readonly local: AiModelRefItem } = {
  cloud: { providerId: 'anthropic', modelId: 'claude-sonnet-5-5' },
  local: { providerId: 'ollama', modelId: 'llama3.1' },
};

function slotOf(kind: 'cloud' | 'local', chosen: AiModelRefItem | null, providers: readonly AiProviderItem[]): AiModelSlotItem {
  return {
    value: chosen ?? ENVIRONMENT_APP_MODELS[kind],
    source: chosen === null ? 'environment' : 'workspace',
    options: providers
      .filter((provider) => provider.kind === kind)
      .flatMap((provider) => provider.models.map((model) => ({ providerId: provider.id, modelId: model.id, label: model.name, providerName: provider.name, available: provider.unavailable === null }))),
  };
}

export function simulatedAiView(credentials: Readonly<Record<string, AiCredentialItem>>, models: SimulatedAppModels) {
  const providers = providersOf(credentials);
  return { providers, appModels: { cloud: slotOf('cloud', models.cloud, providers), local: slotOf('local', models.local, providers) } };
}

export interface AiSettingsState {
  readonly localOnly: ReadonlySet<string>;
  readonly credentials: Readonly<Record<string, AiCredentialItem>>;
  readonly appModels: SimulatedAppModels;
  readonly brainOff: ReadonlySet<BrainAbilityGroup>;
}

const INITIAL_STATE: AiSettingsState = { localOnly: new Set(['sp-journal']), credentials: INITIAL_CREDENTIALS, appModels: INITIAL_APP_MODELS, brainOff: new Set() };

let state: AiSettingsState = INITIAL_STATE;
const listeners = new Set<() => void>();

export function getAiSettingsState(): AiSettingsState {
  return state;
}

export function subscribeAiSettings(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function setState(next: AiSettingsState) {
  state = next;
  for (const listener of listeners) listener();
}

export function setSpaceLocalOnlySimulated(spaceId: string, value: boolean) {
  const next = new Set(state.localOnly);
  if (value) next.add(spaceId);
  else next.delete(spaceId);
  setState({ ...state, localOnly: next });
}

export function saveCredentialSimulated(providerId: string, now: Date) {
  const current = state.credentials[providerId] ?? NO_CREDENTIAL;
  setState({ ...state, credentials: { ...state.credentials, [providerId]: { ...current, state: 'configured', source: 'workspace', setAt: now.toISOString() } } });
}

export function removeCredentialSimulated(providerId: string) {
  const current = state.credentials[providerId] ?? NO_CREDENTIAL;
  const fromEnvironment = ENVIRONMENT_HAS.has(providerId);
  const restored: AiCredentialItem = { ...current, state: fromEnvironment ? 'configured' : 'missing', source: fromEnvironment ? 'environment' : null, setAt: null };
  setState({ ...state, credentials: { ...state.credentials, [providerId]: restored } });
}

export function saveAppModelsSimulated(models: SimulatedAppModels) {
  setState({ ...state, appModels: models });
}

export function setBrainAbilitySimulated(group: BrainAbilityGroup, enabled: boolean) {
  if (state.brainOff.has(group) !== enabled) return;
  const next = new Set(state.brainOff);
  if (enabled) next.delete(group);
  else next.add(group);
  setState({ ...state, brainOff: next });
}

export function brainAbilityEnabled(group: BrainAbilityGroup): boolean {
  return !state.brainOff.has(group);
}

export function simulatedBrainAbilities(off: ReadonlySet<BrainAbilityGroup>): BrainAbilityItem[] {
  return BRAIN_ABILITY_GROUPS.map((group) => ({ group, enabled: !off.has(group) }));
}

export function simulatedSpacePolicies(spaces: readonly { id: string; name: string }[], only: ReadonlySet<string>): AiSpacePolicyItem[] {
  return spaces.map((space) => ({ spaceId: space.id, name: space.name, localOnly: only.has(space.id) }));
}

export function resetAiSettings() {
  setState(INITIAL_STATE);
}
