import { m } from '@physalis/i18n';

import { formatDate, formatFixedNumber } from '#lib/format';

export type AiProviderKind = 'cloud' | 'local';

export interface AiModelItem {
  id: string;
  name: string;
  description: string;
  purpose: 'chat' | 'embedding';
}

export interface AiBudgetToday {
  day: string;
  limitMicros: number;
  spentMicros: number;
  reservedMicros: number;
  calls: number;
  inFlight: number;
  maxInFlight: number;
  resetsAt: string;
}

export type AiValueSource = 'workspace' | 'environment';

export type AiModelSource = AiValueSource | 'default';

export interface AiCredentialItem {
  kind: 'key' | 'url';
  state: 'missing' | 'configured' | 'unreadable';
  source: AiValueSource | null;
  setAt: string | null;
}

export interface AiProviderItem {
  id: string;
  name: string;
  kind: AiProviderKind;
  unavailable: string | null;
  models: AiModelItem[];
  budget: AiBudgetToday;
  credential?: AiCredentialItem | null;
}

export interface AiModelRefItem {
  providerId: string;
  modelId: string;
}

export interface AiModelOptionItem {
  providerId: string;
  modelId: string;
  label: string;
  providerName: string;
  available: boolean;
}

export interface AiModelSlotItem {
  value: AiModelRefItem | null;
  source: AiModelSource | null;
  options: AiModelOptionItem[];
}

export type BrainAbilityGroup = 'edit_tasks' | 'attach_files' | 'edit_docs' | 'archive_docs' | 'structure';

export const BRAIN_ABILITY_GROUPS: readonly BrainAbilityGroup[] = ['edit_tasks', 'attach_files', 'edit_docs', 'archive_docs', 'structure'];

export interface BrainAbilityItem {
  group: BrainAbilityGroup;
  enabled: boolean;
}

export const BRAIN_ABILITY_LABEL: Record<BrainAbilityGroup, string> = {
  edit_tasks: m.aiSettings.abilityEditTasks,
  attach_files: m.aiSettings.abilityAttachFiles,
  edit_docs: m.aiSettings.abilityEditDocs,
  archive_docs: m.aiSettings.abilityArchiveDocs,
  structure: m.aiSettings.abilityStructure,
};

export const BRAIN_ABILITY_HELP: Record<BrainAbilityGroup, string> = {
  edit_tasks: m.aiSettings.abilityEditTasksHelp,
  attach_files: m.aiSettings.abilityAttachFilesHelp,
  edit_docs: m.aiSettings.abilityEditDocsHelp,
  archive_docs: m.aiSettings.abilityArchiveDocsHelp,
  structure: m.aiSettings.abilityStructureHelp,
};

export interface AiSpacePolicyItem {
  spaceId: string;
  name: string;
  localOnly: boolean;
}

export const AI_PROVIDER_KIND_LABEL: Record<AiProviderKind, string> = {
  cloud: m.aiSettings.cloudLabel,
  local: m.aiSettings.localLabel,
};

export const AI_UNAVAILABLE_TEXT = {
  missing_key: m.aiSettings.unavailableMissingKey,
  missing_url: m.aiSettings.unavailableMissingUrl,
  unreadable_key: m.aiSettings.unavailableUnreadableKey,
} as const;

export type AiUnavailableCode = keyof typeof AI_UNAVAILABLE_TEXT;

export function aiUnavailableText(code: string): string {
  return code === 'missing_key' || code === 'missing_url' || code === 'unreadable_key'
    ? AI_UNAVAILABLE_TEXT[code]
    : m.aiSettings.unavailableUnknown;
}

export function aiCredentialStatus(credential: AiCredentialItem): { text: string; hint: string | null } {
  const key = credential.kind === 'key';
  if (credential.state === 'missing') return { text: key ? m.aiSettings.noKey : m.aiSettings.noAddress, hint: null };
  if (credential.state === 'unreadable') {
    return key
      ? { text: m.aiSettings.keyUnreadable, hint: m.aiSettings.keyUnreadableHint }
      : { text: m.aiSettings.addressUnreadable, hint: m.aiSettings.addressUnreadableHint };
  }
  if (credential.source === 'environment') {
    return { text: key ? m.aiSettings.keyFromEnvironment : m.aiSettings.addressFromEnvironment, hint: null };
  }
  if (credential.setAt === null) return { text: key ? m.aiSettings.keySaved : m.aiSettings.addressSaved, hint: null };
  const date = formatDate(credential.setAt.slice(0, 10));
  return { text: key ? m.aiSettings.keySavedOn({ date }) : m.aiSettings.addressSavedOn({ date }), hint: null };
}

export function aiCredentialRemovable(credential: AiCredentialItem): boolean {
  return credential.state === 'unreadable' || credential.source === 'workspace';
}

