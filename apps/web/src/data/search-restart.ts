export type RestartReading = { status: 'pending' | 'error' | 'success'; restarted: number };

export function restartNotice(seen: number, reading: RestartReading): { notify: boolean; seen: number } {
  if (reading.status !== 'success') return { notify: false, seen };
  return { notify: reading.restarted > seen, seen: reading.restarted };
}
