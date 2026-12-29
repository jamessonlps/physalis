import type { AiPolicy } from '@physalis/contracts';
import { files, items, projectionState, type Database } from '@physalis/db';
import { ATTRIBUTES, NO_SESSION, SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { chunkFile, fileInputsHash, pickEmbeddingSpace, type PreparedChunk } from '../domain/chunking.ts';
import { extractFile } from '../domain/extract-text.ts';
import type { ExtractionResult } from '../domain/extract-types.ts';
import type { EmbeddingPort, EmbeddingSpaceConfig } from './embedding-port.ts';
import { ensureEmbeddingSpace, findEmbeddingSpace, type Executor } from './embedding-spaces.ts';
import {
  BudgetRefusal,
  chunkTraceId,
  currentPublication,
  lockProjection,
  readPublicationState,
  replaceChunks,
  sameTarget,
  vectorsFor,
  type IndexOutcome,
  type PublicationState,
  type Vectors,
} from './indexing.ts';
import { FEATURES } from '../../../shared/persistence/index.ts';
import type { ObjectStorage } from '../../files/index.ts';
import { inTransaction } from '../../../shared/persistence/index.ts';

export const FILE_OWNERS_FROM = sql`
  from attachments a
  join items o on o.workspace_id = a.workspace_id and o.id = a.owner_item_id and o.deleted_at is null
  left join tasks t on t.workspace_id = o.workspace_id and t.item_id = o.id
  left join lists tl on tl.workspace_id = t.workspace_id and tl.id = t.list_id
  left join docs d on d.workspace_id = o.workspace_id and d.item_id = o.id
  left join folders df on df.workspace_id = d.workspace_id and df.id = d.folder_id
  left join lists dl on dl.workspace_id = d.workspace_id and dl.id = d.list_id
  left join spaces s on s.workspace_id = o.workspace_id and s.id = coalesce(tl.space_id, d.space_id, df.space_id, dl.space_id)`;

const FileRow = z.object({
  ref: z.string(),
  name: z.string(),
  revision: z.int(),
  mimeType: z.string(),
  sizeBytes: z.number().int(),
  sha256: z.string(),
  storageKey: z.string(),
});
const OwnersRow = z.object({ owners: z.int(), localOnly: z.boolean(), spaceIds: z.array(z.uuid()) });

interface FileSource {
  readonly ref: string;
  readonly name: string;
  readonly revision: number;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly storageKey: string;
  readonly spaceIds: readonly string[];
  readonly policy: AiPolicy;
}

async function readFileSource(executor: Executor, workspaceId: string, fileId: string): Promise<FileSource | null> {
  const [found] = await executor
    .select({
      ref: items.ref,
      name: items.title,
      revision: items.revision,
      mimeType: files.mimeType,
      sizeBytes: files.sizeBytes,
      sha256: files.sha256,
      storageKey: files.storageKey,
    })
    .from(files)
    .innerJoin(items, and(eq(items.workspaceId, files.workspaceId), eq(items.id, files.itemId)))
    .where(and(eq(files.workspaceId, workspaceId), eq(files.itemId, fileId), eq(files.state, 'available'), isNull(items.deletedAt)));
  if (found === undefined) return null;
  const file = FileRow.parse(found);
  const result = await executor.execute(sql`
    select count(*)::int as "owners",
           coalesce(bool_or(s.ai_policy = 'local_only'), false) as "localOnly",
           coalesce(array_agg(distinct s.id::text) filter (where s.id is not null), '{}') as "spaceIds"
    ${FILE_OWNERS_FROM}
    where a.workspace_id = ${workspaceId} and a.file_item_id = ${fileId} and a.deleted_at is null`);
  const owners = OwnersRow.parse(result.rows[0]);
  if (owners.owners === 0) return null;
  return { ...file, spaceIds: owners.spaceIds, policy: owners.localOnly ? 'local_only' : 'allowed' };
}

interface FileCapture extends PublicationState {
  readonly source: FileSource;
  readonly hash: string;
  readonly target: EmbeddingSpaceConfig | null;
}

async function captureFile(executor: Executor, workspaceId: string, fileId: string, port: EmbeddingPort | undefined): Promise<FileCapture | null> {
  const source = await readFileSource(executor, workspaceId, fileId);
  if (source === null) return null;
  return {
    ...(await readPublicationState(executor, workspaceId, fileId)),
    source,
    hash: fileInputsHash(source),
    target: port === undefined ? null : pickEmbeddingSpace(source.policy, port.spaces),
  };
}

interface PublishFileInput {
  readonly db: Database;
  readonly workspaceId: string;
  readonly fileId: string;
  readonly port: EmbeddingPort | undefined;
  readonly captured: FileCapture;
  readonly chunks: readonly PreparedChunk[];
  readonly spaceId: string | null;
  readonly vectors: Vectors;
  readonly traceId: string;
}

function publishFile(input: PublishFileInput): Promise<IndexOutcome> {
  const { db, workspaceId, fileId, captured } = input;
  return inTransaction(db, async (tx) => {
    const stateKey = await lockProjection(tx, workspaceId, fileId);
    const again = await captureFile(tx, workspaceId, fileId, input.port);
    const space = captured.target === null ? null : await findEmbeddingSpace(tx, workspaceId, captured.target);
    const same =
      again !== null &&
      again.hash === captured.hash &&
      again.desiredGeneration === captured.desiredGeneration &&
      sameTarget(again.target, captured.target) &&
      (space === null || (!space.retired && space.id === input.spaceId));
    if (!same) return 'discarded';
    if (currentPublication(again, input.spaceId) !== null) return 'unchanged';
    await replaceChunks(tx, {
      workspaceId,
      itemId: fileId,
      chunks: input.chunks,
      vectors: input.vectors,
      spaceId: input.spaceId,
      sourceRevision: again.source.revision,
      generation: again.desiredGeneration,
      traceId: input.traceId,
    });
    await tx
      .update(projectionState)
      .set({
        publishedRevision: again.source.revision,
        publishedGeneration: again.desiredGeneration,
        inputsHash: again.hash,
        publishedAt: sql`now()`,
        updatedAt: sql`now()`,
      })
      .where(stateKey);
    return 'published';
  });
}

export interface IndexFileOptions {
  readonly embedding?: EmbeddingPort | undefined;
}

const NO_VECTORS: Vectors = { byHash: new Map(), reused: 0, embedded: 0 };

export function indexFile(db: Database, storage: ObjectStorage, workspaceId: string, fileId: string, options: IndexFileOptions = {}): Promise<IndexOutcome> {
  const port = options.embedding;
  return withSpan(SPAN_NAMES.extractFile, { workspace_id: workspaceId, session_id: NO_SESSION, feature: FEATURES.brain }, async (span) => {
    span.setAttribute(ATTRIBUTES.fileId, fileId);
    let extracted: ExtractionResult | undefined;
    const attempt = async (retried: boolean): Promise<IndexOutcome> => {
      const captured = await captureFile(db, workspaceId, fileId, port);
      if (captured === null) return 'discarded';
      const { source } = captured;
      span.setAttribute(ATTRIBUTES.fileMimeType, source.mimeType);
      span.setAttribute(ATTRIBUTES.fileSizeBytes, source.sizeBytes);
      const space = captured.target === null ? null : await ensureEmbeddingSpace(db, workspaceId, captured.target);
      const spaceId = space === null ? null : space.id;
      if (currentPublication(captured, spaceId) !== null) return 'unchanged';
      extracted ??= await extractFile({ mimeType: source.mimeType, name: source.name, sizeBytes: source.sizeBytes, open: async () => (await storage.get(source.storageKey)).body });
      span.setAttribute(ATTRIBUTES.extractOutcome, extracted.outcome);
      if (extracted.pageCount !== null) span.setAttribute(ATTRIBUTES.extractPageCount, extracted.pageCount);
      span.setAttribute(ATTRIBUTES.extractCharCount, extracted.sections.reduce((sum, section) => sum + section.body.length, 0));
      const chunks = chunkFile({ kind: 'file', ref: source.ref, name: source.name, mimeType: source.mimeType, sha256: source.sha256, result: extracted });
      span.setAttribute(ATTRIBUTES.extractChunkCount, chunks.length);
      let vectors = NO_VECTORS;
      if (port !== undefined && captured.target !== null && space !== null) {
        try {
          vectors = await vectorsFor(db, { chunks, spaceIds: source.spaceIds }, workspaceId, space.id, port, captured.target);
        } catch (error) {
          const refusal = BudgetRefusal.safeParse(error);
          if (!refusal.success) throw error;
          if (refusal.data.error.reason !== 'ai_policy_local_only') return 'deferred';
          if (retried) throw error;
          return attempt(true);
        }
      }
      return publishFile({ db, workspaceId, fileId, port, captured, chunks, spaceId, vectors, traceId: chunkTraceId(span.spanContext().traceId) });
    };
    const outcome = await attempt(false);
    span.setAttribute(ATTRIBUTES.indexOutcome, outcome);
    return outcome;
  });
}
