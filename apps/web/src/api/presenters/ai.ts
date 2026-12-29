import { m } from '@physalis/i18n';
import { BRAIN_ABILITY_GROUPS, type BrainAbilityGroup } from '@physalis/ui';

import { isApiError, writeFailureOf, type WriteFailure } from '../core/errors';

export type AiSettingsFailure =
  | { reason: 'secrets-unavailable' }
  | { reason: 'invalid-key' }
  | { reason: 'invalid-url' }
  | { reason: 'model-unavailable' }
  | WriteFailure;

export function aiSettingsFailureOf(error: unknown): AiSettingsFailure {
  if (isApiError(error)) {
    const codes = error.issues.map((issue) => issue.code);
    if (error.kind === 'unavailable' && codes.includes('secrets_unavailable')) return { reason: 'secrets-unavailable' };
    if (error.kind === 'validation') {
      if (codes.includes('invalid_key')) return { reason: 'invalid-key' };
      if (codes.includes('invalid_url')) return { reason: 'invalid-url' };
      if (codes.includes('model_not_available')) return { reason: 'model-unavailable' };
    }
  }
  return writeFailureOf(error);
}

export type AiSettingsTarget = 'save-credential' | 'remove-credential' | 'models' | 'brain-ability';

function failedText(target: AiSettingsTarget, traceId: string | null): string {
  switch (target) {
    case 'save-credential':
      return m.aiSettings.failSaveKey({ traceId });
    case 'remove-credential':
      return m.aiSettings.failRemoveKey({ traceId });
    case 'models':
      return m.aiSettings.failModels({ traceId });
    case 'brain-ability':
      return m.aiSettings.failBrainAbility({ traceId });
  }
}

export function aiSettingsFailureText(failure: AiSettingsFailure, target: AiSettingsTarget): string {
  switch (failure.reason) {
    case 'secrets-unavailable':
      return m.aiSettings.failSecretsUnavailable;
    case 'invalid-key':
      return m.aiSettings.failInvalidKey;
    case 'invalid-url':
      return m.aiSettings.failInvalidUrl;
    case 'model-unavailable':
      return m.aiSettings.failModelUnavailable;
    case 'not-found':
      return m.aiSettings.failWorkspaceNotFound;
    case 'failed':
      return failedText(target, failure.traceId);
  }
}

export interface BrainAbilityRows {
  saving: BrainAbilityGroup | null;
  errors: Readonly<Partial<Record<BrainAbilityGroup, string>>>;
}

export const NO_BRAIN_ABILITY_ROWS: BrainAbilityRows = { saving: null, errors: {} };

export function brainAbilityStarted(rows: BrainAbilityRows, group: BrainAbilityGroup): BrainAbilityRows {
  const errors: Partial<Record<BrainAbilityGroup, string>> = {};
  for (const each of BRAIN_ABILITY_GROUPS) {
    const text = rows.errors[each];
    if (each !== group && text !== undefined) errors[each] = text;
  }
  return { saving: group, errors };
}

export function brainAbilitySettled(rows: BrainAbilityRows, group: BrainAbilityGroup, result: { ok: true } | ({ ok: false } & AiSettingsFailure)): BrainAbilityRows {
  return { saving: null, errors: result.ok ? rows.errors : { ...rows.errors, [group]: aiSettingsFailureText(result, 'brain-ability') } };
}
