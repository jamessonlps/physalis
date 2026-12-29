import { forceLocale } from '@physalis/i18n/testing';
import { describe, expect, it } from 'vitest';

forceLocale('pt-BR');

const {
  addDays,
  dueTone,
  formatDate,
  formatEstimate,
  formatExpiry,
  formatList,
  formatLongTimeLeft,
  formatNumber,
  formatRelativeTime,
  formatRelativeTimeLong,
  formatShortDate,
  formatUntil,
  formatWeekRange,
  initialsOf,
  nextMonday,
  parseTypedDate,
  parseEstimate,
  parseNumber,
  weekStartOf,
} = await import('./format.ts');

describe('Brazilian formatting', () => {
  it('formats dates as dd/mm/yyyy', () => {
    expect(formatDate('2026-10-27')).toBe('27/10/2026');
  });

  it('uses relative names close to today', () => {
    expect(formatShortDate('2026-10-27', '2026-10-27')).toBe('Hoje');
    expect(formatShortDate('2026-10-28', '2026-10-27')).toBe('Amanhã');
    expect(formatShortDate('2026-10-26', '2026-10-27')).toBe('Ontem');
    expect(formatShortDate('2026-11-05', '2026-10-27')).toBe('05/11');
    expect(formatShortDate('2027-01-05', '2026-10-27')).toBe('05/01/2027');
  });

  it('adds days across the month boundary', () => {
    expect(addDays('2026-10-30', 3)).toBe('2026-11-02');
  });

  it('classifies the due date', () => {
    expect(dueTone('2026-10-20', '2026-10-27')).toBe('overdue');
    expect(dueTone('2026-10-27', '2026-10-27')).toBe('today');
    expect(dueTone('2026-10-29', '2026-10-27')).toBe('soon');
    expect(dueTone('2026-10-20', '2026-10-27', true)).toBe('later');
  });
});

describe('estimates', () => {
  it('reads formats typed by hand', () => {
    expect(parseEstimate('2h')).toBe(120);
    expect(parseEstimate('1h30')).toBe(90);
    expect(parseEstimate('1,5 h')).toBe(90);
    expect(parseEstimate('45m')).toBe(45);
    expect(parseEstimate('90')).toBe(90);
    expect(parseEstimate('abc')).toBeNull();
    expect(parseEstimate('0')).toBeNull();
  });

  it('formats hours and minutes', () => {
    expect(formatEstimate(45)).toBe('45 min');
    expect(formatEstimate(120)).toBe('2 h');
    expect(formatEstimate(90)).toBe('1 h 30');
  });
});

describe('initials', () => {
  it('uses the first and the last word', () => {
    expect(initialsOf('John Doe')).toBe('JD');
    expect(initialsOf('Claude Code')).toBe('CC');
    expect(initialsOf('Codex')).toBe('CO');
  });
});

describe('lists', () => {
  it('joins with a comma and "e"', () => {
    expect(formatList(['o status'])).toBe('o status');
    expect(formatList(['o status', 'a descrição'])).toBe('o status e a descrição');
    expect(formatList(['a', 'b', 'c'])).toBe('a, b e c');
  });
});

describe('[i18n:typed-date] dates typed in the Brazilian format', () => {
  const today = '2026-10-27';

  it('understands day, month and year with and without a separator', () => {
    expect(parseTypedDate('30/10/2026', today)).toBe('2026-10-30');
    expect(parseTypedDate('5/1/27', today)).toBe('2027-01-05');
    expect(parseTypedDate('02/11', today)).toBe('2026-11-02');
    expect(parseTypedDate('0211', today)).toBe('2026-11-02');
    expect(parseTypedDate('hoje', today)).toBe(today);
    expect(parseTypedDate('amanhã', today)).toBe('2026-10-28');
  });

  it('rejects dates that do not exist', () => {
    expect(parseTypedDate('31/02/2026', today)).toBeNull();
    expect(parseTypedDate('uma data', today)).toBeNull();
  });

  it('finds the next Monday', () => {
    expect(nextMonday('2026-10-27')).toBe('2026-11-02');
    expect(nextMonday('2026-11-02')).toBe('2026-11-09');
  });
});

describe('numbers in the Brazilian way', () => {
  it('reads and formats decimals with a comma and thousands with a period', () => {
    expect(parseNumber('1.284,5')).toBe(1284.5);
    expect(parseNumber('12,5')).toBe(12.5);
    expect(parseNumber('1.284')).toBe(1284);
    expect(parseNumber('8')).toBe(8);
    expect(parseNumber('abc')).toBeNull();
    expect(parseNumber('')).toBeNull();
    expect(formatNumber(1284.5)).toBe('1.284,5');
  });
});

