import type { GoldenDecision } from '@physalis/ui';
import type { GoldenDecisionInput } from '@physalis/contracts';

export function decisionBody(decision: GoldenDecision): GoldenDecisionInput {
  const note = decision.note.trim();
  const withNote = note === '' ? {} : { note };
  return decision.decision === 'accept' ? { decision: 'accept', cause: decision.cause, ...withNote } : { decision: 'reject', ...withNote };
}
