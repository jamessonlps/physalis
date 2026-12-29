export const DEFAULT_TIME_ZONE = 'America/Sao_Paulo';

export function formatDateTime(date: Date, timeZone: string = DEFAULT_TIME_ZONE): string {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
  const time = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date);
  return `${day} ${time}`;
}

export function formatBytes(bytes: number): string {
  let value = bytes;
  let unit = 'bytes';
  for (const next of ['KB', 'MB', 'GB', 'TB']) {
    if (value < 1024) break;
    value /= 1024;
    unit = next;
  }
  return `${new Intl.NumberFormat('en-US', { maximumFractionDigits: unit === 'bytes' ? 0 : 1 }).format(value)} ${unit}`;
}
