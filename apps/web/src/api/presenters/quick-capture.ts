import { m } from '@physalis/i18n';
import type { WriteFailure } from '../core/errors';

export const CAPTURE_LIST_GONE = m.tasks.captureListGone;

export function captureFailureMessage(failure: WriteFailure, describeFailure: (traceId: string | null) => string): string {
  return failure.reason === 'not-found' ? CAPTURE_LIST_GONE : describeFailure(failure.traceId);
}