describe('[ui:long-relative-time] elapsed time, in days and months', () => {
  const NOW = '2026-11-19T12:00:00.000Z';
  const ago = (ms: number) => new Date(new Date(NOW).getTime() - ms).toISOString();
  const DAY = 86_400_000;

  it('[ui:long-relative-time] up to 6 days is the same as formatRelativeTime', () => {
    for (const ms of [20_000, 5 * 60_000, 2 * 3_600_000, DAY, 3 * DAY, 6 * DAY]) {
      expect(formatRelativeTimeLong(ago(ms), NOW)).toBe(formatRelativeTime(ago(ms), NOW));
    }
    expect(formatRelativeTimeLong(ago(6 * DAY), NOW)).toBe('há 6 dias');
    expect(formatRelativeTimeLong(ago(DAY), NOW)).toBe('ontem');
  });

  it('[ui:long-relative-time] from 7 to 59 days says "há N dias", instead of the full date of formatRelativeTime', () => {
    expect(formatRelativeTime(ago(20 * DAY), NOW)).toMatch(/\d{2}\/\d{2}\/\d{4}/);
    expect(formatRelativeTimeLong(ago(7 * DAY), NOW)).toBe('há 7 dias');
    expect(formatRelativeTimeLong(ago(20 * DAY), NOW)).toBe('há 20 dias');
    expect(formatRelativeTimeLong(ago(59 * DAY), NOW)).toBe('há 59 dias');
  });

  it('[ui:long-relative-time] from 60 days on says "há N meses", with the whole days divided by 30', () => {
    expect(formatRelativeTimeLong(ago(60 * DAY), NOW)).toBe('há 2 meses');
    expect(formatRelativeTimeLong(ago(89 * DAY), NOW)).toBe('há 2 meses');
    expect(formatRelativeTimeLong(ago(90 * DAY), NOW)).toBe('há 3 meses');
    expect(formatRelativeTimeLong(ago(365 * DAY), NOW)).toBe('há 12 meses');
  });

  it('[ui:long-relative-time] a future instant is "agora", as in formatRelativeTime', () => {
    expect(formatRelativeTimeLong(ago(-3 * DAY), NOW)).toBe('agora');
    expect(formatRelativeTimeLong(ago(-3 * DAY), NOW)).toBe(formatRelativeTime(ago(-3 * DAY), NOW));
  });
});

describe('[ui:my-work-week] the week of "Meu trabalho"', () => {
  it('the week starts on the Sunday of the date, Sunday included, across month and year', () => {
    expect(weekStartOf('2026-11-11')).toBe('2026-11-08');
    expect(weekStartOf('2026-11-08')).toBe('2026-11-08');
    expect(weekStartOf('2026-11-14')).toBe('2026-11-08');
    expect(weekStartOf('2026-12-01')).toBe('2026-11-29');
    expect(weekStartOf('2027-01-01')).toBe('2026-12-27');
  });

  it('writes the year once when the week is in one year, and in both dates when it crosses the year', () => {
    expect(formatWeekRange('2026-11-22', '2026-11-28')).toBe('Semana de 22/11 a 28/11/2026');
    expect(formatWeekRange('2026-11-29', '2026-12-05')).toBe('Semana de 29/11 a 05/12/2026');
    expect(formatWeekRange('2026-12-27', '2027-01-02')).toBe('Semana de 27/12/2026 a 02/01/2027');
  });
});

describe('[ui:session-unlimited] long deadlines of the agent sessions', () => {
  const at = (year: number, month: number, day: number, hour: number, minute: number) => new Date(year, month - 1, day, hour, minute).toISOString();
  const NOW = at(2026, 11, 23, 14, 30);

  it('[ui:session-unlimited] the time left: up to 24 h as before; after that in days, with the hours left over', () => {
    expect(formatLongTimeLeft(at(2026, 11, 23, 15, 35), NOW)).toBe('1 h 05');
    expect(formatLongTimeLeft(at(2026, 11, 24, 14, 29), NOW)).toBe('23 h 59');
    expect(formatLongTimeLeft(at(2026, 11, 24, 14, 30), NOW)).toBe('1 dia');
    expect(formatLongTimeLeft(at(2026, 11, 26, 18, 30), NOW)).toBe('3 dias 4 h');
    expect(formatLongTimeLeft(at(2027, 11, 23, 14, 30), NOW)).toBe('365 dias');
  });

  it('[ui:session-unlimited] how long it is valid: only the hour if it ends today; on another day, the full date and the hour', () => {
    expect(formatUntil(at(2026, 11, 23, 15, 12), NOW)).toBe('até as 15:12');
    expect(formatUntil(at(2026, 11, 24, 0, 5), NOW)).toBe('até 24/11/2026 às 00:05');
    expect(formatUntil(at(2027, 11, 23, 14, 30), NOW)).toBe('até 23/11/2027 às 14:30');
  });

  it('[ui:session-unlimited] the expiry phrase brings the date when the end is not today, even within 24 h', () => {
    expect(formatExpiry(at(2026, 11, 23, 15, 12), NOW)).toBe('Expira em 42 min, às 15:12');
    expect(formatExpiry(at(2026, 11, 24, 2, 30), NOW)).toBe('Expira em 12 h, em 24/11/2026 às 02:30');
    expect(formatExpiry(at(2027, 11, 23, 14, 30), NOW)).toBe('Expira em 365 dias, em 23/11/2027 às 14:30');
  });
});
