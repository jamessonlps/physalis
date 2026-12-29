import './zod-runtime.ts';
import { z } from 'zod';
import { ActorId, ConnectionId, WorkspaceId } from './ids.ts';

export const TraceId = z.string().regex(/^[0-9a-f]{32}$/);

export const ExecutionContext = z.object({
  workspaceId: WorkspaceId,
  actorId: ActorId,
  tokenId: ConnectionId.optional(),
  sessionId: z.string().min(1).max(200).optional(),
  traceId: TraceId.optional(),
});
export type ExecutionContext = z.infer<typeof ExecutionContext>;
export type ExecutionContextInput = z.input<typeof ExecutionContext>;
