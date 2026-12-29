import { embeddingSpaces, projectionState, type Database } from '@physalis/db';
import { and, eq, isNull, notInArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { EMBEDDING_METRIC, PREPARATION_VERSION, type ConfiguredEmbeddingSpaces } from '../domain/chunking.ts';
import type { EmbeddingSpaceConfig } from './embedding-port.ts';
import { inTransaction, type Transaction } from '../../../shared/persistence/index.ts';

export type Executor = Database | Transaction;

export interface StoredSpace {
  readonly id: string;
  readonly retired: boolean;
}

function identityCondition(workspaceId: string, config: EmbeddingSpaceConfig) {
  return and(
    eq(embeddingSpaces.workspaceId, workspaceId),
    eq(embeddingSpaces.provider, config.provider),
    eq(embeddingSpaces.model, config.model),
    eq(embeddingSpaces.dimension, config.dimension),
    eq(embeddingSpaces.preparationVersion, PREPARATION_VERSION),
    eq(embeddingSpaces.metric, EMBEDDING_METRIC),
  );
}

const FoundSpace = z.object({ id: z.uuid(), retiredAt: z.date().nullable() });

export async function findEmbeddingSpace(executor: Executor, workspaceId: string, config: EmbeddingSpaceConfig): Promise<StoredSpace> {
  const [row] = await executor
    .select({ id: embeddingSpaces.id, retiredAt: embeddingSpaces.retiredAt })
    .from(embeddingSpaces)
    .where(identityCondition(workspaceId, config));
  const found = FoundSpace.parse(row);
  return { id: found.id, retired: found.retiredAt !== null };
}

const UpsertedSpace = z.object({ id: z.uuid(), retired: z.boolean(), inserted: z.boolean() });

export async function ensureEmbeddingSpace(executor: Executor, workspaceId: string, config: EmbeddingSpaceConfig): Promise<StoredSpace & { readonly inserted: boolean }> {
  const [row] = await executor
    .insert(embeddingSpaces)
    .values({
      workspaceId,
      provider: config.provider,
      model: config.model,
      dimension: config.dimension,
      preparationVersion: PREPARATION_VERSION,
      metric: EMBEDDING_METRIC,
    })
    .onConflictDoUpdate({
      target: [embeddingSpaces.workspaceId, embeddingSpaces.provider, embeddingSpaces.model, embeddingSpaces.dimension, embeddingSpaces.preparationVersion, embeddingSpaces.metric],
      set: { workspaceId: sql`excluded.workspace_id` },
    })
    .returning({ id: embeddingSpaces.id, retired: sql<boolean>`${embeddingSpaces.retiredAt} is not null`, inserted: sql<boolean>`xmax = 0` });
  return UpsertedSpace.parse(row);
}

export interface SyncedSpaces {
  readonly cloudId: string | null;
  readonly localId: string | null;
  readonly changed: boolean;
}

export function syncEmbeddingSpaces(
  db: Database,
  workspaceId: string,
  configured: ConfiguredEmbeddingSpaces<EmbeddingSpaceConfig>,
): Promise<SyncedSpaces> {
  return inTransaction(db, async (tx) => {
    let changed = false;
    const ids: { cloud: string | null; local: string | null } = { cloud: null, local: null };
    for (const kind of ['cloud', 'local'] as const) {
      const config = configured[kind];
      if (config === null) continue;
      const stored = await ensureEmbeddingSpace(tx, workspaceId, config);
      if (stored.retired) await tx.update(embeddingSpaces).set({ retiredAt: null }).where(eq(embeddingSpaces.id, stored.id));
      if (stored.inserted || stored.retired) changed = true;
      ids[kind] = stored.id;
    }
    const active = [ids.cloud, ids.local].filter((id): id is string => id !== null);
    const retired = await tx
      .update(embeddingSpaces)
      .set({ retiredAt: sql`greatest(now(), ${embeddingSpaces.createdAt})` })
      .where(
        and(
          eq(embeddingSpaces.workspaceId, workspaceId),
          isNull(embeddingSpaces.retiredAt),
          active.length === 0 ? undefined : notInArray(embeddingSpaces.id, active),
        ),
      )
      .returning({ id: embeddingSpaces.id });
    if (retired.length > 0) changed = true;
    if (changed) {
      await tx
        .update(projectionState)
        .set({ desiredGeneration: sql`${projectionState.desiredGeneration} + 1`, updatedAt: sql`now()` })
        .where(
          and(
            eq(projectionState.workspaceId, workspaceId),
            eq(projectionState.projection, 'chunks'),
            eq(projectionState.publishedGeneration, projectionState.desiredGeneration),
          ),
        );
    }
    return { cloudId: ids.cloud, localId: ids.local, changed };
  });
}
