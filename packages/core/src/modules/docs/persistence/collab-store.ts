import { ActorId, DOC_MAX_BYTES, DOC_STATE_MAX_BYTES, DocBlockDigest, DocEditPayload, DocId, DocOperationId, DocUndoPayload, RestoreDocVersionPayload, WorkspaceId, utf8Bytes } from '@physalis/contracts';
import { actors, createConnection, docOperations, docs, docVersionAuthors, docVersions, items, workspaceMembers, type ConnectionOptions, type Database } from '@physalis/db';
import { createLogger, NO_SESSION, SPAN_NAMES, withSpan, type SpanAttributesInput } from '@physalis/telemetry';
import { and, asc, eq, exists, gt, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import type {
  CollabDocKey,
  CollabDocState,
  CollabGrant,
  CollabPendingOperation,
  CollabStore,
  CollabStoreResult,
  CollabVersion,
} from '../domain/collab.ts';
import { docContentHash, versionSummary } from '../domain/block-diff.ts';
import { AppliedOperationRow, captureVersions, parseCaptureInput } from './doc-version-capture.ts';
import { readOperationTextOperations, readSessionTextOperations } from './session-text-versions.ts';
import { authenticate } from '../../identity/index.ts';
import { lazyJobQueue } from '../../../queue/index.ts';
import type { JobQueueSource } from '../../../queue/index.ts';
import { enqueueIndexing, INDEX_DEBOUNCE_SECONDS, resolveIndexingQueue } from '../../../shared/persistence/index.ts';
import { FEATURES } from '../../../shared/persistence/index.ts';
import { inTransaction } from '../../../shared/persistence/index.ts';

const POOL_SIZE = 4;

function collabAttributes(workspaceId: string): SpanAttributesInput {
  return { workspace_id: workspaceId, session_id: NO_SESSION, feature: FEATURES.docs };
}

function docItem(doc: CollabDocKey) {
  return and(eq(items.workspaceId, doc.workspaceId), eq(items.id, doc.docItemId), eq(items.type, 'doc'), isNull(items.deletedAt));
}

function visibleDocItem(doc: CollabDocKey) {
  return and(docItem(doc), isNull(items.archivedAt));
}

const docJoin = and(eq(docs.workspaceId, items.workspaceId), eq(docs.itemId, items.id));

const GrantRow = z.object({ actorId: ActorId, schemaVersion: z.int().min(1) });
const LoadRow = z.object({
  state: z.instanceof(Buffer).nullable(),
  projectionMd: z.string(),
  schemaVersion: z.int().min(1),
  revision: z.int().min(1),
  hasVersions: z.boolean(),
});
const LockedRow = z.object({ revision: z.int().min(1), state: z.instanceof(Buffer).nullable(), schemaVersion: z.int().min(1) });
const PendingAppendRow = z.strictObject({ id: DocOperationId, actorId: ActorId, kind: z.literal('append'), contentMd: z.string() });
const PendingEditRow = z.strictObject({ id: DocOperationId, actorId: ActorId, kind: z.literal('edit'), payload: DocEditPayload });
const PendingRestoreRow = z.strictObject({ id: DocOperationId, actorId: ActorId, kind: z.literal('restore'), payload: RestoreDocVersionPayload });
const PendingUndoRow = z.strictObject({ id: DocOperationId, actorId: ActorId, kind: z.literal('undo'), payload: DocUndoPayload });
const BaselineRow = z.object({ revision: z.int().min(1), authorActorId: ActorId });
const VersionRow = z.object({ blocks: z.array(z.unknown()), digest: z.array(DocBlockDigest), schemaVersion: z.int().min(1) });

function pendingOperation(row: { id: unknown; actorId: unknown; kind: (typeof docOperations.kind.enumValues)[number]; contentMd: string; payload: unknown }): CollabPendingOperation {
  const id = DocOperationId.parse(row.id);
  switch (row.kind) {
    case 'append':
      return PendingAppendRow.parse({ id, actorId: row.actorId, kind: 'append', contentMd: row.contentMd });
    case 'edit':
      return PendingEditRow.parse({ id, actorId: row.actorId, kind: 'edit', payload: row.payload });
    case 'restore': {
      const parsed = PendingRestoreRow.safeParse({ id, actorId: row.actorId, kind: 'restore', payload: row.payload });
      return parsed.success ? parsed.data : { id, kind: 'unsupported' };
    }
    case 'undo': {
      const parsed = PendingUndoRow.safeParse({ id, actorId: row.actorId, kind: 'undo', payload: row.payload });
      return parsed.success ? parsed.data : { id, kind: 'unsupported' };
    }
  }
}
const StaleRow = z.object({ workspaceId: WorkspaceId, docItemId: DocId });

async function captureInSavepoint(changed: boolean, span: { recordException: (exception: { name: string }) => void }, capture: () => Promise<unknown>): Promise<void> {
  if (!changed) return;
  try {
    await capture();
  } catch {
    span.recordException({ name: 'DocVersionCaptureError' });
    createLogger().warn({ feature: FEATURES.docs }, 'doc version was not captured');
  }
}

export function createCollabStore(
  db: Database,
  close: () => Promise<void> = () => Promise.resolve(),
  jobQueue: JobQueueSource | null = null,
  indexDebounceSeconds: number = INDEX_DEBOUNCE_SECONDS,
): CollabStore {
  const indexingSource = jobQueue === null ? null : { jobQueue, debounceSeconds: indexDebounceSeconds };
  return {
    authorize: (input) =>
      withSpan(SPAN_NAMES.collabAuthenticate, collabAttributes(input.workspaceId), async (): Promise<CollabGrant | null> => {
        const user = await authenticate(db, input.sessionToken, input.now);
        if (user === null) return null;
        const [row] = await inTransaction(db, (tx) =>
          tx
            .select({ actorId: actors.id, schemaVersion: docs.schemaVersion })
            .from(actors)
            .innerJoin(workspaceMembers, and(eq(workspaceMembers.workspaceId, actors.workspaceId), eq(workspaceMembers.userId, actors.userId)))
            .innerJoin(items, eq(items.workspaceId, actors.workspaceId))
            .innerJoin(docs, docJoin)
            .where(and(eq(actors.workspaceId, input.workspaceId), eq(actors.userId, user.id), eq(actors.kind, 'user'), visibleDocItem(input))),
        );
        return row === undefined ? null : GrantRow.parse(row);
      }),

    load: (doc) =>
      withSpan(SPAN_NAMES.collabLoad, collabAttributes(doc.workspaceId), async (): Promise<CollabDocState | null> => {
        const [row] = await inTransaction(db, (tx) =>
          tx
            .select({
              state: docs.ydoc,
              projectionMd: docs.projectionMd,
              schemaVersion: docs.schemaVersion,
              revision: items.revision,
              hasVersions: exists(
                tx
                  .select({ one: sql`1` })
                  .from(docVersions)
                  .where(and(eq(docVersions.workspaceId, items.workspaceId), eq(docVersions.docItemId, items.id))),
              ),
            })
            .from(items)
            .innerJoin(docs, docJoin)
            .where(visibleDocItem(doc)),
        );
        if (row === undefined) return null;
        const loaded = LoadRow.parse(row);
        return { ...loaded, state: loaded.state === null ? null : new Uint8Array(loaded.state) };
      }),

    store: (input) =>
      withSpan(SPAN_NAMES.collabStore, collabAttributes(input.workspaceId), async (span): Promise<CollabStoreResult> => {
        const versions = parseCaptureInput(input);
        if (input.state.byteLength > DOC_STATE_MAX_BYTES || utf8Bytes(input.projectionMd) > DOC_MAX_BYTES) return { kind: 'too_big' };
        const state = Buffer.from(input.state);
        return inTransaction(db, async (tx) => {
          const [found] = await tx
            .select({ revision: items.revision, state: docs.ydoc, schemaVersion: docs.schemaVersion })
            .from(items)
            .innerJoin(docs, docJoin)
            .where(visibleDocItem(input))
            .for('no key update', { of: items });
          if (found === undefined) return { kind: 'not_found' };
          const current = LockedRow.parse(found);
          const changed = current.state === null || !state.equals(current.state);
          const revision = changed ? current.revision + 1 : current.revision;
          const schemaVersion = Math.max(current.schemaVersion, input.schemaVersion);
          if (changed) {
            await tx.update(items).set({ revision, updatedAt: sql`now()` }).where(visibleDocItem(input));
          }
          if (changed || schemaVersion !== current.schemaVersion) {
            await tx
              .update(docs)
              .set(changed ? { ydoc: state, schemaVersion } : { schemaVersion })
              .where(and(eq(docs.workspaceId, input.workspaceId), eq(docs.itemId, input.docItemId)));
          }
          const marked =
            input.appliedOperationIds.length === 0
              ? []
              : await tx
                  .update(docOperations)
                  .set({ appliedAt: sql`now()` })
                  .where(
                    and(
                      eq(docOperations.workspaceId, input.workspaceId),
                      eq(docOperations.docItemId, input.docItemId),
                      inArray(docOperations.id, [...input.appliedOperationIds]),
                      isNull(docOperations.appliedAt),
                      isNull(docOperations.errorCode),
                    ),
                  )
                  .returning({ id: docOperations.id, kind: docOperations.kind, actorId: docOperations.actorId, sessionId: docOperations.sessionId, payload: docOperations.payload });
          await captureInSavepoint(changed, span, () =>
            tx.transaction((savepoint) => captureVersions(savepoint, input, versions, revision, marked.map((row) => AppliedOperationRow.parse(row)))),
          );
          return { kind: 'stored', revision, changed };
        });
      }),

    storeBaseline: (input) =>
      withSpan(SPAN_NAMES.collabStore, collabAttributes(input.workspaceId), async () => {
        const digest = z.array(DocBlockDigest).parse(input.digest);
        if (input.blocks.length !== digest.length) throw new Error('the digest must have one entry per block');
        return inTransaction(db, async (tx) => {
          const [found] = await tx
            .select({ revision: items.revision, authorActorId: items.authorActorId })
            .from(items)
            .innerJoin(docs, docJoin)
            .where(visibleDocItem(input))
            .for('no key update', { of: items });
          if (found === undefined) return 'not_found';
          const [existing] = await tx
            .select({ id: docVersions.id })
            .from(docVersions)
            .where(and(eq(docVersions.workspaceId, input.workspaceId), eq(docVersions.docItemId, input.docItemId)))
            .limit(1);
          if (existing !== undefined) return 'exists';
          const locked = BaselineRow.parse(found);
          const fingerprints = digest.map((block) => block.fingerprint);
          const [row] = await tx
            .insert(docVersions)
            .values({
              workspaceId: input.workspaceId,
              docItemId: input.docItemId,
              seq: 1,
              via: 'baseline',
              projectionMd: input.projectionMd,
              blocksJson: input.blocks,
              blockDigest: digest,
              contentHash: docContentHash(fingerprints),
              summary: versionSummary([], fingerprints),
              schemaVersion: input.schemaVersion,
              serializerVersion: input.serializerVersion,
              itemRevision: locked.revision,
            })
            .returning({ id: docVersions.id });
          await tx.insert(docVersionAuthors).values({ workspaceId: input.workspaceId, versionId: z.uuid().parse(row?.id), actorId: locked.authorActorId });
          return 'created';
        });
      }),

    readVersion: async (input): Promise<CollabVersion | null> => {
      const [row] = await inTransaction(db, (tx) =>
        tx
          .select({ blocks: docVersions.blocksJson, digest: docVersions.blockDigest, schemaVersion: docVersions.schemaVersion })
          .from(docVersions)
          .where(and(eq(docVersions.workspaceId, input.workspaceId), eq(docVersions.docItemId, input.docItemId), eq(docVersions.id, input.versionId))),
      );
      return row === undefined ? null : VersionRow.parse(row);
    },

    readSessionTextVersions: (input) => inTransaction(db, (tx) => readSessionTextOperations(tx, input)),

    readOperationTextVersions: (input) => inTransaction(db, (tx) => readOperationTextOperations(tx, input)),

    materialize: (input) =>
      withSpan(SPAN_NAMES.collabStore, collabAttributes(input.workspaceId), async () => {
        await inTransaction(db, (tx) =>
          tx
            .update(docs)
            .set({ ydoc: Buffer.from(input.state), schemaVersion: input.schemaVersion })
            .where(and(eq(docs.workspaceId, input.workspaceId), eq(docs.itemId, input.docItemId), isNull(docs.ydoc))),
        );
      }),

    publishProjection: (input) =>
      withSpan(SPAN_NAMES.collabStore, collabAttributes(input.workspaceId), async () => {
        const indexing = await resolveIndexingQueue(indexingSource);
        const updated = await inTransaction(db, async (tx) => {
          const rows = await tx
            .update(docs)
            .set({
              projectionMd: input.projectionMd,
              blocksJson: input.blocksJson,
              projectionRevision: input.revision,
              serializerVersion: input.serializerVersion,
            })
            .where(and(eq(docs.workspaceId, input.workspaceId), eq(docs.itemId, input.docItemId), lt(docs.projectionRevision, input.revision)))
            .returning({ itemId: docs.itemId });
          await enqueueIndexing(tx, rows.length > 0 ? indexing : null, input.workspaceId, [input.docItemId]);
          return rows;
        });
        return updated.length > 0;
      }),

    staleProjections: async () => {
      const rows = await inTransaction(db, (tx) =>
        tx
          .select({ workspaceId: docs.workspaceId, docItemId: docs.itemId })
          .from(docs)
          .innerJoin(items, docJoin)
          .where(and(isNotNull(docs.ydoc), lt(docs.projectionRevision, items.revision), isNull(items.deletedAt), isNull(items.archivedAt)))
          .orderBy(asc(docs.workspaceId), asc(docs.itemId)),
      );
      return rows.map((row) => StaleRow.parse(row));
    },

    staleSchemas: async (input) => {
      const after =
        input.after === null
          ? undefined
          : or(gt(docs.workspaceId, input.after.workspaceId), and(eq(docs.workspaceId, input.after.workspaceId), gt(docs.itemId, input.after.docItemId)));
      const rows = await inTransaction(db, (tx) =>
        tx
          .select({ workspaceId: docs.workspaceId, docItemId: docs.itemId })
          .from(docs)
          .innerJoin(items, docJoin)
          .where(and(isNotNull(docs.ydoc), lt(docs.schemaVersion, input.schemaVersion), isNull(items.deletedAt), isNull(items.archivedAt), after))
          .orderBy(asc(docs.workspaceId), asc(docs.itemId))
          .limit(input.limit),
      );
      return rows.map((row) => StaleRow.parse(row));
    },

    pendingOperations: async (doc): Promise<readonly CollabPendingOperation[]> => {
      const rows = await inTransaction(db, (tx) =>
        tx
          .select({ id: docOperations.id, actorId: docOperations.actorId, kind: docOperations.kind, contentMd: docOperations.contentMd, payload: docOperations.payload })
          .from(docOperations)
          .where(
            and(
              eq(docOperations.workspaceId, doc.workspaceId),
              eq(docOperations.docItemId, doc.docItemId),
              isNull(docOperations.appliedAt),
              isNull(docOperations.errorCode),
            ),
          )
          .orderBy(asc(docOperations.createdAt), asc(docOperations.id)),
      );
      return rows.map(pendingOperation);
    },

    failOperation: async (input) => {
      await inTransaction(db, (tx) =>
        tx
          .update(docOperations)
          .set({ errorCode: input.code })
          .where(
            and(
              eq(docOperations.workspaceId, input.workspaceId),
              eq(docOperations.docItemId, input.docItemId),
              eq(docOperations.id, input.operationId),
              isNull(docOperations.appliedAt),
              isNull(docOperations.errorCode),
            ),
          ),
      );
    },

    health: async () => {
      try {
        await db.execute(sql`select 1`);
        return true;
      } catch {
        return false;
      }
    },

    close,
  };
}

export function openCollabStore(databaseUrl: string, options: ConnectionOptions = {}): CollabStore {
  const connection = createConnection(databaseUrl, { max: POOL_SIZE, ...options });
  const queue = lazyJobQueue(databaseUrl);
  return createCollabStore(
    connection.db,
    async () => {
      await queue.close();
      await connection.close();
    },
    queue.source,
  );
}
