import { forceLocale } from '@physalis/i18n/testing';
import { describe, expect, it } from 'vitest';

forceLocale('pt-BR');

const { m } = await import('@physalis/i18n');
const {
  compareNames,
  compareText,
  formatDate,
  formatDateAndTime,
  formatDateTime,
  formatEstimate,
  formatExpiry,
  formatFixedNumber,
  formatInstantDate,
  formatInteger,
  formatList,
  formatLongDate,
  formatLongTimeLeft,
  formatMonthYear,
  formatNumber,
  formatPreciseNumber,
  formatRelativeTime,
  formatRelativeTimeLong,
  formatShortDate,
  formatTime,
  formatTimeLeft,
  formatUntil,
  formatWeekdayAndDate,
  formatWeekRange,
  isSameDay,
  lowerCase,
  lowerFirst,
  parseEstimate,
  parseNumber,
  parseTypedDate,
  upperCase,
  weekdayHeadings,
} = await import('./format.ts');

const at = (year: number, month: number, day: number, hour = 12, minute = 0) => new Date(year, month - 1, day, hour, minute).toISOString();
const NOW = at(2026, 10, 27, 14, 30);

describe('[i18n:format-pt-br] the outputs in Portuguese', () => {
  it('[i18n:format-pt-br] dates and times', () => {
    expect(formatDate('2026-10-27')).toBe('27/10/2026');
    expect(formatShortDate('2026-10-27', '2026-10-27')).toBe('Hoje');
    expect(formatShortDate('2026-10-28', '2026-10-27')).toBe('Amanhã');
    expect(formatShortDate('2026-10-26', '2026-10-27')).toBe('Ontem');
    expect(formatShortDate('2026-11-05', '2026-10-27')).toBe('05/11');
    expect(formatShortDate('2027-01-05', '2026-10-27')).toBe('05/01/2027');
    expect(formatLongDate('2026-10-27')).toBe('terça-feira, 27/10/2026');
    expect(formatTime(at(2026, 10, 27, 14, 32))).toBe('14:32');
    expect(formatTime(at(2026, 10, 27, 2, 5))).toBe('02:05');
    expect(formatDateTime(at(2026, 10, 27, 14, 32))).toBe('27/10/2026 às 14:32');
    expect(formatDateAndTime(at(2026, 10, 27, 14, 2))).toBe('27/10/2026, 14:02');
    expect(formatInstantDate(at(2026, 10, 27, 23, 59))).toBe('27/10/2026');
    expect(formatWeekdayAndDate('2026-11-02')).toBe('seg. 02/11');
    expect(formatMonthYear('2026-10-01')).toBe('outubro de 2026');
    expect(formatWeekRange('2026-11-22', '2026-11-28')).toBe('Semana de 22/11 a 28/11/2026');
    expect(formatWeekRange('2026-11-29', '2026-12-05')).toBe('Semana de 29/11 a 05/12/2026');
    expect(formatWeekRange('2026-12-27', '2027-01-02')).toBe('Semana de 27/12/2026 a 02/01/2027');
  });

  it('[i18n:format-pt-br] elapsed and remaining time', () => {
    expect(formatRelativeTime(at(2026, 10, 27, 14, 30), NOW)).toBe('agora');
    expect(formatRelativeTime(at(2026, 10, 27, 14, 25), NOW)).toBe('há 5 min');
    expect(formatRelativeTime(at(2026, 10, 27, 12, 30), NOW)).toBe('há 2 h');
    expect(formatRelativeTime(at(2026, 10, 26, 14, 30), NOW)).toBe('ontem');
    expect(formatRelativeTime(at(2026, 10, 24, 14, 30), NOW)).toBe('há 3 dias');
    expect(formatRelativeTime(at(2026, 10, 7, 14, 30), NOW)).toBe('07/10/2026');
    expect(formatRelativeTimeLong(at(2026, 10, 7, 14, 30), NOW)).toBe('há 20 dias');
    expect(formatRelativeTimeLong(at(2026, 8, 27, 14, 30), NOW)).toBe('há 2 meses');
    expect(formatTimeLeft(at(2026, 10, 27, 15, 12), NOW)).toBe('42 min');
    expect(formatTimeLeft(at(2026, 10, 27, 16, 30), NOW)).toBe('2 h');
    expect(formatTimeLeft(at(2026, 10, 27, 15, 35), NOW)).toBe('1 h 05');
    expect(formatLongTimeLeft(at(2026, 10, 28, 14, 30), NOW)).toBe('1 dia');
    expect(formatLongTimeLeft(at(2026, 10, 30, 18, 30), NOW)).toBe('3 dias 4 h');
    expect(formatUntil(at(2026, 10, 27, 15, 12), NOW)).toBe('até as 15:12');
    expect(formatUntil(at(2027, 11, 23, 14, 32), NOW)).toBe('até 23/11/2027 às 14:32');
    expect(formatExpiry(at(2026, 10, 27, 15, 12), NOW)).toBe('Expira em 42 min, às 15:12');
    expect(formatExpiry(at(2026, 10, 30, 14, 30), NOW)).toBe('Expira em 3 dias, em 30/10/2026 às 14:30');
  });

  it('[i18n:format-pt-br] the label of today in the calendar', () => {
    expect(m.format.dayIsToday({ date: formatDate('2026-10-27') })).toBe('27/10/2026, hoje');
  });

  it('[i18n:format-pt-br] the same day is the same calendar day, not the same moment', () => {
    expect(isSameDay(at(2026, 10, 27, 0, 0), at(2026, 10, 27, 23, 59))).toBe(true);
    expect(isSameDay(at(2026, 10, 27, 23, 59), at(2026, 10, 28, 0, 0))).toBe(false);
    expect(isSameDay(at(2026, 10, 27), at(2027, 10, 27))).toBe(false);
  });

  it('[i18n:format-pt-br] numbers, estimates, lists, case and order', () => {
    expect(formatInteger(1284)).toBe('1.284');
    expect(formatNumber(1284.5)).toBe('1.284,5');
    expect(formatPreciseNumber(1284.125)).toBe('1.284,125');
    expect(formatFixedNumber(5, 2)).toBe('5,00');
    expect(formatFixedNumber(0.0007, 4)).toBe('0,0007');
    expect(formatEstimate(45)).toBe('45 min');
    expect(formatEstimate(120)).toBe('2 h');
    expect(formatEstimate(90)).toBe('1 h 30');
    expect(formatList(['a', 'b', 'c'])).toBe('a, b e c');
    expect(lowerCase('ÁGUA')).toBe('água');
    expect(upperCase('éa')).toBe('ÉA');
    expect(lowerFirst('Lembrete: No dia')).toBe('lembrete: No dia');
    expect(['b', 'á', 'a'].sort(compareText)).toEqual(['a', 'á', 'b']);
    expect(compareNames('Álvaro', 'alvaro')).toBe(0);
    expect(compareText('Álvaro', 'alvaro')).not.toBe(0);
    expect(weekdayHeadings().map((day) => day.short).join('')).toBe('DSTQQSS');
    expect(weekdayHeadings()[0]?.long).toBe('domingo');
    expect(weekdayHeadings()[6]?.long).toBe('sábado');
  });
});

