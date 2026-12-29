import { isApiError } from '../core/errors';

export type DependencyResult = 'ok' | 'invalid' | 'cycle' | 'missing' | 'failed';

const INVALID_CODES: ReadonlySet<string> = new Set(['self_link', 'already_linked', 'opposite_link', 'links_limit']);

export function dependencyFailureOf(error: unknown): DependencyResult {
  if (!isApiError(error)) return 'failed';
  if (error.kind === 'not-found') return 'missing';
  if (error.kind !== 'validation') return 'failed';
  if (error.issues.some((issue) => issue.code === 'would_cycle')) return 'cycle';
  if (error.issues.some((issue) => issue.code === 'task_archived')) return 'missing';
  return error.issues.some((issue) => INVALID_CODES.has(issue.code)) ? 'invalid' : 'failed';
}
