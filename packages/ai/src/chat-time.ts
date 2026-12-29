export function weekdayName(isoDate: string): string {
  return new Date(`${isoDate}T00:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
}

export function longDate(isoDate: string): string {
  const day = new Date(`${isoDate}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  return `${weekdayName(isoDate)}, ${day}`;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterOf(timeZone: string): Intl.DateTimeFormat {
  const cached = formatters.get(timeZone);
  if (cached !== undefined) return cached;
  const created = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  formatters.set(timeZone, created);
  return created;
}

function offsetText(minutes: number): string {
  const sign = minutes < 0 ? '-' : '+';
  const absolute = Math.abs(minutes);
  return `${sign}${String(Math.floor(absolute / 60)).padStart(2, '0')}:${String(absolute % 60).padStart(2, '0')}`;
}

function localParts(now: Date, timeZone: string) {
  const fields = Object.fromEntries(formatterOf(timeZone).formatToParts(now).map((part) => [part.type, part.value]));
  const number = (type: string): number => Number(fields[type]);
  const asUtc = Date.UTC(number('year'), number('month') - 1, number('day'), number('hour'), number('minute'), number('second'));
  const instant = now.getTime() - (((now.getTime() % 1000) + 1000) % 1000);
  return {
    date: `${String(fields['year'])}-${String(fields['month'])}-${String(fields['day'])}`,
    time: `${String(fields['hour'])}:${String(fields['minute'])}`,
    offsetMinutes: Math.round((asUtc - instant) / 60_000),
  };
}

export function formatCurrentTime(now: Date, timeZone: string): string {
  const { date, time, offsetMinutes } = localParts(now, timeZone);
  const offset = offsetText(offsetMinutes);
  return `Now: ${longDate(date)}, ${time} (${date}T${time}${offset}). Time zone: ${timeZone} (UTC${offset}), the one of the profile.`;
}
