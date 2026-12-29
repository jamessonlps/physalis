import './zod-runtime.ts';
import { z } from 'zod';
import { ActorId, WorkspaceId } from './ids.ts';

export const EVENTS_CHANNEL = 'physalis_changes';

export const EVENTS_VERSION = 1;

export const EVENTS_PING_SECONDS = 25;
export const EVENTS_MAX_STREAMS_PER_USER = 8;
export const EVENTS_MAX_QUEUED_FRAMES = 64;
export const EVENTS_RETRY_AFTER_SECONDS = 30;
export const EVENTS_NOTIFY_MAX_BYTES = 8000;

export const CHANGE_KINDS = ['activity', 'notification', 'plan', 'links', 'github'] as const;
export const ChangeKind = z.enum(CHANGE_KINDS);
export type ChangeKind = z.infer<typeof ChangeKind>;

export const ChangeNotification = z.discriminatedUnion('kind', [
  z.strictObject({ v: z.literal(EVENTS_VERSION), ws: WorkspaceId, kind: z.literal('activity'), id: z.uuid() }),
  z.strictObject({ v: z.literal(EVENTS_VERSION), ws: WorkspaceId, kind: z.literal('plan'), id: z.uuid() }),
  z.strictObject({ v: z.literal(EVENTS_VERSION), ws: WorkspaceId, kind: z.literal('links'), id: z.uuid() }),
  z.strictObject({ v: z.literal(EVENTS_VERSION), ws: WorkspaceId, kind: z.literal('github'), id: z.uuid() }),
  z.strictObject({
    v: z.literal(EVENTS_VERSION),
    ws: WorkspaceId,
    kind: z.literal('notification'),
    id: z.uuid(),
    to: ActorId,
  }),
]);
export type ChangeNotification = z.infer<typeof ChangeNotification>;

export const ReadyEvent = z.strictObject({ v: z.literal(EVENTS_VERSION) });
export type ReadyEvent = z.infer<typeof ReadyEvent>;

export const ChangeEvent = z.strictObject({
  v: z.literal(EVENTS_VERSION),
  ws: WorkspaceId,
  kind: ChangeKind,
  id: z.uuid(),
});
export type ChangeEvent = z.infer<typeof ChangeEvent>;

export const ResyncEvent = z.strictObject({ v: z.literal(EVENTS_VERSION) });
export type ResyncEvent = z.infer<typeof ResyncEvent>;

export const BYE_REASONS = ['session_ended', 'server_closing'] as const;
export const ByeReason = z.enum(BYE_REASONS);
export type ByeReason = z.infer<typeof ByeReason>;

export const ByeEvent = z.strictObject({ v: z.literal(EVENTS_VERSION), reason: ByeReason });
export type ByeEvent = z.infer<typeof ByeEvent>;

export const LIVE_EVENT_TYPES = ['ready', 'change', 'resync', 'bye'] as const;
export const LiveEventType = z.enum(LIVE_EVENT_TYPES);
export type LiveEventType = z.infer<typeof LiveEventType>;

export type LiveEvent =
  | ({ type: 'ready' } & ReadyEvent)
  | ({ type: 'change' } & ChangeEvent)
  | ({ type: 'resync' } & ResyncEvent)
  | ({ type: 'bye' } & ByeEvent);

export function parseLiveEvent(type: string, data: string): LiveEvent | null {
  let json: unknown;
  try {
    json = JSON.parse(data);
  } catch {
    return null;
  }
  switch (type) {
    case 'ready': {
      const parsed = ReadyEvent.safeParse(json);
      return parsed.success ? { type, ...parsed.data } : null;
    }
    case 'change': {
      const parsed = ChangeEvent.safeParse(json);
      return parsed.success ? { type, ...parsed.data } : null;
    }
    case 'resync': {
      const parsed = ResyncEvent.safeParse(json);
      return parsed.success ? { type, ...parsed.data } : null;
    }
    case 'bye': {
      const parsed = ByeEvent.safeParse(json);
      return parsed.success ? { type, ...parsed.data } : null;
    }
    default:
      return null;
  }
}
