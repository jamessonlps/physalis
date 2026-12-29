import { STATUS_ERROR_CODES, STATUSES_PER_LIST_MAX } from '@physalis/contracts';
import { m } from '@physalis/i18n';

import { isApiError } from '../core/errors';

export type StatusErrorCode = (typeof STATUS_ERROR_CODES)[keyof typeof STATUS_ERROR_CODES];

const STATUS_CODES: ReadonlySet<string> = new Set(Object.values(STATUS_ERROR_CODES));

function isStatusErrorCode(code: string): code is StatusErrorCode {
  return STATUS_CODES.has(code);
}

export function statusErrorCode(error: unknown): StatusErrorCode | null {
  if (!isApiError(error) || error.kind !== 'validation') return null;
  return error.issues.map((issue) => issue.code).find(isStatusErrorCode) ?? null;
}

export function isStatusOrderConflict(error: unknown): boolean {
  return isApiError(error) && error.kind === 'conflict' && error.reason === 'order';
}

export const STATUS_ERROR_MESSAGES: Record<StatusErrorCode, string> = {
  name_taken: m.organize.statusNameTaken,
  status_limit: m.organize.statusLimit({ max: STATUSES_PER_LIST_MAX }),
  last_in_group: m.organize.lastInRequiredGroups,
  destination_required: m.organize.destinationRequired,
  destination_is_source: m.organize.destinationIsSource,
  status_outside_list: m.organize.statusOutsideList,
  unknown_template: m.organize.unknownTemplate,
  same_list: m.organize.sameList,
  status_mapping: m.organize.statusMapping,
  empty_changes: m.organize.nothingToChange,
};

export const STATUS_ORDER_CONFLICT_MESSAGE = m.organize.orderChangedElsewhere;

export const STATUS_NOT_FOUND_MESSAGE = m.organize.statusGone;

export function statusErrorMessage(error: unknown): string {
  const code = statusErrorCode(error);
  if (code !== null) return STATUS_ERROR_MESSAGES[code];
  if (isStatusOrderConflict(error)) return STATUS_ORDER_CONFLICT_MESSAGE;
  if (isApiError(error) && error.kind === 'not-found') return STATUS_NOT_FOUND_MESSAGE;
  return isApiError(error) && error.traceId !== null ? m.organize.changeFailedWithTrace({ traceId: error.traceId }) : m.organize.changeFailed;
}
