import {
  AI_CREDENTIAL_PROVIDERS,
  AiProviderId,
  BRAIN_ABILITY_KEYS,
  DEFAULT_BRAIN_ABILITIES,
  SetBrainAbilityInput,
  SetAiAppModelsInput,
  SetAiCredentialInput,
  validation,
  type AiAppModelsWrite,
  type AiCredentialProvider,
  type AiStoredModel,
  type BrainAbilities,
  type BrainAbilityGroup,
} from '@physalis/contracts';
import { DomainFailure, parseOrFail } from '../../../shared/domain/index.ts';

const KEY_PATTERN = /^\S{1,512}$/;

const SECRET_MAX_BYTES = 4096;

const BLANK_OR_CONTROL = /[\s\p{Cc}]/u;

const isCredentialProvider = (value: string): value is AiCredentialProvider => AI_CREDENTIAL_PROVIDERS.some((provider) => provider === value);

export function parseCredentialProvider(value: unknown): AiCredentialProvider {
  const provider = parseOrFail(AiProviderId, value, ['provider']);
  if (!isCredentialProvider(provider)) throw new DomainFailure(validation([{ path: ['provider'], code: 'provider_without_credential' }]));
  return provider;
}

function storable(value: string): boolean {
  return !BLANK_OR_CONTROL.test(value) && Buffer.byteLength(value, 'utf8') <= SECRET_MAX_BYTES;
}

function isHttpUrl(value: string): boolean {
  if (!storable(value) || !URL.canParse(value)) return false;
  const { protocol } = new URL(value);
  return protocol === 'http:' || protocol === 'https:';
}

export function parseCredentialSecret(provider: AiCredentialProvider, input: unknown): string {
  const { secret } = parseOrFail(SetAiCredentialInput, input);
  if (provider === 'ollama') {
    if (!isHttpUrl(secret)) throw new DomainFailure(validation([{ path: ['secret'], code: 'invalid_url' }]));
    return secret;
  }
  if (!KEY_PATTERN.test(secret) || !storable(secret)) throw new DomainFailure(validation([{ path: ['secret'], code: 'invalid_key' }]));
  return secret;
}

export function normalizeAiAppModels(input: unknown): AiAppModelsWrite {
  const parsed = parseOrFail(SetAiAppModelsInput, input);
  return { cloud: parsed.cloud, local: parsed.local };
}

function sameModel(a: AiStoredModel | null, b: AiStoredModel | null): boolean {
  if (a === null || b === null) return a === b;
  return a.provider === b.provider && a.model === b.model;
}

export function sameAppModels(a: AiAppModelsWrite, b: AiAppModelsWrite): boolean {
  return sameModel(a.cloud, b.cloud) && sameModel(a.local, b.local);
}

export interface BrainAbilityColumns {
  readonly brainEditTasks: boolean;
  readonly brainAttachFiles: boolean;
  readonly brainEditDocs: boolean;
  readonly brainArchiveDocs: boolean;
  readonly brainStructure: boolean;
}

export function normalizeBrainAbilityInput(input: unknown): SetBrainAbilityInput {
  const parsed = parseOrFail(SetBrainAbilityInput, input);
  return { group: parsed.group, enabled: parsed.enabled };
}

export function brainAbilitiesOf(row: BrainAbilityColumns | null | undefined): BrainAbilities {
  if (row === null || row === undefined) return DEFAULT_BRAIN_ABILITIES;
  return {
    editTasks: row.brainEditTasks,
    attachFiles: row.brainAttachFiles,
    editDocs: row.brainEditDocs,
    archiveDocs: row.brainArchiveDocs,
    structure: row.brainStructure,
  };
}

export function brainAbilityColumnsOf(abilities: BrainAbilities): BrainAbilityColumns {
  return {
    brainEditTasks: abilities.editTasks,
    brainAttachFiles: abilities.attachFiles,
    brainEditDocs: abilities.editDocs,
    brainArchiveDocs: abilities.archiveDocs,
    brainStructure: abilities.structure,
  };
}

export function brainAbilityOn(abilities: BrainAbilities, group: BrainAbilityGroup): boolean {
  return abilities[BRAIN_ABILITY_KEYS[group]];
}

export function withBrainAbility(abilities: BrainAbilities, group: BrainAbilityGroup, enabled: boolean): BrainAbilities {
  return { ...abilities, [BRAIN_ABILITY_KEYS[group]]: enabled };
}
