import { getAiPolicies, setSpaceAiPolicyOutcome } from './ai-policy.ts';
import { getAiUsage, releaseAiCall, reserveAiCall, settleAiCall } from './ai-budget.ts';
import { loadAiConfig, removeAiCredentialOutcome, setAiAppModelsOutcome, setAiCredentialOutcome, setBrainAbilityOutcome } from './ai-settings.ts';
import { getListAiContext, getTaskAiContext } from './ai-context.ts';
import type { AiCore } from '../domain/port.ts';
import type { CoreDeps } from '../../../shared/persistence/index.ts';

export function createAiCore({ db, secretsKey }: Pick<CoreDeps, 'db' | 'secretsKey'>): AiCore {
  return {
    reserveAiCall: (context, input, now) => reserveAiCall(db, context, input, now),
    settleAiCall: (context, usageId, input, now) => settleAiCall(db, context, usageId, input, now),
    releaseAiCall: (context, usageId, input, now) => releaseAiCall(db, context, usageId, input, now),
    getAiUsage: (context, options) => getAiUsage(db, context, options),
    getAiPolicies: (context) => getAiPolicies(db, context),
    setSpaceAiPolicy: (context, spaceId, input, idempotencyKey) => setSpaceAiPolicyOutcome(db, context, spaceId, input, idempotencyKey),
    setAiCredential: (context, provider, input, idempotencyKey) => setAiCredentialOutcome(db, secretsKey, context, provider, input, idempotencyKey),
    removeAiCredential: (context, provider, idempotencyKey) => removeAiCredentialOutcome(db, context, provider, idempotencyKey),
    setAiAppModels: (context, input, idempotencyKey) => setAiAppModelsOutcome(db, context, input, idempotencyKey),
    setBrainAbility: (context, input, idempotencyKey) => setBrainAbilityOutcome(db, context, input, idempotencyKey),
    loadAiConfig: (context) => loadAiConfig(db, secretsKey, context),
    getTaskAiContext: (context, task, purpose) => getTaskAiContext(db, context, task, purpose),
    getListAiContext: (context, listId) => getListAiContext(db, context, listId),
  };
}
