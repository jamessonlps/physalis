import { forceLocale } from '@physalis/i18n/testing';
import { describe, expect, it } from 'vitest';

forceLocale('en');
const {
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
  formatRelativeTime,
  formatRelativeTimeLong,
  formatShortDate,
  formatTime,
  formatTimeLeft,
  formatUntil,
  formatWeekdayAndDate,
  formatWeekRange,
  parseEstimate,
  parseNumber,
  parseTypedDate,
  weekdayHeadings,
} = await import('./format.ts');
const { m } = await import('@physalis/i18n');

const at = (year: number, month: number, day: number, hour = 12, minute = 0) => new Date(year, month - 1, day, hour, minute).toISOString();
const NOW = at(2026, 10, 27, 14, 30);
const plain = (text: string) => text.replaceAll('\u202f', ' ');

describe('[i18n:format-en] the tables of the English guide', () => {
  it('[i18n:format-en] dates', () => {
    expect(formatDate('2026-10-27')).toBe('Oct 27, 2026');
    expect(formatShortDate('2026-10-27', '2026-10-27')).toBe('Today');
    expect(formatShortDate('2026-10-28', '2026-10-27')).toBe('Tomorrow');
    expect(formatShortDate('2026-10-26', '2026-10-27')).toBe('Yesterday');
    expect(formatShortDate('2026-11-05', '2026-10-27')).toBe('Nov 5');
    expect(formatShortDate('2027-01-05', '2026-10-27')).toBe('Jan 5, 2027');
    expect(formatLongDate('2026-10-27')).toBe('Tuesday, Oct 27, 2026');
    expect(formatInstantDate(at(2026, 10, 27))).toBe('Oct 27, 2026');
    expect(formatWeekdayAndDate('2026-11-02')).toBe('Mon, Nov 2');
    expect(formatMonthYear('2026-10-01')).toBe('October 2026');
    expect(weekdayHeadings().map((day) => day.short).join('')).toBe('SMTWTFS');
    expect(weekdayHeadings()[0]?.long).toBe('Sunday');
  });

  it('[i18n:format-en] the label of today in the calendar', () => {
    expect(m.format.dayIsToday({ date: formatDate('2026-10-27') })).toBe('Oct 27, 2026, today');
  });

  it('[i18n:format-en] times', () => {
    expect(plain(formatTime(at(2026, 10, 27, 14, 32)))).toBe('2:32 PM');
    expect(plain(formatDateTime(at(2026, 10, 27, 14, 32)))).toBe('Oct 27, 2026 at 2:32 PM');
    expect(plain(formatDateAndTime(at(2026, 10, 27, 14, 2)))).toBe('Oct 27, 2026, 2:02 PM');
  });

  it('[i18n:format-en] week ranges', () => {
    expect(formatWeekRange('2026-11-22', '2026-11-28')).toBe('Week of Nov 22–28, 2026');
    expect(formatWeekRange('2026-11-29', '2026-12-05')).toBe('Week of Nov 29 – Dec 5, 2026');
    expect(formatWeekRange('2026-12-27', '2027-01-02')).toBe('Week of Dec 27, 2026 – Jan 2, 2027');
  });

  it('[i18n:format-en] elapsed and remaining time', () => {
    expect(formatRelativeTime(NOW, NOW)).toBe('just now');
    expect(formatRelativeTime(at(2026, 10, 27, 14, 25), NOW)).toBe('5 min ago');
    expect(formatRelativeTime(at(2026, 10, 27, 12, 30), NOW)).toBe('2 h ago');
    expect(formatRelativeTime(at(2026, 10, 26, 14, 30), NOW)).toBe('yesterday');
    expect(formatRelativeTime(at(2026, 10, 24, 14, 30), NOW)).toBe('3 days ago');
    expect(formatRelativeTimeLong(at(2026, 10, 7, 14, 30), NOW)).toBe('20 days ago');
    expect(formatRelativeTimeLong(at(2026, 8, 27, 14, 30), NOW)).toBe('2 months ago');
    expect(formatTimeLeft(at(2026, 10, 27, 15, 12), NOW)).toBe('42 min');
    expect(formatTimeLeft(at(2026, 10, 27, 15, 35), NOW)).toBe('1 h 05 min');
    expect(formatLongTimeLeft(at(2026, 10, 28, 14, 30), NOW)).toBe('1 day');
    expect(formatLongTimeLeft(at(2026, 10, 30, 18, 30), NOW)).toBe('3 days 4 h');
    expect(formatLongTimeLeft(at(2027, 10, 26, 14, 30), NOW)).toBe('364 days');
  });

  it('[i18n:format-en] how long it is valid and when it expires', () => {
    expect(plain(formatUntil(at(2026, 10, 27, 14, 32), NOW))).toBe('until 2:32 PM');
    expect(plain(formatUntil(at(2027, 11, 23, 14, 32), NOW))).toBe('until Nov 23, 2027 at 2:32 PM');
    expect(plain(formatExpiry(at(2026, 10, 27, 15, 12), NOW))).toBe('Expires in 42 min, at 3:12 PM');
    expect(plain(formatExpiry(at(2027, 10, 26, 14, 32), NOW))).toBe('Expires in 364 days, on Oct 26, 2027 at 2:32 PM');
  });

  it('[i18n:format-en] numbers, estimates, lists and order', () => {
    expect(formatInteger(1284)).toBe('1,284');
    expect(formatNumber(1.5)).toBe('1.5');
    expect(formatFixedNumber(5, 2)).toBe('5.00');
    expect(formatEstimate(45)).toBe('45 min');
    expect(formatEstimate(120)).toBe('2 h');
    expect(formatEstimate(90)).toBe('1 h 30 min');
    expect(formatList(['status', 'priority', 'due date'])).toBe('status, priority, and due date');
    expect(['b', 'a'].sort(compareText)).toEqual(['a', 'b']);
  });

  it('[i18n:format-en] estimates typed by hand', () => {
    for (const [typed, minutes] of [['2h', 120], ['1h30', 90], ['1.5h', 90], ['45m', 45], ['45 min', 45], ['90', 90], ['2 hours', 120], ['1 hour 30 minutes', 90], ['45 minutes', 45]] as const) {
      expect(parseEstimate(typed)).toBe(minutes);
    }
    expect(parseEstimate('1,5h')).toBeNull();
  });
});

