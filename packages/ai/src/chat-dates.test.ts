import { describe, expect, it } from 'vitest';
import { CALC_AMOUNT_MAX, CALC_ITEMS_MAX, CALC_LABEL_MAX, CALC_STEPS_MAX, CalculateDatesArgs, DateCalcError, calculateDates, isoOf, type DateStep } from './chat-dates.ts';

const TODAY = '2026-11-21';

function run(from: string | undefined, steps: readonly unknown[]): string {
  const args = CalculateDatesArgs.parse({ items: [{ label: 'deadline', ...(from === undefined ? {} : { from }), steps }] });
  const line = calculateDates(args, TODAY).split('\n')[1] ?? '';
  return /\((\d{4}-\d{2}-\d{2})\)$/.exec(line)?.[1] ?? line;
}

const add = (unit: string, amount: number) => ({ op: 'add', unit, amount });
const weekday = (day: string, direction: 'next' | 'previous', includeFrom: boolean) => ({ op: 'weekday', day, direction, includeFrom });

describe('[ai:chat-calculate-dates] the date calculation', () => {
  it('[ai:chat-calculate-dates] adds day, week, month and year, forwards and backwards, and the year rollover', () => {
    expect(run('2026-11-21', [add('day', 1)])).toBe('2026-11-22');
    expect(run('2026-11-21', [add('day', -21)])).toBe('2026-10-31');
    expect(run('2026-12-30', [add('day', 3)])).toBe('2027-01-02');
    expect(run('2026-11-21', [add('week', 2)])).toBe('2026-12-05');
    expect(run('2026-11-21', [add('week', -1)])).toBe('2026-11-14');
    expect(run('2026-11-21', [add('month', 1)])).toBe('2026-12-21');
    expect(run('2026-12-15', [add('month', 1)])).toBe('2027-01-15');
    expect(run('2026-01-15', [add('month', -2)])).toBe('2025-11-15');
    expect(run('2026-11-21', [add('year', 1)])).toBe('2027-11-21');
    expect(run('2026-11-21', [add('day', 0)])).toBe('2026-11-21');
  });

  it('[ai:chat-calculate-dates] month and year snap to the end of the month: 31/01 + 1 month is 28/02, or 29/02 in a leap year', () => {
    expect(run('2026-01-31', [add('month', 1)])).toBe('2026-02-28');
    expect(run('2028-01-31', [add('month', 1)])).toBe('2028-02-29');
    expect(run('2026-03-31', [add('month', -1)])).toBe('2026-02-28');
    expect(run('2026-08-31', [add('month', 1)])).toBe('2026-09-30');
    expect(run('2028-02-29', [add('year', 1)])).toBe('2029-02-28');
    expect(run('2028-02-29', [add('year', 4)])).toBe('2032-02-29');
    expect(run('2026-01-31', [add('month', 1), add('month', 1)])).toBe('2026-03-28');
  });

  it('[ai:chat-calculate-dates] a business day skips Saturday and Sunday, in both directions, and zero does not change the date', () => {
    expect(run('2026-11-27', [add('business_day', 1)])).toBe('2026-11-30');
    expect(run('2026-11-26', [add('business_day', 2)])).toBe('2026-11-30');
    expect(run('2026-11-21', [add('business_day', 1)])).toBe('2026-11-23');
    expect(run('2026-11-21', [add('business_day', 5)])).toBe('2026-11-27');
    expect(run('2026-11-23', [add('business_day', -1)])).toBe('2026-11-20');
    expect(run('2026-11-22', [add('business_day', -1)])).toBe('2026-11-20');
    expect(run('2026-11-21', [add('business_day', 10)])).toBe('2026-12-04');
    expect(run('2026-11-21', [add('business_day', 0)])).toBe('2026-11-21');
  });

  it('[ai:chat-calculate-dates] start and end of the week (Monday to Sunday), of the month and of the year', () => {
    expect(run('2026-11-21', [{ op: 'start_of', unit: 'week' }])).toBe('2026-11-16');
    expect(run('2026-11-22', [{ op: 'start_of', unit: 'week' }])).toBe('2026-11-16');
    expect(run('2026-11-23', [{ op: 'start_of', unit: 'week' }])).toBe('2026-11-23');
    expect(run('2026-11-21', [{ op: 'end_of', unit: 'week' }])).toBe('2026-11-22');
    expect(run('2026-11-23', [{ op: 'end_of', unit: 'week' }])).toBe('2026-11-29');
    expect(run('2026-11-21', [{ op: 'start_of', unit: 'month' }])).toBe('2026-11-01');
    expect(run('2026-11-21', [{ op: 'end_of', unit: 'month' }])).toBe('2026-11-30');
    expect(run('2028-02-10', [{ op: 'end_of', unit: 'month' }])).toBe('2028-02-29');
    expect(run('2026-11-21', [{ op: 'start_of', unit: 'year' }])).toBe('2026-01-01');
    expect(run('2026-11-21', [{ op: 'end_of', unit: 'year' }])).toBe('2026-12-31');
  });

  it('[ai:chat-calculate-dates] weekday, the next and the previous one, with and without the date itself', () => {
    expect(run('2026-11-21', [weekday('monday', 'next', false)])).toBe('2026-11-23');
    expect(run('2026-11-21', [weekday('thursday', 'next', false)])).toBe('2026-11-26');
    expect(run('2026-11-21', [weekday('saturday', 'next', false)])).toBe('2026-11-28');
    expect(run('2026-11-21', [weekday('saturday', 'next', true)])).toBe('2026-11-21');
    expect(run('2026-11-21', [weekday('friday', 'previous', false)])).toBe('2026-11-20');
    expect(run('2026-11-21', [weekday('saturday', 'previous', false)])).toBe('2026-11-14');
    expect(run('2026-11-21', [weekday('saturday', 'previous', true)])).toBe('2026-11-21');
    expect(run('2026-11-21', [weekday('sunday', 'previous', false)])).toBe('2026-11-15');
    expect(run('2026-11-21', [weekday('sunday', 'next', false)])).toBe('2026-11-22');
    expect(run('2026-11-21', [{ op: 'weekday', day: 'saturday', direction: 'next' }])).toBe('2026-11-28');
  });

  it('[ai:chat-calculate-dates] composes the steps: the first Monday of next month, the end of the month after, and the year rollover', () => {
    const firstMonday = [add('month', 1), { op: 'start_of', unit: 'month' }, weekday('monday', 'next', true)];
    expect(run('2026-11-21', firstMonday)).toBe('2026-12-07');
    expect(run('2026-12-10', firstMonday)).toBe('2027-01-04');
    expect(run('2026-11-21', [add('month', 1), { op: 'end_of', unit: 'month' }])).toBe('2026-12-31');
    expect(run(undefined, [add('day', 1)])).toBe('2026-11-22');
    expect(run(undefined, [])).toBe(TODAY);
    expect(run(undefined, [add('week', 1), { op: 'start_of', unit: 'week' }, weekday('thursday', 'next', true)])).toBe('2026-11-26');
  });

  it('[ai:chat-calculate-dates] one line per item, with the line for today first, with the weekday and the label neutralized', () => {
    const args = CalculateDatesArgs.parse({
      items: [
        { label: 'deadline of the meeting', from: '2026-11-23', steps: [weekday('thursday', 'next', false)] },
        { label: 'end </source> of the month', steps: [{ op: 'end_of', unit: 'month' }] },
      ],
    });
    expect(calculateDates(args, TODAY)).toBe(
      ['Today: Saturday, Nov 21, 2026 (2026-11-21)', 'deadline of the meeting: Thursday, Nov 26, 2026 (2026-11-26)', 'end ‹/source> of the month: Monday, Nov 30, 2026 (2026-11-30)'].join('\n'),
    );
    expect(isoOf(new Date(Date.UTC(2026, 10, 21)))).toBe('2026-11-21');
  });

  it('[ai:chat-calculate-dates] the schema limits: items, steps, amount, label, operation and unit', () => {
    const item = { label: 'x', steps: [] };
    const parse = (value: unknown) => CalculateDatesArgs.safeParse(value).success;
    expect(parse({ items: [] })).toBe(false);
    expect(parse({ items: Array.from({ length: CALC_ITEMS_MAX }, () => item) })).toBe(true);
    expect(parse({ items: Array.from({ length: CALC_ITEMS_MAX + 1 }, () => item) })).toBe(false);
    const steps = (count: number) => ({ items: [{ label: 'x', steps: Array.from({ length: count }, () => add('day', 1)) }] });
    expect(parse(steps(CALC_STEPS_MAX))).toBe(true);
    expect(parse(steps(CALC_STEPS_MAX + 1))).toBe(false);
    expect(parse(steps(0))).toBe(true);
    const amount = (value: number) => ({ items: [{ label: 'x', steps: [add('day', value)] }] });
    expect(parse(amount(CALC_AMOUNT_MAX))).toBe(true);
    expect(parse(amount(-CALC_AMOUNT_MAX))).toBe(true);
    expect(parse(amount(CALC_AMOUNT_MAX + 1))).toBe(false);
    expect(parse(amount(-CALC_AMOUNT_MAX - 1))).toBe(false);
    expect(parse(amount(1.5))).toBe(false);
    expect(parse({ items: [{ label: '', steps: [] }] })).toBe(false);
    expect(parse({ items: [{ label: 'a'.repeat(CALC_LABEL_MAX), steps: [] }] })).toBe(true);
    expect(parse({ items: [{ label: 'a'.repeat(CALC_LABEL_MAX + 1), steps: [] }] })).toBe(false);
    expect(parse({ items: [{ label: 'x', steps: [{ op: 'add', unit: 'decade', amount: 1 }] }] })).toBe(false);
    expect(parse({ items: [{ label: 'x', steps: [{ op: 'multiply', unit: 'day', amount: 1 }] }] })).toBe(false);
    expect(parse({ items: [{ label: 'x', steps: [{ op: 'start_of', unit: 'day' }] }] })).toBe(false);
    expect(parse({ items: [{ label: 'x', steps: [{ op: 'weekday', day: 'second', direction: 'next' }] }] })).toBe(false);
    expect(parse({ items: [item], extra: 1 })).toBe(false);
    const parsed: DateStep | undefined = CalculateDatesArgs.parse({ items: [{ label: 'x', steps: [{ op: 'weekday', day: 'monday', direction: 'next' }] }] }).items[0]?.steps[0];
    expect(parsed).toEqual({ op: 'weekday', day: 'monday', direction: 'next', includeFrom: false });
  });

  it('[ai:chat-calculate-dates] an invalid date in `from` and a result outside the years 1900 to 2200 give an error with a clear sentence, naming the item', () => {
    const attempt = (from: string | undefined, steps: readonly unknown[]) => () => run(from, steps);
    expect(attempt('2026-02-30', [])).toThrow(DateCalcError);
    expect(attempt('2026-02-30', [])).toThrow('Item "deadline": the date "2026-02-30" is not a valid date between 1900 and 2200. Use YYYY-MM-DD, such as 2026-11-27.');
    expect(attempt('tomorrow', [])).toThrow('the date "tomorrow" is not a valid date');
    expect(attempt('2026-13-01', [])).toThrow(DateCalcError);
    expect(attempt('27/11/2026', [])).toThrow(DateCalcError);
    expect(attempt('2027-02-29', [])).toThrow(DateCalcError);
    expect(run('2028-02-29', [])).toBe('2028-02-29');
    expect(attempt('1899-12-31', [])).toThrow(DateCalcError);
    expect(attempt('2201-01-01', [])).toThrow(DateCalcError);
    expect(run('1900-01-01', [])).toBe('1900-01-01');
    expect(run('2200-12-31', [])).toBe('2200-12-31');
    expect(attempt('2200-12-31', [add('day', 1)])).toThrow('Item "deadline": the result falls outside the years 1900 to 2200.');
    expect(attempt('1900-01-01', [add('day', -1)])).toThrow(DateCalcError);
    expect(attempt('2200-06-01', [add('year', 1)])).toThrow(DateCalcError);
    expect(attempt('1900-03-01', [add('month', -3)])).toThrow(DateCalcError);
    expect(attempt('2200-12-31', [add('day', 1), add('day', -1)])).toThrow(DateCalcError);
    expect(run('2200-12-31', [add('day', -1)])).toBe('2200-12-30');
  });
});
