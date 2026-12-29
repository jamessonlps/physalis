import { FIELD_TEXT_MAX, FieldId } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { isRealCalendarDate, normalizeSetTaskFieldsInput, validateFieldValue } from './field-values.ts';

const TASK = '019a0000-0000-7000-8000-000000002001';
const A = FieldId.parse('019a0000-0000-7000-8000-000000009001');
const B = FieldId.parse('019a0000-0000-7000-8000-000000009002');
const C = FieldId.parse('019a0000-0000-7000-8000-000000009003');
const OPTION = '019a0000-0000-7000-8000-000000009101';
const OTHER_OPTION = '019a0000-0000-7000-8000-000000009102';
const OPTIONS: ReadonlySet<string> = new Set([OPTION]);

function failureOf(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should refuse the request');
}

const validation = (...issues: { path: (string | number)[]; code: string }[]) => ({ kind: 'validation', issues });
const write = (type: Parameters<typeof validateFieldValue>[0], value: Parameters<typeof validateFieldValue>[1]) => validateFieldValue(type, value, OPTIONS);

describe('[core:value-by-type] the value rule of each field type', () => {
  it('[core:value-by-type] null clears in any type', () => {
    for (const type of ['text', 'number', 'date', 'dropdown'] as const) {
      expect(write(type, null)).toEqual({ ok: true, write: { kind: 'clear' } });
    }
  });

  it('[core:value-by-type] text goes to NFC and loses the spaces at the ends; empty after that clears', () => {
    expect(write('text', '  Café ')).toEqual({ ok: true, write: { kind: 'text', value: 'Café' } });
    expect(write('text', '')).toEqual({ ok: true, write: { kind: 'clear' } });
    expect(write('text', ' \n\t ')).toEqual({ ok: true, write: { kind: 'clear' } });
  });

  it('[core:value-by-type] text with NUL or 1001 characters is invalid_value, and 1000 is fine', () => {
    expect(write('text', 'a\u0000b')).toEqual({ ok: false, code: 'invalid_value' });
    expect(write('text', 'a'.repeat(FIELD_TEXT_MAX + 1))).toEqual({ ok: false, code: 'invalid_value' });
    expect(write('text', 'a'.repeat(FIELD_TEXT_MAX))).toMatchObject({ ok: true, write: { kind: 'text' } });
    expect(write('text', ` ${'a'.repeat(FIELD_TEXT_MAX)} `)).toMatchObject({ ok: true, write: { kind: 'text' } });
  });

  it('[core:value-by-type] a finite number from -1e15 to 1e15; out of range and non-finite values are invalid_value', () => {
    expect(write('number', 0)).toEqual({ ok: true, write: { kind: 'number', value: 0 } });
    expect(write('number', -3.25)).toEqual({ ok: true, write: { kind: 'number', value: -3.25 } });
    expect(write('number', 1e15)).toMatchObject({ ok: true });
    expect(write('number', -1e15)).toMatchObject({ ok: true });
    expect(write('number', 1e15 + 1)).toEqual({ ok: false, code: 'invalid_value' });
    expect(write('number', -1e15 - 2)).toEqual({ ok: false, code: 'invalid_value' });
    expect(write('number', Number.NaN)).toEqual({ ok: false, code: 'invalid_value' });
    expect(write('number', Number.POSITIVE_INFINITY)).toEqual({ ok: false, code: 'invalid_value' });
  });

  it('[core:value-by-type] a YYYY-MM-DD date that exists on the calendar', () => {
    expect(write('date', '2026-11-16')).toEqual({ ok: true, write: { kind: 'date', value: '2026-11-16' } });
    expect(write('date', '2028-02-29')).toMatchObject({ ok: true });
    expect(write('date', '2026-02-29')).toEqual({ ok: false, code: 'invalid_value' });
    expect(write('date', '2026-02-30')).toEqual({ ok: false, code: 'invalid_value' });
    expect(write('date', '2026-04-31')).toEqual({ ok: false, code: 'invalid_value' });
    expect(write('date', '2026-13-01')).toEqual({ ok: false, code: 'invalid_value' });
    expect(write('date', '2026-00-10')).toEqual({ ok: false, code: 'invalid_value' });
    expect(write('date', '2026-01-00')).toEqual({ ok: false, code: 'invalid_value' });
    expect(write('date', '0000-01-01')).toEqual({ ok: false, code: 'invalid_value' });
    expect(write('date', '2026-1-1')).toEqual({ ok: false, code: 'invalid_value' });
    expect(write('date', '16/11/2026')).toEqual({ ok: false, code: 'invalid_value' });
    expect(write('date', '')).toEqual({ ok: false, code: 'invalid_value' });
    expect(isRealCalendarDate('1900-02-29')).toBe(false);
    expect(isRealCalendarDate('2000-02-29')).toBe(true);
    expect(isRealCalendarDate('2026-09-30')).toBe(true);
    expect(isRealCalendarDate('2026-12-31')).toBe(true);
  });

  it('[core:value-by-type] the dropdown only accepts the id of an option of the field itself', () => {
    expect(write('dropdown', OPTION)).toEqual({ ok: true, write: { kind: 'option', optionId: OPTION } });
    expect(write('dropdown', OTHER_OPTION)).toEqual({ ok: false, code: 'unknown_option' });
    expect(write('dropdown', 'anything')).toEqual({ ok: false, code: 'unknown_option' });
    expect(write('dropdown', 3)).toEqual({ ok: false, code: 'invalid_value' });
  });

  it('[core:value-by-type] a value of another type is invalid_value', () => {
    expect(write('text', 5)).toEqual({ ok: false, code: 'invalid_value' });
    expect(write('number', '5')).toEqual({ ok: false, code: 'invalid_value' });
    expect(write('number', '')).toEqual({ ok: false, code: 'invalid_value' });
    expect(write('date', 20261116)).toEqual({ ok: false, code: 'invalid_value' });
  });
});

