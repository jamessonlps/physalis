import { createHash } from 'node:crypto';
import { CONTRACT_VERSION } from '@physalis/contracts';

export type CanonicalValue =
  | null
  | boolean
  | number
  | string
  | readonly CanonicalValue[]
  | { readonly [key: string]: CanonicalValue | undefined };

export function canonicalJson(value: CanonicalValue): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item: CanonicalValue) => canonicalJson(item)).join(',')}]`;
  const entries = Object.entries(value)
    .filter((entry): entry is [string, CanonicalValue] => entry[1] !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`);
  return `{${entries.join(',')}}`;
}

export function requestHash(
  operation: string,
  normalizedInput: CanonicalValue,
  contractVersion: number = CONTRACT_VERSION,
): string {
  const canonical = canonicalJson({ contractVersion, operation, input: normalizedInput });
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}
