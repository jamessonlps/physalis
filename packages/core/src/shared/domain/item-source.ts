import {
  SOURCE_ACCOUNT_MAX,
  SOURCE_EXTERNAL_ID_MAX,
  TAG_NAME_MAX,
  type ValidationIssue,
  type ParsedItemSourceInput,
} from '@physalis/contracts';
import { normalizeText } from './text.ts';

export type NormalizedItemSource = {
  readonly system: 'obsidian';
  readonly account: string;
  readonly externalId: string;
};

export function normalizeItemSource(
  source: ParsedItemSourceInput | null | undefined,
  issues: ValidationIssue[],
): NormalizedItemSource | null {
  if (source === null || source === undefined) return null;
  const account = normalizeText(source.account, ['source', 'account'], SOURCE_ACCOUNT_MAX, issues);
  const externalId = normalizeText(source.externalId, ['source', 'externalId'], SOURCE_EXTERNAL_ID_MAX, issues);
  return { system: source.system, account, externalId };
}

export function normalizeItemTagNames(names: readonly string[] | null | undefined, issues: ValidationIssue[]): string[] {
  if (names === null || names === undefined) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  names.forEach((name, index) => {
    const normalized = normalizeText(name, ['tags', String(index)], TAG_NAME_MAX, issues);
    const key = normalized.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    result.push(normalized);
  });
  return result;
}
