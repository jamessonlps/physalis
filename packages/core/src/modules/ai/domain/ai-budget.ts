import {
  ReleaseAiCallInput,
  ReserveAiCallInput,
  SetSpaceAiPolicyInput,
  SettleAiCallInput,
  SpaceId,
  localDateIn,
  type AiPolicy,
  type AiProviderKind,
  type ParsedReserveAiCallInput,
} from '@physalis/contracts';
import { parseOrFail } from '../../../shared/domain/index.ts';
import { calendarDaysBefore, zonedInstant } from '../../../shared/domain/index.ts';

export const AI_FALLBACK_TIME_ZONE = 'America/Sao_Paulo';

export const RESERVATION_EXPIRED = 'reservation_expired';

export function aiDayOf(now: Date, timeZone: string): string {
  return localDateIn(now, timeZone);
}

export function aiResetsAt(now: Date, timeZone: string): Date {
  return zonedInstant(calendarDaysBefore(aiDayOf(now, timeZone), -1), '00:00', timeZone);
}

export interface ScopeSpacePolicy {
  readonly spaceId: string;
  readonly aiPolicy: AiPolicy;
}

export function policyAllows(kind: AiProviderKind, scope: readonly ScopeSpacePolicy[]): boolean {
  return kind === 'local' || scope.every((space) => space.aiPolicy === 'allowed');
}

export function uniqueSpaceIds<Id extends string>(ids: readonly Id[]): Id[] {
  return [...new Set(ids)];
}

export interface BudgetCounters {
  readonly limitMicros: number;
  readonly reservedMicros: number;
  readonly spentMicros: number;
  readonly inFlight: number;
  readonly maxInFlight: number;
}

export function refusalReason(counters: BudgetCounters, estimateMicros: number): 'ai_daily_limit' | 'ai_too_many_calls' {
  return counters.reservedMicros + counters.spentMicros + estimateMicros > counters.limitMicros ? 'ai_daily_limit' : 'ai_too_many_calls';
}

export function chargedMicros(costMicros: number, reservedMicros: number): number {
  return Math.min(costMicros, reservedMicros);
}

export function reservationExpiresAt(now: Date, expiresInSeconds: number): Date {
  return new Date(now.getTime() + expiresInSeconds * 1000);
}

export function normalizeReserveInput(input: unknown): ParsedReserveAiCallInput {
  const parsed = parseOrFail(ReserveAiCallInput, input);
  return { ...parsed, scopeSpaceIds: uniqueSpaceIds(parsed.scopeSpaceIds) };
}

export function normalizeSettleInput(input: unknown): SettleAiCallInput {
  return parseOrFail(SettleAiCallInput, input);
}

export function normalizeReleaseInput(input: unknown): ReleaseAiCallInput {
  return parseOrFail(ReleaseAiCallInput, input);
}

export type NormalizedSpaceAiPolicy = { readonly spaceId: string; readonly aiPolicy: AiPolicy };

export function normalizeSpaceAiPolicy(spaceId: unknown, input: unknown): NormalizedSpaceAiPolicy {
  const id = parseOrFail(SpaceId, spaceId, ['spaceId']);
  const { aiPolicy } = parseOrFail(SetSpaceAiPolicyInput, input);
  return { spaceId: id, aiPolicy };
}
