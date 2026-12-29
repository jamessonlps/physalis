import type { LiveEvent } from '@physalis/contracts';

export const PING_FRAME = ': ping\n\n';

export const EVENTS_HEADERS = {
  'Content-Type': 'text/event-stream; charset=utf-8',
  'Cache-Control': 'no-cache, no-transform',
  'X-Accel-Buffering': 'no',
} as const;

export function sseFrame(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

export function liveFrame(event: LiveEvent): string {
  const { type, ...data } = event;
  return sseFrame(type, data);
}
