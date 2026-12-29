import type { WorkPeriodState } from '@physalis/contracts';

export const WORK_PERIOD_IDLE_MINUTES = 30;

const IDLE_MS = WORK_PERIOD_IDLE_MINUTES * 60 * 1000;

export function periodExpiresAt(lastWrite: Date): Date {
  return new Date(lastWrite.getTime() + IDLE_MS);
}

export function periodLastWriteAt(period: { readonly startedAt: Date; readonly expiresAt: Date; readonly endedAt: Date | null }): Date {
  const fromExpiry = period.expiresAt.getTime() - IDLE_MS;
  const ceiling = period.endedAt === null ? fromExpiry : Math.min(fromExpiry, period.endedAt.getTime());
  return new Date(Math.max(period.startedAt.getTime(), ceiling));
}

export type PeriodStep = { readonly kind: 'open' } | { readonly kind: 'continue' } | { readonly kind: 'rotate'; readonly closeAt: Date };

export function periodStep(open: { readonly expiresAt: Date } | null, now: Date): PeriodStep {
  if (open === null) return { kind: 'open' };
  if (now.getTime() < open.expiresAt.getTime()) return { kind: 'continue' };
  return { kind: 'rotate', closeAt: open.expiresAt };
}

export function workPeriodState(period: { readonly expiresAt: Date; readonly endedAt: Date | null }, now: Date): WorkPeriodState {
  return period.endedAt === null && now.getTime() < period.expiresAt.getTime() ? 'open' : 'closed';
}

export function periodEndOnUndo(period: { readonly expiresAt: Date }, now: Date): Date {
  return now.getTime() < period.expiresAt.getTime() ? now : period.expiresAt;
}
