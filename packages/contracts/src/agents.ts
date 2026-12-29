import './zod-runtime.ts';
import { z } from 'zod';
import { Cursor } from './cursor.ts';
import { ActorId, AgentSessionId, ConnectionId, FolderId, ListId, SpaceId, UserId, WorkspaceId } from './ids.ts';
import { PAGE_LIMIT_MAX } from './reads.ts';
import { SessionWriteTotal } from './session-writes.ts';
import { IsoDateTime } from './tasks.ts';

export const CONNECTION_SCOPES = ['tasks:write', 'attachments:write', 'docs:write', 'docs:archive', 'structure:write'] as const;
export const ConnectionScope = z.enum(CONNECTION_SCOPES);
export type ConnectionScope = z.infer<typeof ConnectionScope>;

export const CONNECTION_KINDS = ['token', 'oauth'] as const;
export const ConnectionKind = z.enum(CONNECTION_KINDS);
export type ConnectionKind = z.infer<typeof ConnectionKind>;

export const MCP_TOKEN_PREFIX = 'psp_';

export const MCP_TOKEN_PATTERN = /^psp_[A-Za-z0-9_-]{43}$/;
export const McpTokenText = z.string().regex(MCP_TOKEN_PATTERN);

export const AgentName = z.string().trim().min(1).max(200);

export const AgentRoot = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('workspace') }),
  z.object({ kind: z.literal('space'), id: SpaceId }),
  z.object({ kind: z.literal('folder'), id: FolderId }),
  z.object({ kind: z.literal('list'), id: ListId }),
]);
export type AgentRoot = z.infer<typeof AgentRoot>;
export type AgentRootInput = z.input<typeof AgentRoot>;
export type AgentRootKind = AgentRoot['kind'];

export const CONNECTION_PLACES_MAX = 20;

export const ConnectionPlaces = z.array(AgentRoot).min(1).max(CONNECTION_PLACES_MAX);

export const ConnectionScopes = z
  .array(ConnectionScope)
  .max(CONNECTION_SCOPES.length)
  .refine((scopes) => new Set(scopes).size === scopes.length, { message: 'duplicate_scope' });

export const CONNECTION_EXPIRY_DAYS = [30, 90, 365] as const;
export const CONNECTION_EXPIRY_DEFAULT_DAYS = 90;
export const ConnectionExpiresInDays = z.union([z.literal(30), z.literal(90), z.literal(365)]).nullable();
export type ConnectionExpiresInDays = z.infer<typeof ConnectionExpiresInDays>;

export const CreateConnectionInput = z.object({
  name: AgentName,
  scopes: ConnectionScopes,
  places: ConnectionPlaces,
  expiresInDays: ConnectionExpiresInDays.default(CONNECTION_EXPIRY_DEFAULT_DAYS),
});
export type CreateConnectionInput = z.input<typeof CreateConnectionInput>;
export type ParsedCreateConnectionInput = z.output<typeof CreateConnectionInput>;

export const UpdateConnectionInput = z
  .object({ name: AgentName.optional(), scopes: ConnectionScopes.optional(), places: ConnectionPlaces.optional() })
  .refine((input) => input.name !== undefined || input.scopes !== undefined || input.places !== undefined, { message: 'nothing_to_update' });
export type UpdateConnectionInput = z.input<typeof UpdateConnectionInput>;
export type ParsedUpdateConnectionInput = z.output<typeof UpdateConnectionInput>;

export const PlacePath = z.array(z.string());

export const ConnectionPlace = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('workspace'), path: PlacePath }),
  z.object({ kind: z.literal('space'), id: SpaceId, path: PlacePath }),
  z.object({ kind: z.literal('folder'), id: FolderId, path: PlacePath }),
  z.object({ kind: z.literal('list'), id: ListId, path: PlacePath }),
]);
export type ConnectionPlace = z.infer<typeof ConnectionPlace>;

export const AgentActor = z.object({ id: ActorId, name: z.string() });
export type AgentActor = z.infer<typeof AgentActor>;

export const OpenWorkPeriod = z.object({ id: AgentSessionId, startedAt: IsoDateTime, lastWriteAt: IsoDateTime });
export type OpenWorkPeriod = z.infer<typeof OpenWorkPeriod>;

export const ConnectionClient = z.object({ name: z.string(), redirectHost: z.string().min(1) });
export type ConnectionClient = z.infer<typeof ConnectionClient>;

export const ConnectionSummary = z.object({
  id: ConnectionId,
  name: z.string(),
  kind: ConnectionKind,
  client: ConnectionClient.nullable(),
  agent: AgentActor,
  createdBy: AgentActor,
  scopes: z.array(ConnectionScope),
  places: z.array(ConnectionPlace).min(1),
  createdAt: IsoDateTime,
  lastUsedAt: IsoDateTime.nullable(),
  expiresAt: IsoDateTime.nullable(),
  revokedAt: IsoDateTime.nullable(),
  openPeriod: OpenWorkPeriod.nullable(),
});
export type ConnectionSummary = z.infer<typeof ConnectionSummary>;

export const ListConnectionsOutput = z.object({ items: z.array(ConnectionSummary) });
export type ListConnectionsOutput = z.infer<typeof ListConnectionsOutput>;

export const CreateConnectionResponse = z.object({ token: McpTokenText.optional(), connection: ConnectionSummary });
export type CreateConnectionResponse = z.infer<typeof CreateConnectionResponse>;

export const StoredCreateConnectionResponse = z.strictObject({ connection: ConnectionSummary });
export type StoredCreateConnectionResponse = z.infer<typeof StoredCreateConnectionResponse>;

export const ConnectionAuth = z.object({ workspaceId: WorkspaceId, actorId: ActorId, connectionId: ConnectionId });
export type ConnectionAuth = z.infer<typeof ConnectionAuth>;

export const WORK_PERIOD_STATES = ['open', 'closed'] as const;
export const WorkPeriodState = z.enum(WORK_PERIOD_STATES);
export type WorkPeriodState = z.infer<typeof WorkPeriodState>;

export const WorkPeriodOutput = z.object({
  id: AgentSessionId,
  connectionId: ConnectionId,
  name: z.string(),
  agent: AgentActor,
  authorizedByUserId: UserId,
  state: WorkPeriodState,
  startedAt: IsoDateTime,
  lastWriteAt: IsoDateTime,
  endedAt: IsoDateTime.nullable(),
  totals: z.array(SessionWriteTotal),
});
export type WorkPeriodOutput = z.infer<typeof WorkPeriodOutput>;

export const WORK_PERIODS_PAGE_DEFAULT = 20;

export const ListWorkPeriodsInput = z.object({
  cursor: Cursor.nullish(),
  limit: z.int().min(1).max(PAGE_LIMIT_MAX).default(WORK_PERIODS_PAGE_DEFAULT),
});
export type ListWorkPeriodsInput = z.input<typeof ListWorkPeriodsInput>;
export type ParsedListWorkPeriodsInput = z.output<typeof ListWorkPeriodsInput>;

export const ListWorkPeriodsOutput = z.object({
  items: z.array(WorkPeriodOutput),
  nextCursor: z.string().nullable(),
});
export type ListWorkPeriodsOutput = z.infer<typeof ListWorkPeriodsOutput>;
