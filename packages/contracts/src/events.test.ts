import { describe, expect, it } from 'vitest';
import {
  ByeEvent,
  CHANGE_KINDS,
  ChangeEvent,
  ChangeNotification,
  EVENTS_CHANNEL,
  EVENTS_MAX_QUEUED_FRAMES,
  EVENTS_MAX_STREAMS_PER_USER,
  EVENTS_NOTIFY_MAX_BYTES,
  EVENTS_PING_SECONDS,
  EVENTS_RETRY_AFTER_SECONDS,
  EVENTS_VERSION,
  parseLiveEvent,
  ReadyEvent,
  ResyncEvent,
} from './index.ts';

const WS = '019a0000-0000-7000-8000-000000002001';
const ID = '019a0000-0000-7000-8000-000000002002';
const ACTOR = '019a0000-0000-7000-8000-000000002003';

describe('[contracts:live-events] trigger notice', () => {
  it('[contracts:live-events] accepts each kind, with `to` only on the notification', () => {
    for (const kind of ['activity', 'plan'] as const) {
      const notice = { v: EVENTS_VERSION, ws: WS, kind, id: ID };
      expect(ChangeNotification.parse(notice)).toEqual(notice);
      expect(ChangeNotification.safeParse({ ...notice, to: ACTOR }).success).toBe(false);
    }
    const notification = { v: EVENTS_VERSION, ws: WS, kind: 'notification', id: ID, to: ACTOR };
    expect(ChangeNotification.parse(notification)).toEqual(notification);
    expect(ChangeNotification.safeParse({ v: EVENTS_VERSION, ws: WS, kind: 'notification', id: ID }).success).toBe(false);
  });

  it('[contracts:live-events] refuses a version other than 1, an extra field, an unknown kind and an invalid uuid', () => {
    const base = { v: EVENTS_VERSION, ws: WS, kind: 'activity', id: ID };
    expect(ChangeNotification.safeParse({ ...base, v: 2 }).success).toBe(false);
    expect(ChangeNotification.safeParse({ ...base, title: 'x' }).success).toBe(false);
    expect(ChangeNotification.safeParse({ ...base, kind: 'task' }).success).toBe(false);
    expect(ChangeNotification.safeParse({ ...base, id: 'not-a-uuid' }).success).toBe(false);
    expect(ChangeNotification.safeParse({ ...base, ws: 'not-a-uuid' }).success).toBe(false);
    expect(ChangeNotification.safeParse({ ...base, to: undefined, kind: 'notification' }).success).toBe(false);
  });

  it('[contracts:live-events] the worst case fits with room to spare in the NOTIFY limit', () => {
    const worst = JSON.stringify({ v: EVENTS_VERSION, ws: WS, kind: 'notification', id: ID, to: ACTOR });
    expect(Buffer.byteLength(worst)).toBeLessThan(EVENTS_NOTIFY_MAX_BYTES / 10);
  });

  it('[contracts:live-events] the constants and the channel', () => {
    expect(EVENTS_CHANNEL).toBe('physalis_changes');
    expect(EVENTS_PING_SECONDS).toBe(25);
    expect(EVENTS_MAX_STREAMS_PER_USER).toBe(8);
    expect(EVENTS_MAX_QUEUED_FRAMES).toBe(64);
    expect(EVENTS_RETRY_AFTER_SECONDS).toBe(30);
    expect(CHANGE_KINDS).toEqual(['activity', 'notification', 'plan', 'links', 'github']);
  });
});

