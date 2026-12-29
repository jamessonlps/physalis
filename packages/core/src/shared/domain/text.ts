import type { ValidationIssue } from '@physalis/contracts';

export function hasNul(text: string): boolean {
  return text.includes('\u0000');
}

export function normalizeText(
  value: string,
  path: readonly (string | number)[],
  maxLength: number,
  issues: ValidationIssue[],
): string {
  const normalized = value.normalize('NFC');
  if (normalized.length > maxLength) issues.push({ path: [...path], code: 'too_big' });
  if (hasNul(normalized)) issues.push({ path: [...path], code: 'invalid_character' });
  return normalized;
}
