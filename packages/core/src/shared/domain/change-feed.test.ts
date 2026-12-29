import { ChangeNotification, EVENTS_NOTIFY_MAX_BYTES } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { githubChangePayload, isVisibleTo, linksChangePayload, parseChangePayload, reconnectDelayMs } from './change-feed.ts';

const WS = '019a0000-0000-7000-8000-000000003001';
const OTHER_WS = '019a0000-0000-7000-8000-000000003002';
const ID = '019a0000-0000-7000-8000-000000003003';
const ME = '019a0000-0000-7000-8000-000000003004';
const OTHER_ACTOR = '019a0000-0000-7000-8000-000000003005';

const notice = (value: unknown) => ChangeNotification.parse(value);
const activity = notice({ v: 1, ws: WS, kind: 'activity', id: ID });

describe('[core:events-who-receives] isVisibleTo', () => {
  const audience = new Map<string, string | null>([
    [WS, ME],
    ['019a0000-0000-7000-8000-000000003006', null],
  ]);

  it('[core:events-who-receives] activity and plan from the workspace of the person pass', () => {
    expect(isVisibleTo(activity, audience)).toBe(true);
    expect(isVisibleTo(notice({ v: 1, ws: WS, kind: 'plan', id: ID }), audience)).toBe(true);
  });

  it('[core:events-who-receives] workspace outside the set does not pass, of any type', () => {
    expect(isVisibleTo(notice({ ...activity, ws: OTHER_WS }), audience)).toBe(false);
    expect(isVisibleTo(notice({ v: 1, ws: OTHER_WS, kind: 'plan', id: ID }), audience)).toBe(false);
    expect(isVisibleTo(notice({ v: 1, ws: OTHER_WS, kind: 'notification', id: ID, to: ME }), audience)).toBe(false);
  });

  it('[core:events-who-receives] the notification only passes to the recipient actor in that workspace', () => {
    expect(isVisibleTo(notice({ v: 1, ws: WS, kind: 'notification', id: ID, to: ME }), audience)).toBe(true);
    expect(isVisibleTo(notice({ v: 1, ws: WS, kind: 'notification', id: ID, to: OTHER_ACTOR }), audience)).toBe(false);
  });

  it('[core:events-who-receives] without an actor in the workspace, the notification does not pass but the activity does', () => {
    const withoutActor = '019a0000-0000-7000-8000-000000003006';
    expect(isVisibleTo(notice({ v: 1, ws: withoutActor, kind: 'notification', id: ID, to: ME }), audience)).toBe(false);
    expect(isVisibleTo(notice({ ...activity, ws: withoutActor }), audience)).toBe(true);
  });
});

describe('[core:events-listener-backoff] reconnectDelayMs', () => {
  it('[core:events-listener-backoff] doubles from 1 s by 1 s up to the 30 s cap', () => {
    expect([0, 1, 2, 3, 4, 5].map(reconnectDelayMs)).toEqual([1000, 2000, 4000, 8000, 16_000, 30_000]);
    expect(reconnectDelayMs(6)).toBe(30_000);
    expect(reconnectDelayMs(10_000)).toBe(30_000);
  });

  it('[core:events-listener-backoff] negative, fractional or invalid attempt does not escape the scale', () => {
    expect(reconnectDelayMs(-3)).toBe(1000);
    expect(reconnectDelayMs(Number.NaN)).toBe(1000);
    expect(reconnectDelayMs(2.9)).toBe(4000);
  });
});

describe('[core:events-listener-backoff] parseChangePayload', () => {
  it('[core:events-listener-backoff] reads the notice of each type', () => {
    expect(parseChangePayload(JSON.stringify(activity))).toEqual(activity);
    const notification = notice({ v: 1, ws: WS, kind: 'notification', id: ID, to: ME });
    expect(parseChangePayload(JSON.stringify(notification))).toEqual(notification);
  });

  it('[core:events-listener-backoff] loose text, unknown version and extra field become null', () => {
    expect(parseChangePayload('this is not json')).toBeNull();
    expect(parseChangePayload('')).toBeNull();
    expect(parseChangePayload(undefined)).toBeNull();
    expect(parseChangePayload(JSON.stringify({ ...activity, v: 2 }))).toBeNull();
    expect(parseChangePayload(JSON.stringify({ ...activity, title: 'secret' }))).toBeNull();
    expect(parseChangePayload(JSON.stringify({ ...activity, id: 'x' }))).toBeNull();
    expect(parseChangePayload('[]')).toBeNull();
    expect(parseChangePayload('null')).toBeNull();
  });
});

describe('[core:links-change-notice] the text of the links notice', () => {
  it('[core:links-change-notice] passes in ChangeNotification, carries only the workspace and the item, and fits the NOTIFY limit', () => {
    const text = linksChangePayload(WS, ID);
    expect(JSON.parse(text)).toEqual({ v: 1, ws: WS, kind: 'links', id: ID });
    expect(parseChangePayload(text)).toEqual({ v: 1, ws: WS, kind: 'links', id: ID });
    expect(Buffer.byteLength(text, 'utf8')).toBeLessThanOrEqual(EVENTS_NOTIFY_MAX_BYTES);
    expect(isVisibleTo(notice(JSON.parse(text)), new Map([[WS, ME]]))).toBe(true);
    expect(isVisibleTo(notice(JSON.parse(text)), new Map([[OTHER_WS, ME]]))).toBe(false);
  });

  it('[core:links-change-notice] an invalid id never becomes a notice', () => {
    expect(() => linksChangePayload(WS, 'DOC-1')).toThrow();
    expect(() => linksChangePayload('x', ID)).toThrow();
  });
});

describe('[core:github-change-notice] the text of the github notice', () => {
  it('[core:github-change-notice] passes in ChangeNotification, carries only the workspace and the task or the workspace, and fits the NOTIFY limit', () => {
    const text = githubChangePayload(WS, ID);
    expect(parseChangePayload(text)).toEqual({ v: 1, ws: WS, kind: 'github', id: ID });
    expect(Buffer.byteLength(text, 'utf8')).toBeLessThanOrEqual(EVENTS_NOTIFY_MAX_BYTES);
    expect(isVisibleTo(notice(JSON.parse(text)), new Map([[WS, ME]]))).toBe(true);
    expect(() => githubChangePayload(WS, 'TASK-1')).toThrow();
  });
});
