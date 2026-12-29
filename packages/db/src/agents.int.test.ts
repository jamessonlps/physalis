import {
  createAgentActor,
  createFolder,
  createList,
  createSpace,
  createUserActor,
  createWorkspace,
  expectPostgresRefusal,
  insertFileRow,
  insertItemRow,
  openTestDb,
  PG_ERROR,
  type TestDb,
} from '@physalis/testing';
import { and, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  activity,
  agentSessions,
  connectionPlaces,
  connections,
  files,
  items,
  mcpDownloadTickets,
  mcpUploadTickets,
} from './schema/index.ts';

let testDb: TestDb;

interface Scope {
  workspaceId: string;
  userId: string;
  userActorId: string;
  agentActorId: string;
  spaceId: string;
  folderId: string;
  listId: string;
}

let a: Scope;
let b: Scope;

async function createScope(name: string): Promise<Scope> {
  const workspace = await createWorkspace(testDb.db, { name });
  const { user, actor } = await createUserActor(testDb.db, { workspaceId: workspace.id });
  const agent = await createAgentActor(testDb.db, { workspaceId: workspace.id });
  const space = await createSpace(testDb.db, { workspaceId: workspace.id });
  const folder = await createFolder(testDb.db, { workspaceId: workspace.id, spaceId: space.id });
  const { list } = await createList(testDb.db, { workspaceId: workspace.id, spaceId: space.id, folderId: folder.id });
  return {
    workspaceId: workspace.id,
    userId: user.id,
    userActorId: actor.id,
    agentActorId: agent.id,
    spaceId: space.id,
    folderId: folder.id,
    listId: list.id,
  };
}

beforeAll(async () => {
  testDb = await openTestDb();
  a = await createScope('A');
  b = await createScope('B');
});

afterAll(async () => {
  await testDb.dispose();
});

const STARTED = new Date('2026-11-08T12:00:00.000Z');
const EXPIRES = new Date('2026-11-08T13:00:00.000Z');

function sessionValues(scope: Scope, overrides: Partial<typeof agentSessions.$inferInsert> = {}): typeof agentSessions.$inferInsert {
  return {
    workspaceId: scope.workspaceId,
    agentActorId: scope.agentActorId,
    authorizedByUserId: scope.userId,
    name: 'Import',
    startedAt: STARTED,
    expiresAt: EXPIRES,
    endedAt: EXPIRES,
    ...overrides,
  };
}

async function insertSession(scope: Scope, overrides: Partial<typeof agentSessions.$inferInsert> = {}) {
  const [row] = await testDb.db.insert(agentSessions).values(sessionValues(scope, overrides)).returning();
  if (row === undefined) throw new Error('session not stored');
  return row;
}

async function connectionValues(scope: Scope, overrides: Partial<typeof connections.$inferInsert> = {}): Promise<typeof connections.$inferInsert> {
  const agent = await createAgentActor(testDb.db, { workspaceId: scope.workspaceId, name: `Agent ${randomUUID().slice(0, 8)}` });
  return {
    workspaceId: scope.workspaceId,
    agentActorId: agent.id,
    name: 'Connection',
    kind: 'token',
    tokenHash: randomUUID().replaceAll('-', '').repeat(2),
    scopes: ['tasks:write'],
    createdByUserId: scope.userId,
    ...overrides,
  };
}

async function insertConnection(scope: Scope, overrides: Partial<typeof connections.$inferInsert> = {}) {
  const [row] = await testDb.db.insert(connections).values(await connectionValues(scope, overrides)).returning();
  if (row === undefined) throw new Error('connection not stored');
  return row;
}