describe('[core:field-value-normalization] the normalized values request', () => {
  it('[core:field-value-normalization] keeps the task\'s id and the changes in the received order, with null and text as they came', () => {
    expect(
      normalizeSetTaskFieldsInput(TASK, {
        changes: [
          { fieldId: B, value: 'text' },
          { fieldId: A, value: null },
          { fieldId: C, value: 7 },
        ],
      }),
    ).toEqual({
      taskId: TASK,
      changes: [
        { fieldId: B, value: 'text' },
        { fieldId: A, value: null },
        { fieldId: C, value: 7 },
      ],
    });
  });

  it('[core:field-value-normalization] an invalid task id is validation on taskId', () => {
    expect(failureOf(() => normalizeSetTaskFieldsInput('x', { changes: [{ fieldId: A, value: 1 }] }))).toEqual(
      validation({ path: ['taskId'], code: 'invalid_format' }),
    );
  });

  it('[core:field-value-normalization] no change is empty_changes on changes', () => {
    expect(failureOf(() => normalizeSetTaskFieldsInput(TASK, { changes: [] }))).toEqual(validation({ path: ['changes'], code: 'empty_changes' }));
  });

  it('[core:field-value-normalization] a repeated field is duplicate_field at the index of each repetition', () => {
    expect(
      failureOf(() =>
        normalizeSetTaskFieldsInput(TASK, {
          changes: [
            { fieldId: A, value: 1 },
            { fieldId: B, value: 2 },
            { fieldId: A, value: 3 },
            { fieldId: A, value: null },
          ],
        }),
      ),
    ).toEqual(validation({ path: ['changes', 2, 'fieldId'], code: 'duplicate_field' }, { path: ['changes', 3, 'fieldId'], code: 'duplicate_field' }));
  });

  it('[core:field-value-normalization] invalid field id and value are validation at the change\'s index', () => {
    expect(failureOf(() => normalizeSetTaskFieldsInput(TASK, { changes: [{ fieldId: 'x', value: 1 }] }))).toEqual(
      validation({ path: ['changes', '0', 'fieldId'], code: 'invalid_format' }),
    );
    expect(failureOf(() => normalizeSetTaskFieldsInput(TASK, { changes: [{ fieldId: A, value: true }] }))).toMatchObject({ kind: 'validation' });
    expect(failureOf(() => normalizeSetTaskFieldsInput(TASK, {}))).toMatchObject({ kind: 'validation' });
  });
});
