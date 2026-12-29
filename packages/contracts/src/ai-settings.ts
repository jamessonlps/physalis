import './zod-runtime.ts';
import { z } from 'zod';
import { AiAppModelSlots, AiCredentialInfo, AiCredentialProvider, AiModelRef, AiProviderInfo, type AiProviderId } from './ai.ts';
import { IsoDateTime } from './tasks.ts';

export const AI_SECRET_MAX = 2048;

export const SetAiCredentialInput = z.strictObject({ secret: z.string().min(1).max(AI_SECRET_MAX) });
export type SetAiCredentialInput = z.infer<typeof SetAiCredentialInput>;

export const AiCredentialWrite = z.strictObject({ provider: AiCredentialProvider, setAt: IsoDateTime.nullable() });
export type AiCredentialWrite = z.infer<typeof AiCredentialWrite>;

export const AiCredentialOutput = z.strictObject({ provider: AiCredentialProvider, credential: AiCredentialInfo });
export type AiCredentialOutput = z.infer<typeof AiCredentialOutput>;

export const SetAiAppModelsInput = z.strictObject({ cloud: AiModelRef.nullable(), local: AiModelRef.nullable() });
export type SetAiAppModelsInput = z.infer<typeof SetAiAppModelsInput>;

export const AiAppModelsWrite = SetAiAppModelsInput;
export type AiAppModelsWrite = z.infer<typeof AiAppModelsWrite>;

export const SET_AI_CREDENTIAL_OPERATION = 'set_ai_credential';
export const REMOVE_AI_CREDENTIAL_OPERATION = 'remove_ai_credential';
export const SET_AI_APP_MODELS_OPERATION = 'set_ai_app_models';
export const SET_BRAIN_ABILITY_OPERATION = 'set_brain_ability';

export const BRAIN_ABILITY_GROUPS = ['edit_tasks', 'attach_files', 'edit_docs', 'archive_docs', 'structure'] as const;
export const BrainAbilityGroup = z.enum(BRAIN_ABILITY_GROUPS);
export type BrainAbilityGroup = z.infer<typeof BrainAbilityGroup>;

export const BRAIN_ABILITY_KEYS = {
  edit_tasks: 'editTasks',
  attach_files: 'attachFiles',
  edit_docs: 'editDocs',
  archive_docs: 'archiveDocs',
  structure: 'structure',
} as const satisfies Record<BrainAbilityGroup, string>;
export type BrainAbilityKey = (typeof BRAIN_ABILITY_KEYS)[BrainAbilityGroup];

export const BrainAbilities = z.strictObject({
  editTasks: z.boolean(),
  attachFiles: z.boolean(),
  editDocs: z.boolean(),
  archiveDocs: z.boolean(),
  structure: z.boolean(),
});
export type BrainAbilities = z.infer<typeof BrainAbilities>;

export const DEFAULT_BRAIN_ABILITIES: BrainAbilities = { editTasks: true, attachFiles: true, editDocs: true, archiveDocs: true, structure: true };

export const SetBrainAbilityInput = z.strictObject({ group: BrainAbilityGroup, enabled: z.boolean() });
export type SetBrainAbilityInput = z.infer<typeof SetBrainAbilityInput>;

export const SetBrainAbilityResponse = z.strictObject({ brainAbilities: BrainAbilities });
export type SetBrainAbilityResponse = z.infer<typeof SetBrainAbilityResponse>;

export const BRAIN_ABILITY_OFF = 'brain_ability_off';

export const ListAiProvidersOutput = z.strictObject({
  providers: z.array(AiProviderInfo),
  mode: z.enum(['auto', 'fake']),
  secretsKey: z.enum(['configured', 'missing']),
  appModels: AiAppModelSlots,
  brainAbilities: BrainAbilities,
});
export type ListAiProvidersOutput = z.infer<typeof ListAiProvidersOutput>;

export interface RevealableSecret {
  reveal(): string;
  toJSON(): string;
  toString(): string;
}

export type AiStoredCredential =
  | { readonly state: 'ok'; readonly secret: RevealableSecret; readonly setAt: string }
  | { readonly state: 'unreadable'; readonly setAt: string };

export interface AiStoredModel {
  readonly provider: AiProviderId;
  readonly model: string;
}

export interface AiWorkspaceConfig {
  readonly workspaceId: string;
  readonly revision: number;
  readonly secretsKey: 'configured' | 'missing';
  readonly credentials: Readonly<Partial<Record<AiCredentialProvider, AiStoredCredential>>>;
  readonly appModels: { readonly cloud: AiStoredModel | null; readonly local: AiStoredModel | null };
  readonly brainAbilities: BrainAbilities;
}