describe('[db:connections] the connection, its places and its work periods', () => {
  it('[db:connections] stores the scopes and the kind, and refuses an unknown scope, another kind and a token that is not a sha256', async () => {
    const scope = await createScope('Connections');
    const stored = await insertConnection(scope, { scopes: ['tasks:write', 'docs:archive', 'structure:write'] });
    expect(stored).toMatchObject({ kind: 'token', scopes: ['tasks:write', 'docs:archive', 'structure:write'], revokedAt: null });
    expect((await insertConnection(scope, { scopes: [] })).scopes).toEqual([]);
    const refusals: [Partial<typeof connections.$inferInsert>, string][] = [
      [{ scopes: ['tasks:read'] }, 'connections_scopes_check'],
      [{ kind: 'app' }, 'connections_kind_check'],
      [{ kind: 'oauth' }, 'connections_kind_shape_check'],
      [{ tokenHash: 'not-a-hash' }, 'connections_token_hash_check'],
      [{ name: ' ' }, 'connections_name_check'],
    ];
    for (const [override, constraint] of refusals) {
      await expectPostgresRefusal(testDb.db.insert(connections).values(await connectionValues(scope, override)), { code: PG_ERROR.checkViolation, constraint });
    }
  });

  it('[db:connections] one connection per agent, a unique token, and an agent or a creator outside the workspace is refused', async () => {
    const scope = await createScope('One agent per connection');
    const first = await insertConnection(scope, { tokenHash: 'c'.repeat(64) });
    await expectPostgresRefusal(testDb.db.insert(connections).values(await connectionValues(scope, { agentActorId: first.agentActorId })), {
      code: PG_ERROR.uniqueViolation,
      constraint: 'connections_agent_idx',
    });
    await expectPostgresRefusal(testDb.db.insert(connections).values(await connectionValues(scope, { tokenHash: 'c'.repeat(64) })), {
      code: PG_ERROR.uniqueViolation,
      constraint: 'connections_token_hash_unique',
    });
    await expectPostgresRefusal(testDb.db.insert(connections).values(await connectionValues(scope, { agentActorId: b.agentActorId })), {
      code: PG_ERROR.foreignKeyViolation,
      constraint: 'connections_agent_fk',
    });
  });

  it('[db:connections] two agents may have the same name (each connection names its own)', async () => {
    const scope = await createScope('Repeated names');
    await createAgentActor(testDb.db, { workspaceId: scope.workspaceId, name: 'Claude Code' });
    const twin = await createAgentActor(testDb.db, { workspaceId: scope.workspaceId, name: 'Claude Code' });
    expect(twin.name).toBe('Claude Code');
  });

  it('[db:connections] a place is the workspace or one container, never repeated, of the same workspace, read in the order it came in', async () => {
    const scope = await createScope('Places');
    const connection = await insertConnection(scope);
    const place = (position: number, containers: Partial<typeof connectionPlaces.$inferInsert> = {}) => ({
      workspaceId: scope.workspaceId,
      connectionId: connection.id,
      position,
      ...containers,
    });
    await testDb.db.insert(connectionPlaces).values([place(0, { listId: scope.listId }), place(1, { spaceId: scope.spaceId }), place(2, { folderId: scope.folderId })]);
    const rows = await testDb.db
      .select({ position: connectionPlaces.position, spaceId: connectionPlaces.spaceId, folderId: connectionPlaces.folderId, listId: connectionPlaces.listId })
      .from(connectionPlaces)
      .where(eq(connectionPlaces.connectionId, connection.id))
      .orderBy(connectionPlaces.position);
    expect(rows).toEqual([
      { position: 0, spaceId: null, folderId: null, listId: scope.listId },
      { position: 1, spaceId: scope.spaceId, folderId: null, listId: null },
      { position: 2, spaceId: null, folderId: scope.folderId, listId: null },
    ]);
    await expectPostgresRefusal(testDb.db.insert(connectionPlaces).values(place(3, { spaceId: scope.spaceId, listId: scope.listId })), {
      code: PG_ERROR.checkViolation,
      constraint: 'connection_places_check',
    });
    await expectPostgresRefusal(testDb.db.insert(connectionPlaces).values(place(4, { spaceId: scope.spaceId })), {
      code: PG_ERROR.uniqueViolation,
      constraint: 'connection_places_unique',
    });
    await testDb.db.insert(connectionPlaces).values(place(5));
    await expectPostgresRefusal(testDb.db.insert(connectionPlaces).values(place(6)), { code: PG_ERROR.uniqueViolation, constraint: 'connection_places_unique' });
    await expectPostgresRefusal(testDb.db.insert(connectionPlaces).values(place(0, { folderId: scope.folderId })), {
      code: PG_ERROR.uniqueViolation,
      constraint: 'connection_places_pk',
    });
    await expectPostgresRefusal(testDb.db.insert(connectionPlaces).values(place(-1, { folderId: scope.folderId })), {
      code: PG_ERROR.checkViolation,
      constraint: 'connection_places_position_check',
    });
    for (const [containers, constraint] of [
      [{ spaceId: b.spaceId }, 'connection_places_space_fk'],
      [{ folderId: b.folderId }, 'connection_places_folder_fk'],
      [{ listId: b.listId }, 'connection_places_list_fk'],
    ] as const) {
      await expectPostgresRefusal(testDb.db.insert(connectionPlaces).values(place(7, containers)), { code: PG_ERROR.foreignKeyViolation, constraint });
    }
    const ofB = await insertConnection(b);
    await expectPostgresRefusal(testDb.db.insert(connectionPlaces).values({ workspaceId: scope.workspaceId, connectionId: ofB.id, position: 0 }), {
      code: PG_ERROR.foreignKeyViolation,
      constraint: 'connection_places_connection_fk',
    });
  });

  it('[db:connections] one open period per agent (a closed one does not count), and the end falls between the start and the expiry', async () => {
    const scope = await createScope('One open one');
    await insertSession(scope, { endedAt: null });
    await insertSession(scope);
    await expectPostgresRefusal(testDb.db.insert(agentSessions).values(sessionValues(scope, { endedAt: null })), {
      code: PG_ERROR.uniqueViolation,
      constraint: 'agent_sessions_one_open_per_agent_idx',
    });
    await expectPostgresRefusal(testDb.db.insert(agentSessions).values(sessionValues(scope, { expiresAt: STARTED, endedAt: STARTED })), {
      code: PG_ERROR.checkViolation,
      constraint: 'agent_sessions_expiry_check',
    });
    await expectPostgresRefusal(testDb.db.insert(agentSessions).values(sessionValues(scope, { endedAt: new Date(EXPIRES.getTime() + 1) })), {
      code: PG_ERROR.checkViolation,
      constraint: 'agent_sessions_ended_check',
    });
  });
});

