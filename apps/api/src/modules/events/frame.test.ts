import { WorkspaceId } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { EVENTS_HEADERS, liveFrame, PING_FRAME, sseFrame } from './frame.ts';

const WS = '019a0000-0000-7000-8000-000000004001';
const ID = '019a0000-0000-7000-8000-000000004002';

describe('[api:events-frame-sse] stream frames', () => {
  it('[api:events-frame-sse] a frame has event: and data: on a single line, ends with a blank line and never carries id:', () => {
    const frame = sseFrame('change', { v: 1, ws: WS, kind: 'activity', id: ID });
    expect(frame).toBe(`event: change\ndata: {"v":1,"ws":"${WS}","kind":"activity","id":"${ID}"}\n\n`);
    expect(frame.split('\n').filter((line) => line !== '')).toHaveLength(2);
    expect(frame).not.toMatch(/^id:/m);
    expect(liveFrame({ type: 'ready', v: 1 })).not.toMatch(/^id:/m);
  });

  it('[api:events-frame-sse] a line break in the text injects no field and does not end the frame', () => {
    const frame = sseFrame('change', { note: 'line 1\nevent: bye\ndata: {"v":1}\n\nid: 9\r\nretry: 1' });
    const lines = frame.split('\n').filter((line) => line !== '');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe('event: change');
    expect(lines[1]?.startsWith('data: ')).toBe(true);
    expect(frame.endsWith('\n\n')).toBe(true);
    expect(frame.indexOf('\n\n')).toBe(frame.length - 2);
    const data: unknown = JSON.parse(lines[1]?.slice('data: '.length) ?? '');
    expect(data).toEqual({ note: 'line 1\nevent: bye\ndata: {"v":1}\n\nid: 9\r\nretry: 1' });
  });

  it('[api:events-frame-sse] liveFrame puts the type in event: and leaves only the rest in data:, for each of the four events', () => {
    expect(liveFrame({ type: 'ready', v: 1 })).toBe('event: ready\ndata: {"v":1}\n\n');
    expect(liveFrame({ type: 'resync', v: 1 })).toBe('event: resync\ndata: {"v":1}\n\n');
    expect(liveFrame({ type: 'bye', v: 1, reason: 'session_ended' })).toBe('event: bye\ndata: {"v":1,"reason":"session_ended"}\n\n');
    expect(liveFrame({ type: 'change', v: 1, ws: WorkspaceId.parse(WS), kind: 'plan', id: ID })).toBe(`event: change\ndata: {"v":1,"ws":"${WS}","kind":"plan","id":"${ID}"}\n\n`);
  });

  it('[api:events-frame-sse] the ping is an SSE comment, outside the contract, and the headers ask for a stream with no cache or buffering', () => {
    expect(PING_FRAME).toBe(': ping\n\n');
    expect(PING_FRAME.startsWith(':')).toBe(true);
    expect(EVENTS_HEADERS).toEqual({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    });
  });
});