describe('[i18n:typed-date] dates typed in Portuguese', () => {
  const today = '2026-10-27';

  it('[i18n:typed-date] day comes before month, in every written format', () => {
    for (const typed of ['03/04', '03-04', '3.4', '3 4', '0304']) expect(parseTypedDate(typed, today)).toBe('2026-04-03');
    expect(parseTypedDate('27/10/26', today)).toBe('2026-10-27');
    expect(parseTypedDate('27102026', today)).toBe('2026-10-27');
    expect(parseTypedDate('2027-03-04', today)).toBe('2027-03-04');
    expect(parseTypedDate(' HOJE ', today)).toBe(today);
    expect(parseTypedDate('amanha', today)).toBe('2026-10-28');
    expect(parseTypedDate('ontem', today)).toBe('2026-10-26');
  });

  it('[i18n:typed-date] what does not exist or is in English is not understood', () => {
    for (const typed of ['', '31/02', '29/02/2027', '10/27', '2026-13-01', '2026-02-30', 'today', 'Oct 27, 2026']) {
      expect(parseTypedDate(typed, today)).toBeNull();
    }
  });

  it('[i18n:typed-date] what the screen shows reads back to the same day', () => {
    for (const iso of ['2026-01-05', '2026-10-27', '2028-02-29']) expect(parseTypedDate(formatDate(iso), today)).toBe(iso);
  });
});

describe('[i18n:typed-number] numbers typed in Portuguese', () => {
  it('[i18n:typed-number] the comma is the decimal and the period separates thousands', () => {
    expect(parseNumber('1.284,5')).toBe(1284.5);
    expect(parseNumber('-1.284.000')).toBe(-1284000);
    expect(parseNumber('12.5')).toBe(12.5);
  });

  it('[i18n:typed-number] what the screen shows reads back to the same value', () => {
    for (const value of [0, -5, 12.5, 1284.5, 1284000.25]) expect(parseNumber(formatNumber(value))).toBe(value);
    for (const minutes of [1, 45, 60, 90, 1505]) expect(parseEstimate(formatEstimate(minutes))).toBe(minutes);
  });

  it('[i18n:typed-number] a text that is not a number is not understood', () => {
    for (const typed of ['', 'abc', '1,2,3', '1,284.5', '1.2.3']) expect(parseNumber(typed)).toBeNull();
  });
});