describe('[db:activity-with-session] activity with the agent\'s session', () => {
  it('[db:activity-with-session] records the session of the same workspace and returns it; without a session it is null', async () => {
    const session = await insertSession(a);

    const [withSession] = await testDb.db
      .insert(activity)
      .values({ workspaceId: a.workspaceId, actorId: a.agentActorId, operation: 'create_space', sessionId: session.id })
      .returning();
    const [withoutSession] = await testDb.db
      .insert(activity)
      .values({ workspaceId: a.workspaceId, actorId: a.userActorId, operation: 'create_space' })
      .returning();

    expect(withSession?.sessionId).toBe(session.id);
    expect(withoutSession?.sessionId).toBeNull();
  });

  it('[db:activity-with-session] a session from another workspace, or a non-existent one, in the activity is refused by the composite key', async () => {
    const sessionOfB = await insertSession(b);

    for (const sessionId of [sessionOfB.id, randomUUID()]) {
      await expectPostgresRefusal(
        testDb.db.insert(activity).values({ workspaceId: a.workspaceId, actorId: a.agentActorId, operation: 'create_space', sessionId }),
        { code: PG_ERROR.foreignKeyViolation, constraint: 'activity_session_fk' },
      );
    }
  });

  it('[db:activity-with-session] the session cannot be deleted while the activity points to it', async () => {
    const session = await insertSession(a);
    await testDb.db.insert(activity).values({ workspaceId: a.workspaceId, actorId: a.agentActorId, operation: 'create_task', sessionId: session.id });

    await expectPostgresRefusal(testDb.db.delete(agentSessions).where(eq(agentSessions.id, session.id)), {
      code: PG_ERROR.foreignKeyViolation,
      constraint: 'activity_session_fk',
    });
  });
});