describe('[i18n:typed-date] dates typed in English', () => {
  const today = '2026-10-27';

  it('[i18n:typed-date] month comes before day, in every written format', () => {
    for (const typed of ['03/04', '03-04', '3.4', '0304']) expect(parseTypedDate(typed, today)).toBe('2026-03-04');
    for (const typed of ['10/27/2026', '10/27/26', '10/27', '10-27', '1027', '10272026', 'Oct 27, 2026', 'Oct 27', 'oct 27 2026', '2026-10-27']) {
      expect(parseTypedDate(typed, today)).toBe('2026-10-27');
    }
    expect(parseTypedDate('Today', today)).toBe(today);
    expect(parseTypedDate('tomorrow', today)).toBe('2026-10-28');
    expect(parseTypedDate('yesterday', today)).toBe('2026-10-26');
  });

  it('[i18n:typed-date] what does not exist or is in Portuguese is not understood', () => {
    for (const typed of ['', '27/10', '02/30', '2/29/2027', 'Feb 30', 'Out 27', 'hoje', 'soon 5']) expect(parseTypedDate(typed, today)).toBeNull();
  });

  it('[i18n:typed-date] what the screen shows reads back to the same day', () => {
    for (let month = 0; month < 12; month += 1) {
      const iso = `2027-${String(month + 1).padStart(2, '0')}-09`;
      expect(parseTypedDate(formatDate(iso), today)).toBe(iso);
    }
    expect(parseTypedDate(formatShortDate('2026-11-05', today), today)).toBe('2026-11-05');
  });
});

describe('[i18n:typed-number] numbers typed in English', () => {
  it('[i18n:typed-number] the period is the decimal and the comma separates thousands', () => {
    expect(parseNumber('1,284.5')).toBe(1284.5);
    expect(parseNumber('1,284')).toBe(1284);
    expect(parseNumber('-1,284,000')).toBe(-1284000);
    expect(parseNumber('12.5')).toBe(12.5);
  });

  it('[i18n:typed-number] what the screen shows reads back to the same value', () => {
    for (const value of [0, -5, 12.5, 1284.5, 1284000.25]) expect(parseNumber(formatNumber(value))).toBe(value);
    for (const minutes of [1, 45, 60, 90, 1505]) expect(parseEstimate(formatEstimate(minutes))).toBe(minutes);
  });

  it('[i18n:typed-number] a text that is not a number is not understood', () => {
    for (const typed of ['', 'abc', '12,5', '1.284,5', '1.2.3']) expect(parseNumber(typed)).toBeNull();
  });
});
