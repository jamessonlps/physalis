import './zod-runtime.ts';
import { z } from 'zod';
import { SpaceId } from './ids.ts';
import { IsoDateTime } from './tasks.ts';

export const AI_POLICIES = ['allowed', 'local_only'] as const;
export const AiPolicy = z.enum(AI_POLICIES);
export type AiPolicy = z.infer<typeof AiPolicy>;

export const AI_PROVIDER_IDS = ['anthropic', 'openai', 'google', 'ollama', 'fake', 'fake_local'] as const;
export const AiProviderId = z.enum(AI_PROVIDER_IDS);
export type AiProviderId = z.infer<typeof AiProviderId>;

export const AI_PROVIDER_KINDS = ['cloud', 'local'] as const;
export const AiProviderKind = z.enum(AI_PROVIDER_KINDS);
export type AiProviderKind = z.infer<typeof AiProviderKind>;

export const AiProviderUnavailable = z.enum(['missing_key', 'missing_url', 'unreadable_key']);
export type AiProviderUnavailable = z.infer<typeof AiProviderUnavailable>;

export const AiModelPurpose = z.enum(['chat', 'embedding']);
export type AiModelPurpose = z.infer<typeof AiModelPurpose>;

export const AiModelInfo = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().min(1),
  purpose: AiModelPurpose,
});
export type AiModelInfo = z.infer<typeof AiModelInfo>;

const Micros = z.number().int().nonnegative();

export const AiBudgetDay = z.strictObject({
  day: z.iso.date(),
  limitMicros: Micros,
  spentMicros: Micros,
  reservedMicros: Micros,
  calls: Micros,
  inFlight: Micros,
  maxInFlight: z.number().int().min(1),
  resetsAt: IsoDateTime,
});
export type AiBudgetDay = z.infer<typeof AiBudgetDay>;

export const AI_CREDENTIAL_PROVIDERS = ['anthropic', 'openai', 'google', 'ollama'] as const;
export const AiCredentialProvider = z.enum(AI_CREDENTIAL_PROVIDERS);
export type AiCredentialProvider = z.infer<typeof AiCredentialProvider>;

export const AI_CREDENTIAL_STATES = ['missing', 'configured', 'unreadable'] as const;
export const AiCredentialState = z.enum(AI_CREDENTIAL_STATES);
export type AiCredentialState = z.infer<typeof AiCredentialState>;

export const AI_SETTING_SOURCES = ['workspace', 'environment'] as const;
export const AiSettingSource = z.enum(AI_SETTING_SOURCES);
export type AiSettingSource = z.infer<typeof AiSettingSource>;

export const AiCredentialInfo = z.strictObject({
  kind: z.enum(['key', 'url']),
  state: AiCredentialState,
  source: AiSettingSource.nullable(),
  setAt: IsoDateTime.nullable(),
});
export type AiCredentialInfo = z.infer<typeof AiCredentialInfo>;

export const AI_MODEL_ID_MAX = 100;

export const AiModelRef = z.strictObject({ provider: AiProviderId, model: z.string().trim().min(1).max(AI_MODEL_ID_MAX) });
export type AiModelRef = z.infer<typeof AiModelRef>;

export const AI_MODEL_SOURCES = [...AI_SETTING_SOURCES, 'default'] as const;
export const AiModelSource = z.enum(AI_MODEL_SOURCES);
export type AiModelSource = z.infer<typeof AiModelSource>;

export const AiModelSlot = z.strictObject({ ref: AiModelRef.nullable(), source: AiModelSource.nullable() });
export type AiModelSlot = z.infer<typeof AiModelSlot>;

export const AiAppModelSlots = z.strictObject({ cloud: AiModelSlot, local: AiModelSlot });
export type AiAppModelSlots = z.infer<typeof AiAppModelSlots>;

export const AiProviderInfo = z.strictObject({
  id: AiProviderId,
  name: z.string().min(1),
  kind: AiProviderKind,
  unavailable: AiProviderUnavailable.nullable(),
  credential: AiCredentialInfo.nullable(),
  models: z.array(AiModelInfo),
  budget: AiBudgetDay,
});
export type AiProviderInfo = z.infer<typeof AiProviderInfo>;

export const SpaceAiPolicy = z.strictObject({ spaceId: SpaceId, name: z.string().min(1), aiPolicy: AiPolicy });
export type SpaceAiPolicy = z.infer<typeof SpaceAiPolicy>;

export const ListAiPoliciesOutput = z.strictObject({ spaces: z.array(SpaceAiPolicy) });
export type ListAiPoliciesOutput = z.infer<typeof ListAiPoliciesOutput>;

export const SetSpaceAiPolicyInput = z.strictObject({ aiPolicy: AiPolicy });
export type SetSpaceAiPolicyInput = z.infer<typeof SetSpaceAiPolicyInput>;

export const SET_SPACE_AI_POLICY_OPERATION = 'set_space_ai_policy';

export const AiFeature = z.string().regex(/^[a-z][a-z0-9_]*$/).max(40);
export type AiFeature = z.infer<typeof AiFeature>;

export const AI_SCOPE_SPACES_MAX = 200;

export const ReserveAiCallInput = z.strictObject({
  callId: z.uuid(),
  provider: AiProviderId,
  providerKind: AiProviderKind,
  model: z.string().min(1).max(200),
  feature: AiFeature,
  estimateMicros: Micros,
  scopeSpaceIds: z.array(SpaceId).max(AI_SCOPE_SPACES_MAX),
  limitMicros: Micros,
  maxInFlight: z.number().int().min(1).max(1000),
  expiresInSeconds: z.number().int().min(1).max(86_400),
});
export type ReserveAiCallInput = z.input<typeof ReserveAiCallInput>;
export type ParsedReserveAiCallInput = z.output<typeof ReserveAiCallInput>;

export const AiReservation = z.strictObject({
  usageId: z.uuid(),
  provider: AiProviderId,
  day: z.iso.date(),
  reservedMicros: Micros,
  expiresAt: IsoDateTime,
});
export type AiReservation = z.infer<typeof AiReservation>;

export const SettleAiCallInput = z.strictObject({
  costMicros: Micros,
  inputTokens: Micros,
  outputTokens: Micros,
});
export type SettleAiCallInput = z.infer<typeof SettleAiCallInput>;

export const ReleaseAiCallInput = z.strictObject({ errorCode: z.string().regex(/^[a-z][a-z0-9_]*$/).max(60) });
export type ReleaseAiCallInput = z.infer<typeof ReleaseAiCallInput>;

export const AI_USAGE_STATES = ['reserved', 'settled', 'released'] as const;
export const AiUsageState = z.enum(AI_USAGE_STATES);
export type AiUsageState = z.infer<typeof AiUsageState>;

export const AiSettlement = z.strictObject({ usageId: z.uuid(), state: z.literal('settled'), chargedMicros: Micros });
export type AiSettlement = z.infer<typeof AiSettlement>;

export const AiRelease = z.strictObject({ usageId: z.uuid(), state: z.enum(['settled', 'released']) });
export type AiRelease = z.infer<typeof AiRelease>;

export const AiUsageToday = z.strictObject({
  day: z.iso.date(),
  resetsAt: IsoDateTime,
  budgets: z.array(AiBudgetDay.omit({ resetsAt: true }).extend({ provider: AiProviderId })),
});
export type AiUsageToday = z.infer<typeof AiUsageToday>;
