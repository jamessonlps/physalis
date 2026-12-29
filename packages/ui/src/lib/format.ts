import { locale, LOCALES, m } from '@physalis/i18n';

const TAG = LOCALES[locale].intl;

const NUMERIC_DATES = locale === 'pt-BR';

const MS_PER_DAY = 86_400_000;

export function parseIsoDate(iso: string): Date {
  const [year = 1970, month = 1, day = 1] = iso.split('-').map(Number);
  return new Date(year, month - 1, day);
}

export function toIsoDate(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${String(date.getFullYear())}-${month}-${day}`;
}

export function addDays(iso: string, days: number): string {
  const date = parseIsoDate(iso);
  date.setDate(date.getDate() + days);
  return toIsoDate(date);
}

export function daysBetween(fromIso: string, toIso: string): number {
  return Math.round((parseIsoDate(toIso).getTime() - parseIsoDate(fromIso).getTime()) / MS_PER_DAY);
}

const monthStyle = NUMERIC_DATES ? '2-digit' : 'short';
const dayStyle = NUMERIC_DATES ? '2-digit' : 'numeric';
const fullDate = new Intl.DateTimeFormat(TAG, { day: dayStyle, month: monthStyle, year: 'numeric' });
const shortDate = new Intl.DateTimeFormat(TAG, { day: dayStyle, month: monthStyle });
const weekday = new Intl.DateTimeFormat(TAG, { weekday: 'long' });
const time = new Intl.DateTimeFormat(TAG, { hour: NUMERIC_DATES ? '2-digit' : 'numeric', minute: '2-digit' });

export function formatDate(iso: string): string {
  return fullDate.format(parseIsoDate(iso));
}

export function formatShortDate(iso: string, today: string): string {
  const diff = daysBetween(today, iso);
  if (diff === 0) return m.format.today;
  if (diff === 1) return m.format.tomorrow;
  if (diff === -1) return m.format.yesterday;
  const date = parseIsoDate(iso);
  return date.getFullYear() === parseIsoDate(today).getFullYear()
    ? shortDate.format(date)
    : fullDate.format(date);
}

export function weekStartOf(iso: string): string {
  return addDays(iso, -parseIsoDate(iso).getDay());
}

export function formatWeekRange(startIso: string, endIso: string): string {
  const startDate = parseIsoDate(startIso);
  const endDate = parseIsoDate(endIso);
  const sameYear = startDate.getFullYear() === endDate.getFullYear();
  const start = sameYear ? shortDate.format(startDate) : formatDate(startIso);
  const end = formatDate(endIso);
  if (!sameYear || startDate.getMonth() !== endDate.getMonth()) return m.format.weekRange({ start, end });
  return m.format.weekRangeInMonth({ start, end, endDay: String(endDate.getDate()), year: String(endDate.getFullYear()) });
}

export function formatLongDate(iso: string): string {
  return `${weekday.format(parseIsoDate(iso))}, ${formatDate(iso)}`;
}

export function formatDateTime(isoDateTime: string): string {
  const date = new Date(isoDateTime);
  return m.format.dateTime({ date: fullDate.format(date), time: time.format(date) });
}

export function formatInstantDate(isoDateTime: string): string {
  return fullDate.format(new Date(isoDateTime));
}

export function formatDateAndTime(isoDateTime: string): string {
  const date = new Date(isoDateTime);
  return `${fullDate.format(date)}, ${time.format(date)}`;
}

export function formatTime(isoDateTime: string): string {
  return time.format(new Date(isoDateTime));
}

export function formatRelativeTime(isoDateTime: string, nowIso: string): string {
  const diffMs = new Date(nowIso).getTime() - new Date(isoDateTime).getTime();
  const minutes = Math.round(diffMs / 60_000);
  if (minutes < 1) return m.format.justNow;
  if (minutes < 60) return m.format.minutesAgo({ count: String(minutes) });
  const hours = Math.round(minutes / 60);
  if (hours < 24) return m.format.hoursAgo({ count: String(hours) });
  const days = Math.round(hours / 24);
  if (days === 1) return m.format.dayAgo;
  if (days < 7) return m.format.daysAgo({ count: days });
  return fullDate.format(new Date(isoDateTime));
}

export function formatRelativeTimeLong(isoDateTime: string, nowIso: string): string {
  const diffMs = new Date(nowIso).getTime() - new Date(isoDateTime).getTime();
  const days = Math.round(Math.round(Math.round(diffMs / 60_000) / 60) / 24);
  if (days < 7) return formatRelativeTime(isoDateTime, nowIso);
  if (days < 60) return m.format.daysAgo({ count: days });
  return m.format.monthsAgo({ count: Math.floor(days / 30) });
}

function formatDuration(minutes: number): string {
  if (minutes < 60) return m.format.minutes({ minutes: String(minutes) });
  const hours = String(Math.floor(minutes / 60));
  const rest = minutes % 60;
  return rest === 0 ? m.format.hours({ hours }) : m.format.hoursAndMinutes({ hours, minutes: String(rest).padStart(2, '0') });
}

export function formatTimeLeft(isoDateTime: string, nowIso: string): string {
  return formatDuration(Math.max(0, Math.round((new Date(isoDateTime).getTime() - new Date(nowIso).getTime()) / 60_000)));
}

export function formatLongTimeLeft(isoDateTime: string, nowIso: string): string {
  const minutes = Math.max(0, Math.round((new Date(isoDateTime).getTime() - new Date(nowIso).getTime()) / 60_000));
  if (minutes < 24 * 60) return formatTimeLeft(isoDateTime, nowIso);
  const days = m.format.days({ count: Math.floor(minutes / (24 * 60)) });
  const hours = Math.floor((minutes % (24 * 60)) / 60);
  return hours === 0 ? days : m.format.daysAndHours({ days, hours: String(hours) });
}

export function isSameDay(isoA: string, isoB: string): boolean {
  return toIsoDate(new Date(isoA)) === toIsoDate(new Date(isoB));
}

export function formatUntil(isoDateTime: string, nowIso: string): string {
  return isSameDay(isoDateTime, nowIso)
    ? m.format.untilTime({ time: formatTime(isoDateTime) })
    : m.format.untilDateTime({ dateTime: formatDateTime(isoDateTime) });
}

export function formatExpiry(isoDateTime: string, nowIso: string): string {
  const left = formatLongTimeLeft(isoDateTime, nowIso);
  return isSameDay(isoDateTime, nowIso)
    ? m.format.expiresAt({ left, time: formatTime(isoDateTime) })
    : m.format.expiresOn({ left, dateTime: formatDateTime(isoDateTime) });
}

export type DueTone = 'overdue' | 'today' | 'soon' | 'later';

export function dueTone(dueIso: string, today: string, closed = false): DueTone {
  const diff = daysBetween(today, dueIso);
  if (closed) return 'later';
  if (diff < 0) return 'overdue';
  if (diff === 0) return 'today';
  if (diff <= 3) return 'soon';
  return 'later';
}

export function formatEstimate(minutes: number): string {
  return formatDuration(minutes);
}

const numberParts = new Intl.NumberFormat(TAG).formatToParts(1234.5);
const GROUP = numberParts.find((part) => part.type === 'group')?.value ?? ',';
const DECIMAL = numberParts.find((part) => part.type === 'decimal')?.value ?? '.';

export function parseEstimate(text: string): number | null {
  const typed = text.trim().toLowerCase();
  const value = DECIMAL === ',' ? typed.replace(',', '.') : typed;
  if (value === '') return null;
  const hoursAndMinutes = /^(\d+(?:\.\d+)?)\s*h(?:oras?|ours?)?\s*(\d+)?\s*(?:m|min|minutes?)?$/.exec(value);
  if (hoursAndMinutes) {
    const hours = Number(hoursAndMinutes[1]);
    const minutes = hoursAndMinutes[2] === undefined ? 0 : Number(hoursAndMinutes[2]);
    const total = Math.round(hours * 60 + minutes);
    return total > 0 ? total : null;
  }
  const onlyMinutes = /^(\d+)\s*(?:m|min|minutos?|minutes?)?$/.exec(value);
  if (onlyMinutes) {
    const total = Number(onlyMinutes[1]);
    return total > 0 ? total : null;
  }
  return null;
}

export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter((word) => word !== '');
  const first = words[0] ?? '';
  const last = words.length > 1 ? (words[words.length - 1] ?? '') : '';
  const letters = last === '' ? first.slice(0, 2) : `${first.charAt(0)}${last.charAt(0)}`;
  return letters.toUpperCase();
}

const listFormat = new Intl.ListFormat(TAG, { style: 'long', type: 'conjunction' });

export function formatList(items: string[]): string {
  return listFormat.format(items);
}

export function plural(count: number, singular: string, pluralForm: string): string {
  return `${String(count)} ${count === 1 ? singular : pluralForm}`;
}

function isValidDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1) return false;
  return day <= new Date(year, month, 0).getDate();
}

const numericParts = new Intl.DateTimeFormat(TAG, { day: '2-digit', month: '2-digit' }).formatToParts(new Date(2000, 0, 2));
const MONTH_FIRST =
  numericParts.findIndex((part) => part.type === 'month') < numericParts.findIndex((part) => part.type === 'day');

const monthName = new Intl.DateTimeFormat(TAG, { month: 'short' });
const MONTH_NAMES = NUMERIC_DATES
  ? []
  : Array.from({ length: 12 }, (_, month) => monthName.format(new Date(2000, month, 1)).toLowerCase());

interface DateParts {
  year: string | undefined;
  month: number;
  day: number;
}

function namedMonthParts(value: string): DateParts | null {
  const match = /^(\p{L}+)\.?\s+(\d{1,2})(?:(?:\s*,\s*|\s+)(\d{2}|\d{4}))?$/u.exec(value);
  if (!match) return null;
  const month = MONTH_NAMES.indexOf(match[1] ?? '') + 1;
  return month === 0 ? null : { year: match[3], month, day: Number(match[2]) };
}

function numberParsedParts(value: string): DateParts | null {
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (iso) return { year: iso[1], month: Number(iso[2]), day: Number(iso[3]) };
  const separated = /^(\d{1,2})[/.\-\s](\d{1,2})(?:[/.\-\s](\d{2}|\d{4}))?$/.exec(value);
  const compact = /^(\d{2})(\d{2})(\d{2}|\d{4})?$/.exec(value);
  const match = separated ?? compact;
  if (!match) return null;
  const first = Number(match[1]);
  const second = Number(match[2]);
  return { year: match[3], month: MONTH_FIRST ? first : second, day: MONTH_FIRST ? second : first };
}

function isWord(value: string, word: string): boolean {
  const lower = word.toLowerCase();
  return value === lower || value === lower.normalize('NFD').replace(/\p{M}/gu, '');
}

export function parseTypedDate(text: string, today: string): string | null {
  const value = text.trim().toLowerCase();
  if (value === '') return null;
  if (isWord(value, m.format.today)) return today;
  if (isWord(value, m.format.tomorrow)) return addDays(today, 1);
  if (isWord(value, m.format.yesterday)) return addDays(today, -1);
  const parts = numberParsedParts(value) ?? namedMonthParts(value);
  if (!parts) return null;
  const { month, day, year: yearText } = parts;
  const year =
    yearText === undefined
      ? parseIsoDate(today).getFullYear()
      : yearText.length === 2
        ? 2000 + Number(yearText)
        : Number(yearText);
  if (!isValidDate(year, month, day)) return null;
  return toIsoDate(new Date(year, month - 1, day));
}

const weekdayShort = new Intl.DateTimeFormat(TAG, { weekday: 'short' });

export function formatWeekdayAndDate(iso: string): string {
  const date = parseIsoDate(iso);
  return m.format.weekdayAndDate({ weekday: weekdayShort.format(date), date: shortDate.format(date) });
}

const weekdayNarrow = new Intl.DateTimeFormat(TAG, { weekday: 'narrow' });

export function weekdayHeadings(): { short: string; long: string }[] {
  return Array.from({ length: 7 }, (_, index) => {
    const date = new Date(2023, 0, 1 + index);
    return { short: weekdayNarrow.format(date), long: weekday.format(date) };
  });
}

export function nextMonday(today: string): string {
  const weekdayIndex = parseIsoDate(today).getDay();
  const days = ((8 - weekdayIndex) % 7) || 7;
  return addDays(today, days);
}

const monthYear = new Intl.DateTimeFormat(TAG, { month: 'long', year: 'numeric' });

export function formatMonthYear(iso: string): string {
  return monthYear.format(parseIsoDate(iso));
}

const integer = new Intl.NumberFormat(TAG, { maximumFractionDigits: 0 });

export function formatInteger(value: number): string {
  return integer.format(value);
}

const decimal = new Intl.NumberFormat(TAG, { maximumFractionDigits: 2 });

export function formatNumber(value: number): string {
  return decimal.format(value);
}

const precise = new Intl.NumberFormat(TAG);

export function formatPreciseNumber(value: number): string {
  return precise.format(value);
}

export function formatFixedNumber(value: number, digits: number): string {
  return new Intl.NumberFormat(TAG, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);
}

export function lowerCase(text: string): string {
  return text.toLocaleLowerCase(TAG);
}

export function upperCase(text: string): string {
  return text.toLocaleUpperCase(TAG);
}

export function lowerFirst(text: string): string {
  return lowerCase(text.charAt(0)) + text.slice(1);
}

const textOrder = new Intl.Collator(TAG);
const nameOrder = new Intl.Collator(TAG, { sensitivity: 'base' });

export function compareText(a: string, b: string): number {
  return textOrder.compare(a, b);
}

export function compareNames(a: string, b: string): number {
  return nameOrder.compare(a, b);
}

export function parseNumber(text: string): number | null {
  const value = text.trim().replace(/\s+/g, '');
  if (value === '') return null;
  const grouped = new RegExp(`^-?\\d{1,3}(\\${GROUP}\\d{3})+$`);
  let normalized = value;
  if (value.includes(DECIMAL)) {
    if (value.lastIndexOf(GROUP) > value.indexOf(DECIMAL)) return null;
    normalized = value.replaceAll(GROUP, '').replace(DECIMAL, '.');
  } else if (grouped.test(value)) normalized = value.replaceAll(GROUP, '');
  if (!/^-?\d+(\.\d+)?$/.test(normalized)) return null;
  const result = Number(normalized);
  return Number.isFinite(result) ? result : null;
}
