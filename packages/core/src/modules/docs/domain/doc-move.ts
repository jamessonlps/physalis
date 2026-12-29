import { AgentMoveDocInput, MoveDocInput, type DocId, type DocLocation, type DocOperation, type DocRef } from '@physalis/contracts';
import { z } from 'zod';
import { parseOrFail } from '../../../shared/domain/index.ts';
import { normalizePolicyChange, type NormalizedPolicyChange } from '../../hierarchy/domain/move-structure.ts';
import { docLocatorText, parseDocLocator, type DocLocator } from './docs.ts';

export const MOVE_DOC_OPERATION = 'move_doc' satisfies DocOperation;

export type NeighborDocText = DocId | DocRef;

export type NormalizedMoveDoc = {
  readonly locator: DocLocator;
  readonly location: DocLocation;
  readonly beforeDocId: NeighborDocText | null;
  readonly afterDocId: NeighborDocText | null;
  readonly aiPolicyChange: NormalizedPolicyChange;
};

export function normalizeMoveDocInput(doc: unknown, value: unknown): NormalizedMoveDoc {
  const locator = parseDocLocator(parseOrFail(z.string(), doc, ['doc']));
  const parsed = parseOrFail(MoveDocInput, value);
  return {
    locator,
    location: parsed.location,
    beforeDocId: parsed.beforeDocId,
    afterDocId: parsed.afterDocId,
    aiPolicyChange: normalizePolicyChange(parsed.aiPolicyChange),
  };
}

export function normalizeAgentMoveDocInput(doc: unknown, value: unknown): NormalizedMoveDoc {
  const locator = parseDocLocator(parseOrFail(z.string(), doc, ['doc']));
  const parsed = parseOrFail(AgentMoveDocInput, value);
  return { locator, location: parsed.location, beforeDocId: neighborText(parsed.beforeDocId), afterDocId: neighborText(parsed.afterDocId), aiPolicyChange: null };
}

function neighborText(value: string | null): NeighborDocText | null {
  return value === null ? null : docLocatorText(parseDocLocator(value));
}

export function sameDocLocation(a: DocLocation, b: DocLocation): boolean {
  return a.kind === b.kind && a.id === b.id;
}
