import { oauthClients, type Database } from '@physalis/db';
import { NO_SESSION, SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, eq, gt, isNull, lt, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { generateRegisteredClientId, unusedClientCutoff } from '../domain/oauth.ts';
import type { OauthClientRecord, RegisteredOauthClient } from '../domain/results.ts';
import { FEATURES, inTransaction } from '../../../shared/persistence/index.ts';

const INSTALLATION_SPAN = { workspace_id: 'none', session_id: NO_SESSION, feature: FEATURES.agents };

const CLIENT_COLUMNS = { ref: oauthClients.id, clientId: oauthClients.clientId, clientName: oauthClients.clientName, redirectUris: oauthClients.redirectUris };

const ClientRow = z.object({ ref: z.uuid(), clientId: z.string(), clientName: z.string(), redirectUris: z.array(z.string()) });

const RegisteredRow = ClientRow.extend({ createdAt: z.date() });

export async function registerOauthClient(
  db: Database,
  input: { readonly clientName: string; readonly redirectUris: readonly string[] },
  now: Date,
): Promise<RegisteredOauthClient> {
  return withSpan(SPAN_NAMES.oauthClientRegister, INSTALLATION_SPAN, () =>
    inTransaction(db, async (tx) => {
      await tx
        .delete(oauthClients)
        .where(and(eq(oauthClients.kind, 'registered'), isNull(oauthClients.authorizedAt), lt(oauthClients.createdAt, unusedClientCutoff(now))));
      const [row] = await tx
        .insert(oauthClients)
        .values({ clientId: generateRegisteredClientId(), kind: 'registered', clientName: input.clientName, redirectUris: [...input.redirectUris], createdAt: now })
        .returning({ ...CLIENT_COLUMNS, createdAt: oauthClients.createdAt });
      const client = RegisteredRow.parse(row);
      return { clientId: client.clientId, clientName: client.clientName, redirectUris: client.redirectUris, issuedAt: client.createdAt };
    }),
  );
}

export async function findOauthClient(db: Database, clientId: string, now: Date): Promise<OauthClientRecord | null> {
  return withSpan(SPAN_NAMES.oauthClientRead, INSTALLATION_SPAN, () =>
    inTransaction(db, async (tx) => {
      const [row] = await tx
        .select(CLIENT_COLUMNS)
        .from(oauthClients)
        .where(and(eq(oauthClients.clientId, clientId), or(eq(oauthClients.kind, 'registered'), gt(oauthClients.metadataExpiresAt, now))));
      return row === undefined ? null : ClientRow.parse(row);
    }),
  );
}

export async function storeOauthMetadataClient(
  db: Database,
  input: { readonly clientId: string; readonly clientName: string; readonly redirectUris: readonly string[]; readonly cacheSeconds: number },
  now: Date,
): Promise<OauthClientRecord> {
  return withSpan(SPAN_NAMES.oauthClientStore, INSTALLATION_SPAN, () =>
    inTransaction(db, async (tx) => {
      const expiresAt = new Date(now.getTime() + input.cacheSeconds * 1000);
      const [row] = await tx
        .insert(oauthClients)
        .values({ clientId: input.clientId, kind: 'metadata_document', clientName: input.clientName, redirectUris: [...input.redirectUris], createdAt: now, metadataExpiresAt: expiresAt })
        .onConflictDoUpdate({
          target: oauthClients.clientId,
          set: { clientName: input.clientName, redirectUris: [...input.redirectUris], metadataExpiresAt: expiresAt },
          setWhere: sql`${oauthClients.kind} = 'metadata_document'`,
        })
        .returning(CLIENT_COLUMNS);
      return ClientRow.parse(row);
    }),
  );
}
