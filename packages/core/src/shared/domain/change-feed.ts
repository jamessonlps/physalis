import { ChangeNotification, EVENTS_VERSION } from '@physalis/contracts';

export type ChangeSignal =
  | { readonly type: 'change'; readonly change: ChangeNotification }
  | { readonly type: 'resync' };

export type ChangeListener = (signal: ChangeSignal) => void;

export interface ChangeFeed {
  subscribe(listener: ChangeListener): Promise<() => void>;
}

export type ChangeAudience = ReadonlyMap<string, string | null>;

export function parseChangePayload(text: string | undefined): ChangeNotification | null {
  if (text === undefined) return null;
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return null;
  }
  const parsed = ChangeNotification.safeParse(json);
  return parsed.success ? parsed.data : null;
}

export function reconnectDelayMs(attempt: number): number {
  const step = Number.isFinite(attempt) && attempt > 0 ? Math.floor(attempt) : 0;
  return Math.min(1000 * 2 ** step, 30_000);
}

export function isVisibleTo(change: ChangeNotification, audience: ChangeAudience): boolean {
  const actor = audience.get(change.ws);
  if (actor === undefined) return false;
  if (change.kind === 'notification') return actor !== null && actor === change.to;
  return true;
}

export function linksChangePayload(workspaceId: string, itemId: string): string {
  return JSON.stringify(ChangeNotification.parse({ v: EVENTS_VERSION, ws: workspaceId, kind: 'links', id: itemId }));
}

export function githubChangePayload(workspaceId: string, id: string): string {
  return JSON.stringify(ChangeNotification.parse({ v: EVENTS_VERSION, ws: workspaceId, kind: 'github', id }));
}