describe('[db:upload-tickets] single-use upload tickets of begin_upload', () => {
  async function ticketScope(scope: Scope) {
    const connection = await insertConnection(scope);
    const item = await insertItemRow(testDb.db, { workspaceId: scope.workspaceId, authorActorId: scope.userActorId });
    return { tokenId: connection.id, itemId: item.id };
  }

  function ticketValues(scope: Scope, refs: { tokenId: string; itemId: string }, overrides: Partial<typeof mcpUploadTickets.$inferInsert> = {}) {
    return {
      workspaceId: scope.workspaceId,
      tokenId: refs.tokenId,
      agentActorId: scope.agentActorId,
      ownerItemId: refs.itemId,
      ticketHash: randomUUID().replaceAll('-', '').repeat(2),
      fileName: 'statement.pdf',
      contentType: 'application/pdf',
      expiresAt: new Date(Date.now() + 300_000),
      ...overrides,
    };
  }

  it('[db:upload-tickets] the connection, agent and item of another workspace are refused by the composite keys', async () => {
    const mine = await ticketScope(a);
    const theirs = await ticketScope(b);
    for (const [override, constraint] of [
      [{ tokenId: theirs.tokenId }, 'mcp_upload_tickets_token_fk'],
      [{ agentActorId: b.agentActorId }, 'mcp_upload_tickets_agent_fk'],
      [{ ownerItemId: theirs.itemId }, 'mcp_upload_tickets_owner_fk'],
    ] as const) {
      await expectPostgresRefusal(testDb.db.insert(mcpUploadTickets).values(ticketValues(a, mine, override)), {
        code: PG_ERROR.foreignKeyViolation,
        constraint,
      });
    }
    const [row] = await testDb.db.insert(mcpUploadTickets).values(ticketValues(a, mine)).returning();
    expect(row).toMatchObject({ workspaceId: a.workspaceId, fileName: 'statement.pdf', contentType: 'application/pdf' });
  });

  it('[db:upload-tickets] the hash is a unique sha256 in hexadecimal, and the name, type and expiry follow the checks', async () => {
    const mine = await ticketScope(a);
    const ticketHash = 'a'.repeat(64);
    await testDb.db.insert(mcpUploadTickets).values(ticketValues(a, mine, { ticketHash }));
    await expectPostgresRefusal(testDb.db.insert(mcpUploadTickets).values(ticketValues(a, mine, { ticketHash })), {
      code: PG_ERROR.uniqueViolation,
      constraint: 'mcp_upload_tickets_ticket_hash_unique',
    });
    for (const [override, constraint] of [
      [{ ticketHash: 'not-a-hash' }, 'mcp_upload_tickets_hash_check'],
      [{ ticketHash: 'A'.repeat(64) }, 'mcp_upload_tickets_hash_check'],
      [{ fileName: '' }, 'mcp_upload_tickets_file_name_check'],
      [{ fileName: 'x'.repeat(256) }, 'mcp_upload_tickets_file_name_check'],
      [{ contentType: '' }, 'mcp_upload_tickets_content_type_check'],
      [{ expiresAt: new Date('2000-01-01T00:00:00.000Z') }, 'mcp_upload_tickets_expiry_check'],
    ] as const) {
      await expectPostgresRefusal(testDb.db.insert(mcpUploadTickets).values(ticketValues(a, mine, override)), {
        code: PG_ERROR.checkViolation,
        constraint,
      });
    }
    const [untyped] = await testDb.db.insert(mcpUploadTickets).values(ticketValues(a, mine, { contentType: null })).returning();
    expect(untyped?.contentType).toBeNull();
  });

  it('[db:upload-tickets] a leftover ticket never blocks deleting its connection or item: it goes with them', async () => {
    for (const target of ['token', 'item'] as const) {
      const refs = await ticketScope(a);
      const [ticket] = await testDb.db.insert(mcpUploadTickets).values(ticketValues(a, refs)).returning();
      if (ticket === undefined) throw new Error('ticket not stored');
      if (target === 'token') await testDb.db.delete(connections).where(and(eq(connections.workspaceId, a.workspaceId), eq(connections.id, refs.tokenId)));
      if (target === 'item') await testDb.db.delete(items).where(and(eq(items.workspaceId, a.workspaceId), eq(items.id, refs.itemId)));
      expect(await testDb.db.select().from(mcpUploadTickets).where(eq(mcpUploadTickets.id, ticket.id))).toEqual([]);
    }
  });
});

