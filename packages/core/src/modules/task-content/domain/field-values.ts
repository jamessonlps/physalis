import {
  FIELD_NUMBER_LIMIT,
  FIELD_TEXT_MAX,
  FieldId,
  FieldOptionId,
  SetTaskFieldsInput,
  TaskId,
  validation,
  type FieldType,
  type FieldValueInput,
  type ValidationIssue,
} from '@physalis/contracts';
import { DomainFailure, parseOrFail } from '../../../shared/domain/index.ts';
import { hasNul } from '../../../shared/domain/index.ts';

export type NormalizedSetTaskFields = {
  readonly taskId: TaskId;
  readonly changes: readonly { readonly fieldId: FieldId; readonly value: FieldValueInput }[];
};

export function normalizeSetTaskFieldsInput(taskId: unknown, value: unknown): NormalizedSetTaskFields {
  const id = parseOrFail(TaskId, taskId, ['taskId']);
  const parsed = parseOrFail(SetTaskFieldsInput, value);
  if (parsed.changes.length === 0) throw new DomainFailure(validation([{ path: ['changes'], code: 'empty_changes' }]));
  const seen = new Set<string>();
  const issues: ValidationIssue[] = [];
  parsed.changes.forEach((change, index) => {
    if (seen.has(change.fieldId)) issues.push({ path: ['changes', index, 'fieldId'], code: 'duplicate_field' });
    seen.add(change.fieldId);
  });
  if (issues.length > 0) throw new DomainFailure(validation(issues));
  return { taskId: id, changes: parsed.changes.map(({ fieldId, value: next }) => ({ fieldId, value: next })) };
}

export type FieldWrite =
  | { readonly kind: 'clear' }
  | { readonly kind: 'text'; readonly value: string }
  | { readonly kind: 'number'; readonly value: number }
  | { readonly kind: 'date'; readonly value: string }
  | { readonly kind: 'option'; readonly optionId: FieldOptionId };

export type FieldValueVerdict =
  | { readonly ok: true; readonly write: FieldWrite }
  | { readonly ok: false; readonly code: 'invalid_value' | 'unknown_option' };

const INVALID: FieldValueVerdict = { ok: false, code: 'invalid_value' };
const UNKNOWN_OPTION: FieldValueVerdict = { ok: false, code: 'unknown_option' };
const DATE_FORMAT = /^(\d{4})-(\d{2})-(\d{2})$/;

function daysInMonth(year: number, month: number): number {
  if (month === 2) return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

export function isRealCalendarDate(text: string): boolean {
  const found = DATE_FORMAT.exec(text);
  if (found === null) return false;
  const [year, month, day] = [Number(found[1]), Number(found[2]), Number(found[3])];
  return year >= 1 && month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month);
}

export function validateFieldValue(type: FieldType, value: FieldValueInput, optionIds: ReadonlySet<string>): FieldValueVerdict {
  if (value === null) return { ok: true, write: { kind: 'clear' } };
  switch (type) {
    case 'text': {
      if (typeof value !== 'string') return INVALID;
      const text = value.normalize('NFC').trim();
      if (text === '') return { ok: true, write: { kind: 'clear' } };
      if (text.length > FIELD_TEXT_MAX || hasNul(text)) return INVALID;
      return { ok: true, write: { kind: 'text', value: text } };
    }
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > FIELD_NUMBER_LIMIT) return INVALID;
      return { ok: true, write: { kind: 'number', value } };
    case 'date':
      if (typeof value !== 'string' || !isRealCalendarDate(value)) return INVALID;
      return { ok: true, write: { kind: 'date', value } };
    case 'dropdown': {
      if (typeof value !== 'string') return INVALID;
      return optionIds.has(value) ? { ok: true, write: { kind: 'option', optionId: FieldOptionId.parse(value) } } : UNKNOWN_OPTION;
    }
  }
}
