import { validation, type DomainError, type ValidationIssue } from '@physalis/contracts';
import type { z } from 'zod';

export function describeDomainError(error: DomainError): string {
  switch (error.kind) {
    case 'not_found':
      return `not found: ${error.resource}`;
    case 'forbidden':
      return 'no access to the workspace';
    case 'conflict':
      return `conflict: ${error.reason}`;
    case 'validation':
      return `invalid request: ${error.issues.map((issue) => issue.path.join('.')).join(', ')}`;
  }
}

export class DomainFailure extends Error {
  override readonly name = 'DomainFailure';
  readonly error: DomainError;

  constructor(error: DomainError) {
    super(describeDomainError(error));
    this.error = error;
  }
}

export function issuesFromZod(issues: readonly z.core.$ZodIssue[], prefix: readonly string[] = []): ValidationIssue[] {
  return issues.map((issue) => ({ path: [...prefix, ...issue.path.map(String)], code: issue.code }));
}

export function parseOrFail<Schema extends z.ZodType>(
  schema: Schema,
  value: unknown,
  prefix: readonly string[] = [],
): z.output<Schema> {
  const result = schema.safeParse(value);
  if (!result.success) throw new DomainFailure(validation(issuesFromZod(result.error.issues, prefix)));
  return result.data;
}

export const STORAGE_FAILURE_KINDS = ['unavailable', 'too_large', 'length_mismatch'] as const;
export type StorageFailureKind = (typeof STORAGE_FAILURE_KINDS)[number];

export class StorageFailure extends Error {
  override readonly name = 'StorageFailure';
  readonly kind: StorageFailureKind;

  constructor(kind: StorageFailureKind) {
    super(`file storage: ${kind}`);
    this.kind = kind;
  }
}
