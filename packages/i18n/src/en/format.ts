import type { MessageTools } from '../tools.ts';

export default (t: MessageTools) => ({
  today: 'Today',
  tomorrow: 'Tomorrow',
  yesterday: 'Yesterday',
  justNow: 'just now',
  minutesAgo: (p: { count: string }) => `${p.count} min ago`,
  hoursAgo: (p: { count: string }) => `${p.count} h ago`,
  dayAgo: 'yesterday',
  daysAgo: (p: { count: number }) =>
    t.plural(p.count, { one: `${String(p.count)} day ago`, other: `${String(p.count)} days ago` }),
  monthsAgo: (p: { count: number }) =>
    t.plural(p.count, { one: `${String(p.count)} month ago`, other: `${String(p.count)} months ago` }),
  minutes: (p: { minutes: string }) => `${p.minutes} min`,
  hours: (p: { hours: string }) => `${p.hours} h`,
  hoursAndMinutes: (p: { hours: string; minutes: string }) => `${p.hours} h ${p.minutes} min`,
  days: (p: { count: number }) =>
    t.plural(p.count, { one: `${String(p.count)} day`, other: `${String(p.count)} days` }),
  daysAndHours: (p: { days: string; hours: string }) => `${p.days} ${p.hours} h`,
  weekRange: (p: { start: string; end: string }) => `Week of ${p.start} – ${p.end}`,
  weekRangeInMonth: (p: { start: string; end: string; endDay: string; year: string }) =>
    `Week of ${p.start}–${p.endDay}, ${p.year}`,
  weekdayAndDate: (p: { weekday: string; date: string }) => `${p.weekday}, ${p.date}`,
  dateTime: (p: { date: string; time: string }) => `${p.date} at ${p.time}`,
  untilTime: (p: { time: string }) => `until ${p.time}`,
  untilDateTime: (p: { dateTime: string }) => `until ${p.dateTime}`,
  expiresAt: (p: { left: string; time: string }) => `Expires in ${p.left}, at ${p.time}`,
  expiresOn: (p: { left: string; dateTime: string }) => `Expires in ${p.left}, on ${p.dateTime}`,
  nextWeek: 'Next week',
  noDate: 'No date',
  datePlaceholder: 'mm/dd/yyyy',
  dateHint: 'Type a date and press Enter.',
  dateNotUnderstood: "Couldn't read that date. Type it like 10/30 or 10/30/2026.",
  dateShortcuts: 'Date shortcuts',
  previousMonth: 'Previous month',
  nextMonth: 'Next month',
  dayIsToday: (p: { date: string }) => `${p.date}, today`,
});