describe('[db:download-tickets] single-use download tickets of begin_download', () => {
  async function ticketScope(scope: Scope) {
    const connection = await insertConnection(scope);
    const { item } = await insertFileRow(testDb.db, { workspaceId: scope.workspaceId, authorActorId: scope.userActorId, state: 'available', sizeBytes: 10, sha256: 'a'.repeat(64), availableAt: new Date() });
    return { tokenId: connection.id, fileId: item.id };
  }

  function ticketValues(scope: Scope, refs: { tokenId: string; fileId: string }, overrides: Partial<typeof mcpDownloadTickets.$inferInsert> = {}) {
    return {
      workspaceId: scope.workspaceId,
      tokenId: refs.tokenId,
      agentActorId: scope.agentActorId,
      fileItemId: refs.fileId,
      ticketHash: randomUUID().replaceAll('-', '').repeat(2),
      expiresAt: new Date(Date.now() + 300_000),
      ...overrides,
    };
  }

  it('[db:download-tickets] the token, agent and file of another workspace are refused by the composite keys', async () => {
    const mine = await ticketScope(a);
    const theirs = await ticketScope(b);
    for (const [override, constraint] of [
      [{ tokenId: theirs.tokenId }, 'mcp_download_tickets_token_fk'],
      [{ agentActorId: b.agentActorId }, 'mcp_download_tickets_agent_fk'],
      [{ fileItemId: theirs.fileId }, 'mcp_download_tickets_file_fk'],
    ] as const) {
      await expectPostgresRefusal(testDb.db.insert(mcpDownloadTickets).values(ticketValues(a, mine, override)), {
        code: PG_ERROR.foreignKeyViolation,
        constraint,
      });
    }
    const [row] = await testDb.db.insert(mcpDownloadTickets).values(ticketValues(a, mine)).returning();
    expect(row).toMatchObject({ workspaceId: a.workspaceId, tokenId: mine.tokenId, fileItemId: mine.fileId });
  });

  it('[db:download-tickets] the hash is a unique sha256 in hexadecimal and the expiry is after the creation', async () => {
    const mine = await ticketScope(a);
    const ticketHash = 'b'.repeat(64);
    await testDb.db.insert(mcpDownloadTickets).values(ticketValues(a, mine, { ticketHash }));
    await expectPostgresRefusal(testDb.db.insert(mcpDownloadTickets).values(ticketValues(a, mine, { ticketHash })), {
      code: PG_ERROR.uniqueViolation,
      constraint: 'mcp_download_tickets_ticket_hash_unique',
    });
    for (const [override, constraint] of [
      [{ ticketHash: 'not-a-hash' }, 'mcp_download_tickets_hash_check'],
      [{ ticketHash: 'A'.repeat(64) }, 'mcp_download_tickets_hash_check'],
      [{ expiresAt: new Date('2000-01-01T00:00:00.000Z') }, 'mcp_download_tickets_expiry_check'],
    ] as const) {
      await expectPostgresRefusal(testDb.db.insert(mcpDownloadTickets).values(ticketValues(a, mine, override)), {
        code: PG_ERROR.checkViolation,
        constraint,
      });
    }
  });

  it('[db:download-tickets] a leftover ticket never blocks deleting its token or its file: it goes with them (the FK cascade)', async () => {
    for (const target of ['token', 'file'] as const) {
      const refs = await ticketScope(a);
      const [ticket] = await testDb.db.insert(mcpDownloadTickets).values(ticketValues(a, refs)).returning();
      if (ticket === undefined) throw new Error('ticket not stored');
      if (target === 'token') await testDb.db.delete(connections).where(and(eq(connections.workspaceId, a.workspaceId), eq(connections.id, refs.tokenId)));
      if (target === 'file') {
        await testDb.db.delete(files).where(and(eq(files.workspaceId, a.workspaceId), eq(files.itemId, refs.fileId)));
        await testDb.db.delete(items).where(and(eq(items.workspaceId, a.workspaceId), eq(items.id, refs.fileId)));
      }
      expect(await testDb.db.select().from(mcpDownloadTickets).where(eq(mcpDownloadTickets.id, ticket.id))).toEqual([]);
    }
  });
});