describe('[contracts:live-events] SSE frames', () => {
  it('[contracts:live-events] the four events are strict', () => {
    expect(ReadyEvent.safeParse({ v: 1 }).success).toBe(true);
    expect(ReadyEvent.safeParse({ v: 1, x: 1 }).success).toBe(false);
    expect(ResyncEvent.safeParse({ v: 1 }).success).toBe(true);
    expect(ResyncEvent.safeParse({ v: 2 }).success).toBe(false);
    expect(ChangeEvent.safeParse({ v: 1, ws: WS, kind: 'plan', id: ID }).success).toBe(true);
    expect(ChangeEvent.safeParse({ v: 1, ws: WS, kind: 'plan', id: ID, to: ACTOR }).success).toBe(false);
    expect(ByeEvent.safeParse({ v: 1, reason: 'session_ended' }).success).toBe(true);
    expect(ByeEvent.safeParse({ v: 1, reason: 'server_closing' }).success).toBe(true);
    expect(ByeEvent.safeParse({ v: 1, reason: 'other' }).success).toBe(false);
  });

  it('[contracts:live-events] parseLiveEvent returns the event with its type and never throws', () => {
    expect(parseLiveEvent('ready', '{"v":1}')).toEqual({ type: 'ready', v: 1 });
    expect(parseLiveEvent('change', JSON.stringify({ v: 1, ws: WS, kind: 'activity', id: ID }))).toEqual({
      type: 'change',
      v: 1,
      ws: WS,
      kind: 'activity',
      id: ID,
    });
    expect(parseLiveEvent('resync', '{"v":1}')).toEqual({ type: 'resync', v: 1 });
    expect(parseLiveEvent('bye', '{"v":1,"reason":"server_closing"}')).toEqual({
      type: 'bye',
      v: 1,
      reason: 'server_closing',
    });
    expect(parseLiveEvent('ready', 'this is not json')).toBeNull();
    expect(parseLiveEvent('ready', '{"v":2}')).toBeNull();
    expect(parseLiveEvent('change', '{"v":1}')).toBeNull();
    expect(parseLiveEvent('resync', '[]')).toBeNull();
    expect(parseLiveEvent('bye', '{"v":1,"reason":"x"}')).toBeNull();
    expect(parseLiveEvent('unknown', '{"v":1}')).toBeNull();
    expect(parseLiveEvent('', '')).toBeNull();
  });
});

describe('[contracts:events-links-kind] the notice of the extracted links', () => {
  it('[contracts:events-links-kind] links comes right after plan and its notice is strict, with the item and without `to`', () => {
    expect(CHANGE_KINDS.indexOf('links')).toBe(CHANGE_KINDS.indexOf('plan') + 1);
    const notice = { v: EVENTS_VERSION, ws: WS, kind: 'links', id: ID };
    expect(ChangeNotification.parse(notice)).toEqual(notice);
    expect(ChangeNotification.safeParse({ ...notice, to: ACTOR }).success).toBe(false);
    expect(ChangeNotification.safeParse({ ...notice, ref: 'DOC-1' }).success).toBe(false);
    expect(ChangeNotification.safeParse({ ...notice, id: 'DOC-1' }).success).toBe(false);
  });

  it('[contracts:events-github-kind] github is the last kind: its notice is strict, with the task or the workspace as the id', () => {
    expect(CHANGE_KINDS.at(-1)).toBe('github');
    const notice = { v: EVENTS_VERSION, ws: WS, kind: 'github', id: ID };
    expect(ChangeNotification.parse(notice)).toEqual(notice);
    expect(ChangeNotification.safeParse({ ...notice, to: ACTOR }).success).toBe(false);
    expect(ChangeNotification.safeParse({ ...notice, id: 'TASK-1' }).success).toBe(false);
    expect(parseLiveEvent('change', JSON.stringify(notice))).toEqual({ type: 'change', ...notice });
  });

  it('[contracts:events-links-kind] parseLiveEvent reads the links change frame', () => {
    const data = JSON.stringify({ v: EVENTS_VERSION, ws: WS, kind: 'links', id: ID });
    expect(parseLiveEvent('change', data)).toEqual({ type: 'change', v: EVENTS_VERSION, ws: WS, kind: 'links', id: ID });
    expect(parseLiveEvent('change', JSON.stringify({ v: EVENTS_VERSION, ws: WS, kind: 'mentions', id: ID }))).toBeNull();
  });
});
