import type { AiProviderKind, ChatFailure } from '@physalis/contracts';
import { METRIC_ATTRIBUTES, METRIC_NAMES, meter } from '@physalis/telemetry';

export type ChatAnswerOutcome = 'done' | 'stopped' | 'failed' | 'refused';

export function chatAnswerOutcome(outcome: { readonly status: 'done' | 'stopped' | 'failed'; readonly failure: ChatFailure | null }): ChatAnswerOutcome {
  if (outcome.failure?.kind === 'limit' || outcome.failure?.kind === 'policy') return 'refused';
  return outcome.status;
}

export function recordChatAnswer(outcome: { readonly status: 'done' | 'stopped' | 'failed'; readonly failure: ChatFailure | null }, providerKind: AiProviderKind): void {
  meter().add(METRIC_NAMES.chatAnswers, 1, { [METRIC_ATTRIBUTES.outcome]: chatAnswerOutcome(outcome), [METRIC_ATTRIBUTES.providerKind]: providerKind });
}