export function aiCredentialSetLabel(credential: AiCredentialItem): string {
  const key = credential.kind === 'key';
  if (credential.state === 'configured' && credential.source === 'workspace') return key ? m.aiSettings.replaceKey : m.aiSettings.replaceAddress;
  return key ? m.aiSettings.addKey : m.aiSettings.addAddress;
}

export function aiCredentialRemoveText(credential: AiCredentialItem, providerName: string): string {
  if (credential.kind === 'url') return m.aiSettings.removeAddressText({ name: providerName });
  return m.aiSettings.removeKeyText({ name: providerName });
}

export const AI_DEFAULT_MODEL_KEY = 'default';
export const AI_DEFAULT_MODEL_LABEL = m.aiSettings.defaultModelLabel;

export function aiModelKey(ref: AiModelRefItem): string {
  return `${ref.providerId}/${ref.modelId}`;
}

export function aiModelChoiceKey(ref: AiModelRefItem | null): string {
  return ref === null ? AI_DEFAULT_MODEL_KEY : aiModelKey(ref);
}

export interface AiModelChoice {
  key: string;
  label: string;
  available: boolean;
  ref: AiModelRefItem | null;
}

export interface AiModelChoiceGroup {
  providerName: string | null;
  choices: AiModelChoice[];
}

export function aiModelChoiceGroups(slot: Pick<AiModelSlotItem, 'options'>, providers: readonly Pick<AiProviderItem, 'id' | 'unavailable'>[]): AiModelChoiceGroup[] {
  const groups: AiModelChoiceGroup[] = [
    { providerName: null, choices: [{ key: AI_DEFAULT_MODEL_KEY, label: AI_DEFAULT_MODEL_LABEL, available: true, ref: null }] },
  ];
  for (const option of slot.options) {
    const reason = providers.find((provider) => provider.id === option.providerId)?.unavailable ?? m.aiSettings.unavailableNow;
    const choice: AiModelChoice = {
      key: aiModelKey(option),
      label: option.available ? option.label : m.aiSettings.choiceUnavailable({ label: option.label, reason }),
      available: option.available,
      ref: { providerId: option.providerId, modelId: option.modelId },
    };
    const group = groups.find((item) => item.providerName === option.providerName);
    if (group) group.choices.push(choice);
    else groups.push({ providerName: option.providerName, choices: [choice] });
  }
  return groups;
}

export function aiModelSourceText(slot: Pick<AiModelSlotItem, 'value' | 'source' | 'options'>): string {
  if (slot.value === null) return m.aiSettings.modelSourceNone;
  const { providerId, modelId } = slot.value;
  const name = slot.options.find((option) => option.providerId === providerId && option.modelId === modelId)?.label ?? modelId;
  if (slot.source === 'default') return m.aiSettings.modelSourceDefault({ name });
  return slot.source === 'workspace' ? m.aiSettings.modelSourceWorkspace({ name }) : m.aiSettings.modelSourceEnvironment({ name });
}

export function aiModelSelection(slot: Pick<AiModelSlotItem, 'value' | 'source'>): AiModelRefItem | null {
  return slot.source === 'workspace' ? slot.value : null;
}

export function sameAiModelRef(a: AiModelRefItem | null, b: AiModelRefItem | null): boolean {
  if (a === null || b === null) return a === b;
  return a.providerId === b.providerId && a.modelId === b.modelId;
}

const FINE_BELOW_MICROS = 10_000;

export function formatUsdMicros(micros: number): string {
  const dollars = micros / 1_000_000;
  return m.aiSettings.usdAmount({ amount: formatFixedNumber(dollars, micros > 0 && micros < FINE_BELOW_MICROS ? 4 : 2) });
}

export function aiBudgetUsedRatio(budget: Pick<AiBudgetToday, 'limitMicros' | 'spentMicros' | 'reservedMicros'>): number {
  if (budget.limitMicros <= 0) return 1;
  return Math.min(1, (budget.spentMicros + budget.reservedMicros) / budget.limitMicros);
}

export function aiBudgetExhausted(budget: Pick<AiBudgetToday, 'limitMicros' | 'spentMicros' | 'reservedMicros'>): boolean {
  return budget.spentMicros + budget.reservedMicros >= budget.limitMicros;
}

export function aiBudgetTone(budget: Pick<AiBudgetToday, 'limitMicros' | 'spentMicros' | 'reservedMicros'>): 'default' | 'warning' | 'danger' {
  if (aiBudgetExhausted(budget)) return 'danger';
  return aiBudgetUsedRatio(budget) >= 0.8 ? 'warning' : 'default';
}

export function aiBudgetSummary(budget: AiBudgetToday): string {
  return m.aiSettings.budgetSummary({
    spent: formatUsdMicros(budget.spentMicros),
    limit: formatUsdMicros(budget.limitMicros),
    calls: m.aiSettings.callsCount({ count: budget.calls }),
  });
}
