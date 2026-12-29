import { isIanaTimeZone, localDateIn } from '@physalis/contracts';

let profileTimeZone: string | null = null;
const listeners = new Set<() => void>();

export function browserTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

export function clockTimeZone(): string {
  return profileTimeZone ?? browserTimeZone();
}

export function setClockTimeZone(timeZone: string): void {
  if (!isIanaTimeZone(timeZone) || timeZone === profileTimeZone) return;
  profileTimeZone = timeZone;
  for (const listener of listeners) listener();
}

export function resetClockTimeZone(): void {
  if (profileTimeZone === null) return;
  profileTimeZone = null;
  for (const listener of listeners) listener();
}

export function onClockTimeZoneChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function clockOf(now: Date): { today: string; now: string } {
  return { today: localDateIn(now, clockTimeZone()), now: now.toISOString() };
}
