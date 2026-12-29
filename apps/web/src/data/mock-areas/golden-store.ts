import type { GoldenCandidateItem, GoldenDecision, GoldenReviewState } from '@physalis/ui';

import { GOLDEN_CANDIDATES } from './seed/golden';
import type { GoldenDecideResult } from '../hook-types';

let candidates: readonly GoldenCandidateItem[] = GOLDEN_CANDIDATES;
const listeners = new Set<() => void>();

const systemClock = () => new Date().toISOString();

let now = systemClock;

export function getGoldenCandidates(): readonly GoldenCandidateItem[] {
  return candidates;
}

export function subscribeGolden(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function publish(next: readonly GoldenCandidateItem[]) {
  candidates = next;
  for (const listener of listeners) listener();
}

export function goldenTab(all: readonly GoldenCandidateItem[], state: GoldenReviewState): { items: GoldenCandidateItem[]; pendingCount: number } {
  return {
    items: all.filter((item) => item.state === state).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)),
    pendingCount: all.filter((item) => item.state === 'pending').length,
  };
}

export function decideGoldenSimulated(candidateId: string, decision: GoldenDecision): GoldenDecideResult {
  const current = candidates.find((item) => item.id === candidateId);
  if (current === undefined) return { ok: false, reason: 'not-found' };
  if (current.state !== 'pending') return { ok: false, reason: 'decided' };
  const note = decision.note.trim();
  const decided: GoldenCandidateItem = {
    ...current,
    state: decision.decision === 'accept' ? 'accepted' : 'rejected',
    cause: decision.decision === 'accept' ? decision.cause : current.cause,
    decidedAt: now(),
    note: note === '' ? null : note,
  };
  publish(candidates.map((item) => (item.id === candidateId ? decided : item)));
  return { ok: true };
}

export function resetGolden(clock: () => string = systemClock) {
  now = clock;
  publish(GOLDEN_CANDIDATES);
}
